/*
 * Rida: data store.
 * - "local" mode: everything lives in this browser (localStorage). Open the
 *   women's, men's and police pages in tabs of the same browser to test the
 *   full flow.
 * - "firebase" mode: reports, test records and ride alerts
 *   are shared between devices through Cloud Firestore (fill in
 *   js/config.js). Writes made offline wait on the device and are sent when
 *   it is back online.
 * Synthetic incidents are generated on each device and never uploaded.
 *
 * Report caps: a woman can send at most 7 reports in any 2 hours and a man 5
 * in any 4 hours (js/config.js). The window slides, so quiet hours never
 * build up extra allowance. In Firebase mode the database rules enforce the
 * same caps (firestore.rules, "quotas").
 */
(function () {
  "use strict";
  const U = window.RidaUtil;

  const KEYS = {
    reports: "rida.v1.reports",
    alerts: "rida.v1.alerts",
    tests: "rida.v1.testrecords",
    includeTests: "rida.v1.includeTests",
    session: "rida.v1.session",
    params: "rida.v1.params",
    imports: "rida.v1.imports",
    importMeta: "rida.v1.importMeta"
  };

  const listeners = new Set();
  let mode = "local";
  let statusText = "Test data is stored in this browser only.";
  let db = null;
  let authUid = null;
  let cache = { reports: [], alerts: [], tests: [], imports: [], importMeta: null };
  let synthetic = null;
  let syntheticDay = null;

  function readJSON(key, fallback) {
    try {
      const raw = localStorage.getItem(key);
      return raw ? JSON.parse(raw) : fallback;
    } catch (e) {
      return fallback;
    }
  }

  function writeJSON(key, value) {
    try {
      localStorage.setItem(key, JSON.stringify(value));
      return true;
    } catch (e) {
      return false;
    }
  }

  function emit() {
    listeners.forEach((fn) => {
      try {
        fn();
      } catch (e) {
        console.error(e);
      }
    });
  }

  function loadLocal() {
    cache.reports = readJSON(KEYS.reports, []);
    cache.alerts = readJSON(KEYS.alerts, []);
    cache.tests = readJSON(KEYS.tests, []);
    cache.imports = readJSON(KEYS.imports, []);
    cache.importMeta = readJSON(KEYS.importMeta, null);
  }

  function firebaseConfigured() {
    const cfg = (window.RIDA_CONFIG && window.RIDA_CONFIG.firebase) || {};
    return !!(cfg.apiKey && cfg.projectId);
  }

  function capsFor(role) {
    const all = (window.RIDA_CONFIG && window.RIDA_CONFIG.reportCaps) || {};
    const def = { woman: { max: 7, hours: 2 }, man: { max: 5, hours: 4 } };
    const c = all[role] || def[role] || { max: 5, hours: 4 };
    return { max: Math.max(1, Math.round(c.max)), hours: Math.max(0.25, Number(c.hours) || 1) };
  }

  function withTimeout(promise, ms) {
    return Promise.race([promise.then(() => "sent"), new Promise((resolve) => setTimeout(() => resolve("queued"), ms))]);
  }

  async function initFirebase() {
    const cfg = window.RIDA_CONFIG.firebase;
    if (!window.firebase) throw new Error("Firebase scripts did not load.");
    if (!firebase.apps.length) firebase.initializeApp(cfg);
    db = firebase.firestore();
    try {
      // Keeps reports on the device while offline and sends them later.
      await db.enablePersistence({ synchronizeTabs: true });
    } catch (e) {
      console.warn("Rida: offline storage is off in this browser (" + (e.code || e.message) + ").");
    }
    const cred = await firebase.auth().signInAnonymously();
    authUid = cred.user ? cred.user.uid : null;
    mode = "firebase";
    statusText = "Connected to Firebase project " + cfg.projectId + ". Reports are shared between devices.";

    db.collection("reports").orderBy("createdAt", "desc").limit(1000).onSnapshot(
      (snap) => {
        cache.reports = snap.docs.map((d) => Object.assign({ id: d.id }, d.data()));
        emit();
      },
      (err) => console.error("reports listener", err)
    );
    db.collection("testRecords").orderBy("createdAt", "desc").limit(300).onSnapshot(
      (snap) => {
        cache.tests = snap.docs.map((d) => Object.assign({ id: d.id }, d.data()));
        emit();
      },
      (err) => console.error("test records listener", err)
    );
    db.collection("rideAlerts").orderBy("createdAt", "desc").limit(200).onSnapshot(
      (snap) => {
        cache.alerts = snap.docs.map((d) => Object.assign({ id: d.id }, d.data()));
        emit();
      },
      (err) => console.error("alerts listener", err)
    );
  }

  const Store = {
    async init() {
      loadLocal();
      window.addEventListener("storage", (e) => {
        if (mode === "local" && Object.values(KEYS).includes(e.key)) {
          loadLocal();
          emit();
        }
      });
      if (firebaseConfigured()) {
        try {
          await initFirebase();
        } catch (e) {
          console.error(e);
          mode = "local";
          statusText = "Firebase is configured but could not connect (" + (e.message || e) + "). Using this browser only.";
        }
      }
      return mode;
    },

    get mode() {
      return mode;
    },
    get statusText() {
      return statusText;
    },

    onChange(fn) {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
    emit,

    // ---------- session (test login) ----------
    getSession() {
      try {
        return JSON.parse(sessionStorage.getItem(KEYS.session) || localStorage.getItem(KEYS.session) || "null");
      } catch (e) {
        return null;
      }
    },
    setSession(s) {
      const v = JSON.stringify(s);
      try {
        sessionStorage.setItem(KEYS.session, v);
        localStorage.setItem(KEYS.session, v);
      } catch (e) {
        /* ignore */
      }
    },
    clearSession() {
      try {
        sessionStorage.removeItem(KEYS.session);
        localStorage.removeItem(KEYS.session);
      } catch (e) {
        /* ignore */
      }
    },
    deviceId() {
      let id = readJSON("rida.v1.device", null);
      if (!id) {
        id = U.uid("dev");
        writeJSON("rida.v1.device", id);
      }
      return authUid || id;
    },

    // ---------- model parameters (police console) ----------
    getParams() {
      return readJSON(KEYS.params, null);
    },
    setParams(p) {
      writeJSON(KEYS.params, p);
      emit();
    },

    // ---------- data ----------
    // The day's synthetic records, limited to those already on file now.
    getSynthetic(nowMs) {
      const now = nowMs || Date.now();
      const today = new Date(now).toDateString();
      if (!synthetic || syntheticDay !== today) {
        synthetic = window.RidaSeed.generate(now);
        syntheticDay = today;
      }
      return window.RidaSeed.visible(synthetic, now);
    },

    // Number of synthetic records on file now (used to notice new arrivals).
    syntheticCount() {
      return this.getSynthetic().length;
    },

    getUserReports() {
      return cache.reports.slice();
    },

    getAlerts() {
      return cache.alerts.slice();
    },

    getTestRecords() {
      return cache.tests.slice();
    },

    // Test records from the FIR desk count in the model unless switched off.
    getIncludeTests() {
      return readJSON(KEYS.includeTests, true) !== false;
    },
    setIncludeTests(on) {
      writeJSON(KEYS.includeTests, !!on);
      emit();
    },

    // Everything the model sees: synthetic records, app reports and test
    // records. Nothing is reviewed or confirmed: reports are simply taken in.
    getAllIncidents(opts) {
      // A file the police brought in replaces the synthetic test data.
      if (this.getUseImports()) return cache.imports.slice();
      const syn = this.getSynthetic();
      const mine = cache.reports.map((r) => Object.assign({ source: "app", synthetic: false, arrest: false }, r));
      const withTests = opts && opts.includeTests != null ? opts.includeTests : this.getIncludeTests();
      const tests = withTests
        ? cache.tests
            .filter((t) => !(opts && opts.exclude && opts.exclude.has(t.id)))
            .map((t) => Object.assign({ synthetic: false, arrest: false, mo: null }, t, { test: true }))
        : [];
      return syn.concat(mine, tests);
    },

    // ---------- a spreadsheet of reports brought in by the police ----------
    // Kept in this browser only, in both modes. See importer.js.
    getImports() {
      return cache.imports.slice();
    },
    getImportMeta() {
      return cache.importMeta;
    },
    getUseImports() {
      return !!(cache.importMeta && cache.importMeta.use && cache.imports.length);
    },
    setImports(list, meta) {
      if (!writeJSON(KEYS.imports, list)) throw new Error("This browser has no room to keep the file. Try a smaller file.");
      writeJSON(KEYS.importMeta, meta);
      cache.imports = list;
      cache.importMeta = meta;
      emit();
    },
    setUseImports(on) {
      if (!cache.importMeta) return;
      cache.importMeta = Object.assign({}, cache.importMeta, { use: !!on });
      writeJSON(KEYS.importMeta, cache.importMeta);
      emit();
    },
    clearImports() {
      localStorage.removeItem(KEYS.imports);
      localStorage.removeItem(KEYS.importMeta);
      cache.imports = [];
      cache.importMeta = null;
      emit();
    },

    // ---------- report caps ----------
    caps: capsFor,
    capStatus(role) {
      const c = capsFor(role);
      const W = c.hours * 3600000;
      const now = Date.now();
      const me = this.deviceId();
      const times = cache.reports
        .filter((r) => r.uid === me && r.reporterRole === role && (r.createdAt || 0) > now - W)
        .map((r) => r.createdAt)
        .sort((a, b) => a - b);
      const used = times.length;
      const left = Math.max(0, c.max - used);
      return { max: c.max, hours: c.hours, used, left, nextAt: used >= c.max ? times[used - c.max] + W : null, times };
    },

    async addReport(rep) {
      const role = rep.reporterRole;
      const cap = this.capStatus(role);
      if (cap.left <= 0) {
        const e = new Error("Report limit reached");
        e.code = "cap";
        e.nextAt = cap.nextAt;
        throw e;
      }
      const uid = this.deviceId();
      let createdAt = Date.now();
      // One id per sender and moment: a retry overwrites, never duplicates.
      const rec = Object.assign({}, rep, { status: "pending", source: "app", uid });
      if (mode === "firebase") {
        const c = capsFor(role);
        const W = c.hours * 3600000;
        const qref = db.collection("quotas").doc(uid + "_" + role);
        let snap = null;
        try {
          snap = await qref.get();
        } catch (e) {
          snap = null;
        }
        const old = snap && snap.exists ? (snap.data().times || []).slice() : [];
        if (old.length && createdAt <= old[old.length - 1]) createdAt = old[old.length - 1] + 1;
        let times;
        if (old.length < c.max) times = old.concat([createdAt]);
        else if (old[0] < createdAt - W) times = old.slice(1).concat([createdAt]);
        else {
          const e = new Error("Report limit reached");
          e.code = "cap";
          e.nextAt = old[0] + W;
          throw e;
        }
        rec.createdAt = createdAt;
        rec.id = uid + "_" + createdAt;
        const { id, ...data } = rec;
        const batch = db.batch();
        batch.set(qref, { role, times });
        batch.set(db.collection("reports").doc(id), data);
        rec.delivery = await withTimeout(batch.commit(), 5000);
      } else {
        rec.createdAt = createdAt;
        rec.id = uid + "_" + createdAt;
        cache.reports.unshift(rec);
        writeJSON(KEYS.reports, cache.reports);
        emit();
        rec.delivery = "sent";
      }
      return rec;
    },

    // ---------- FIR test desk ----------
    async addTestRecord(t) {
      const rec = Object.assign({}, t, { id: t.id || U.uid("test"), createdAt: Date.now(), uid: this.deviceId(), test: true });
      if (mode === "firebase") {
        const { id, ...data } = rec;
        Object.keys(data).forEach((k) => data[k] === undefined && delete data[k]);
        await withTimeout(db.collection("testRecords").doc(id).set(data), 5000);
      } else {
        cache.tests.unshift(rec);
        writeJSON(KEYS.tests, cache.tests);
        emit();
      }
      return rec;
    },

    async addTestRecords(list) {
      if (mode === "firebase") {
        const out = [];
        const batch = db.batch();
        list.forEach((t) => {
          const rec = Object.assign({}, t, { id: t.id || U.uid("test"), createdAt: Date.now(), uid: this.deviceId(), test: true });
          const { id, ...data } = rec;
          Object.keys(data).forEach((k) => data[k] === undefined && delete data[k]);
          batch.set(db.collection("testRecords").doc(id), data);
          out.push(rec);
        });
        await withTimeout(batch.commit(), 5000);
        return out;
      }
      const out = list.map((t) => Object.assign({}, t, { id: t.id || U.uid("test"), createdAt: Date.now(), uid: this.deviceId(), test: true }));
      cache.tests = out.concat(cache.tests);
      writeJSON(KEYS.tests, cache.tests);
      emit();
      return out;
    },

    async removeTestRecord(id) {
      if (mode === "firebase") {
        await withTimeout(db.collection("testRecords").doc(id).delete(), 5000);
      } else {
        cache.tests = cache.tests.filter((t) => t.id !== id);
        writeJSON(KEYS.tests, cache.tests);
        emit();
      }
    },

    async clearTestRecords() {
      if (mode === "firebase") {
        const me = this.deviceId();
        const mine = cache.tests.filter((t) => t.uid === me);
        for (let i = 0; i < mine.length; i += 400) {
          const batch = db.batch();
          mine.slice(i, i + 400).forEach((t) => batch.delete(db.collection("testRecords").doc(t.id)));
          await withTimeout(batch.commit(), 5000);
        }
      } else {
        cache.tests = [];
        writeJSON(KEYS.tests, cache.tests);
        emit();
      }
    },

    // ---------- ride alerts ----------
    async addRideAlert(alert) {
      const rec = Object.assign({ id: U.uid("ride"), createdAt: Date.now() }, alert);
      if (mode === "firebase") {
        const { id, ...data } = rec;
        await withTimeout(db.collection("rideAlerts").doc(id).set(data), 5000);
      } else {
        cache.alerts.unshift(rec);
        writeJSON(KEYS.alerts, cache.alerts.slice(0, 200));
        emit();
      }
      return rec;
    },

    resetLocal() {
      [KEYS.reports, "rida.v1.reviews", KEYS.alerts, KEYS.params, KEYS.tests, KEYS.includeTests, KEYS.imports, KEYS.importMeta].forEach((k) => localStorage.removeItem(k));
      loadLocal();
      emit();
    }
  };

  window.RidaStore = Store;
})();
