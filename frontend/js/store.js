/*
 * Rida: data store.
 * - "api" mode: the app is connected to the Rida backend (see /backend).
 *   Reports, test records, ride alerts and SOS alerts are kept on the server
 *   and shared between devices. The page checks the server for changes every
 *   few seconds.
 * - "local" mode (demo): no backend is set or it can't be reached, so
 *   everything lives in this browser (localStorage). Open the women's,
 *   men's and police pages in tabs of the same browser to test the full flow.
 * Synthetic incidents are generated on each device and never uploaded.
 *
 * Report caps: a woman can send at most 7 reports in any 2 hours and a man 5
 * in any 4 hours (js/config.js). The window slides, so quiet hours never
 * build up extra allowance. The backend enforces the same caps.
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
  let cache = { reports: [], alerts: [], tests: [], sos: [], imports: [], importMeta: null };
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

  function capsFor(role) {
    const all = (window.RIDA_CONFIG && window.RIDA_CONFIG.reportCaps) || {};
    const def = { woman: { max: 7, hours: 2 }, man: { max: 5, hours: 4 } };
    const c = all[role] || def[role] || { max: 5, hours: 4 };
    return { max: Math.max(1, Math.round(c.max)), hours: Math.max(0.25, Number(c.hours) || 1) };
  }

  const Api = () => window.RidaApi;
  let pollTimer = null;
  let lastVersion = 0;
  let outbox = [];

  function readOutbox() {
    outbox = readJSON("rida.v1.outbox", []);
  }
  function saveOutbox() {
    writeJSON("rida.v1.outbox", outbox);
  }

  // Ask the server what changed since we last looked.
  async function syncOnce() {
    const j = await Api().get("/sync?v=" + lastVersion, { timeoutMs: 10000 });
    if (j.unchanged) return false;
    lastVersion = j.version;
    cache.reports = j.reports || [];
    cache.tests = j.tests || [];
    cache.alerts = j.alerts || [];
    cache.sos = j.sos || [];
    emit();
    return true;
  }

  async function flushOutbox() {
    if (!outbox.length) return;
    const left = [];
    for (const item of outbox) {
      try {
        await Api().post("/reports", { report: item.report });
      } catch (e) {
        // A refused report (limit, bad data) is dropped; a network error stays.
        if (!e.status) left.push(item);
      }
    }
    const changed = left.length !== outbox.length;
    outbox = left;
    saveOutbox();
    if (changed) await syncOnce().catch(() => {});
  }

  function startPolling() {
    clearInterval(pollTimer);
    pollTimer = setInterval(async () => {
      if (document.hidden || mode !== "api") return;
      try {
        await flushOutbox();
        await syncOnce();
      } catch (e) {
        /* try again next time */
      }
    }, 10000);
  }

  async function goOnline() {
    mode = "api";
    statusText = "Connected to the Rida server (" + Api().base.replace(/^https?:\/\//, "") + "). Reports are shared between devices.";
    readOutbox();
    lastVersion = 0;
    await syncOnce();
    startPolling();
    document.addEventListener("visibilitychange", () => {
      if (!document.hidden && mode === "api") syncOnce().catch(() => {});
    });
    emit();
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
      const api = Api();
      if (api) api.setDevice(this.deviceId());
      if (api && (await api.connect(9000))) {
        try {
          await goOnline();
        } catch (e) {
          console.error(e);
          mode = "local";
          statusText = "Connected to the server but couldn't load its data (" + (e.message || e) + "). Using this browser only.";
        }
      } else if (api && api.configured) {
        statusText = api.waking
          ? "The Rida server is waking up (free hosts sleep when idle). Using demo data on this device meanwhile; this page switches over by itself when it is ready."
          : "Can't reach the Rida server (" + api.lastError + "). Using demo data on this device.";
        api.keepTrying(async () => {
          try {
            await goOnline();
            if (window.RidaUtil && window.RidaUtil.toast) window.RidaUtil.toast("Connected to the Rida server.", "ok");
          } catch (e) {
            console.error(e);
          }
        });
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
      return id;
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
      if (mode === "api") {
        try {
          const j = await Api().post("/reports", { report: rep });
          const rec = Object.assign({}, j.report, { delivery: "sent" });
          cache.reports.unshift(rec);
          emit();
          return rec;
        } catch (e) {
          if (e.status === 429) {
            const err = new Error("Report limit reached");
            err.code = "cap";
            err.nextAt = e.nextAt;
            throw err;
          }
          if (e.status) throw e; // the server refused it: show why
          // No connection: keep it on this device and send it later.
          const createdAt = Date.now();
          const rec = Object.assign({}, rep, { status: "pending", source: "app", uid, createdAt, id: uid + "_" + createdAt, delivery: "queued" });
          outbox.push({ report: rep });
          saveOutbox();
          cache.reports.unshift(rec);
          emit();
          return rec;
        }
      }
      const createdAt = Date.now();
      const rec = Object.assign({}, rep, { status: "pending", source: "app", uid, createdAt, id: uid + "_" + createdAt });
      cache.reports.unshift(rec);
      writeJSON(KEYS.reports, cache.reports);
      emit();
      rec.delivery = "sent";
      return rec;
    },

    // ---------- FIR test desk ----------
    async addTestRecord(t) {
      return (await this.addTestRecords([t]))[0];
    },

    async addTestRecords(list) {
      const mk = (t) => Object.assign({}, t, { id: t.id || U.uid("test"), createdAt: Date.now(), uid: this.deviceId(), test: true });
      if (mode === "api") {
        const out = [];
        for (let i = 0; i < list.length; i += 200) {
          const j = await Api().post("/test-records", { records: list.slice(i, i + 200).map(mk) });
          out.push.apply(out, j.records);
        }
        cache.tests = out.concat(cache.tests);
        emit();
        return out;
      }
      const out = list.map(mk);
      cache.tests = out.concat(cache.tests);
      writeJSON(KEYS.tests, cache.tests);
      emit();
      return out;
    },

    async removeTestRecord(id) {
      if (mode === "api") await Api().del("/test-records/" + encodeURIComponent(id));
      cache.tests = cache.tests.filter((t) => t.id !== id);
      if (mode !== "api") writeJSON(KEYS.tests, cache.tests);
      emit();
    },

    async clearTestRecords() {
      if (mode === "api") await Api().del("/test-records");
      cache.tests = [];
      if (mode !== "api") writeJSON(KEYS.tests, cache.tests);
      emit();
    },

    // ---------- ride alerts ----------
    async addRideAlert(alert) {
      const rec = Object.assign({ id: U.uid("ride"), createdAt: Date.now() }, alert);
      if (mode === "api") {
        const j = await Api().post("/ride-alerts", alert);
        cache.alerts.unshift(j.alert);
        emit();
        return j.alert;
      }
      cache.alerts.unshift(rec);
      writeJSON(KEYS.alerts, cache.alerts.slice(0, 200));
      emit();
      return rec;
    },

    // ---------- SOS (test): shared at once on one tap ----------
    getSos() {
      return cache.sos.slice();
    },
    async sendSos(o) {
      const rec = { id: U.uid("sos"), createdAt: Date.now(), uid: this.deviceId(), status: "active", lat: o.lat, lng: o.lng, tripId: o.tripId || null, who: o.who || null, test: true };
      if (mode === "api") {
        try {
          const j = await Api().post("/sos", { lat: o.lat, lng: o.lng, tripId: o.tripId, who: o.who });
          cache.sos.unshift(j.sos);
          emit();
          return Object.assign({ delivery: "sent" }, j.sos);
        } catch (e) {
          rec.delivery = "failed";
          rec.error = e.message;
        }
      } else {
        rec.delivery = "local";
      }
      cache.sos.unshift(rec);
      emit();
      return rec;
    },
    async updateSos(id, patch) {
      const rec = cache.sos.find((x) => x.id === id);
      if (rec) Object.assign(rec, patch);
      if (mode === "api" && rec && rec.delivery !== "failed") {
        try {
          await Api().patch("/sos/" + encodeURIComponent(id), patch);
        } catch (e) {
          /* the next tap or poll will catch up */
        }
      }
      emit();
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
