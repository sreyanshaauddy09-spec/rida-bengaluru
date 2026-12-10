/*
 * Rida: client for the Rida backend (see /backend).
 *
 * Two ways to run:
 *   - Connected: the app talks to the backend over HTTPS. Reports, SOS
 *     alerts and share links are kept on the server, the risk map comes
 *     from the server, and place search goes through the server.
 *   - Demo: no backend address is set (or it can't be reached), so
 *     everything runs inside this browser, as in the first test build.
 *
 * The address comes from, in this order: ?api=https://... in the page
 * address (remembered on this device; ?api=off forgets it), then
 * RIDA_CONFIG.apiUrl in js/config.js.
 */
(function () {
  "use strict";
  const KEY = "rida.v1.api";
  const state = { base: "", online: false, checking: false, lastError: "", version: 0, deviceId: "", waking: false };

  function readParam() {
    try {
      const q = new URLSearchParams(location.search).get("api");
      if (q === null) return null;
      if (q === "off" || q === "") {
        localStorage.removeItem(KEY);
        return "";
      }
      const u = q.replace(/\/+$/, "");
      if (/^https?:\/\//i.test(u)) {
        localStorage.setItem(KEY, u);
        return u;
      }
    } catch (e) {
      /* ignore */
    }
    return null;
  }

  function configuredBase() {
    const p = readParam();
    if (p !== null) return p;
    try {
      const saved = localStorage.getItem(KEY);
      if (saved) return saved;
    } catch (e) {
      /* ignore */
    }
    return String((window.RIDA_CONFIG && window.RIDA_CONFIG.apiUrl) || "").replace(/\/+$/, "");
  }

  function timeoutSignal(ms, outer) {
    const ctl = new AbortController();
    const t = setTimeout(() => ctl.abort(), ms);
    if (outer) outer.addEventListener("abort", () => ctl.abort(), { once: true });
    return { signal: ctl.signal, done: () => clearTimeout(t) };
  }

  async function request(method, path, body, opts) {
    if (!state.base) throw Object.assign(new Error("No backend address is set."), { code: "no_backend" });
    const o = opts || {};
    const to = timeoutSignal(o.timeoutMs || 12000, o.signal);
    try {
      const res = await fetch(state.base + "/api/v1" + path, {
        method,
        signal: to.signal,
        headers: Object.assign({ "X-Device-Id": state.deviceId }, body !== undefined ? { "Content-Type": "application/json" } : {}),
        body: body !== undefined ? JSON.stringify(body) : undefined
      });
      let json = null;
      try {
        json = await res.json();
      } catch (e) {
        /* empty body */
      }
      if (!res.ok) {
        const err = new Error((json && json.error) || "Server said " + res.status);
        err.status = res.status;
        err.code = json && json.code;
        err.nextAt = json && json.nextAt;
        throw err;
      }
      return json;
    } finally {
      to.done();
    }
  }

  const Api = {
    get base() {
      return state.base;
    },
    get configured() {
      return !!state.base;
    },
    get online() {
      return state.online;
    },
    get waking() {
      return state.waking;
    },
    get lastError() {
      return state.lastError;
    },
    setDevice(id) {
      state.deviceId = id;
    },
    get: (p, o) => request("GET", p, undefined, o),
    post: (p, b, o) => request("POST", p, b === undefined ? {} : b, o),
    put: (p, b, o) => request("PUT", p, b === undefined ? {} : b, o),
    patch: (p, b, o) => request("PATCH", p, b === undefined ? {} : b, o),
    del: (p, o) => request("DELETE", p, undefined, o),

    // Try to reach the backend. A free host can take about a minute to wake
    // up, so the first try is patient; callers decide whether to wait.
    async connect(timeoutMs) {
      state.base = configuredBase();
      if (!state.base) return false;
      state.checking = true;
      try {
        const h = await request("GET", "/health", undefined, { timeoutMs: timeoutMs || 9000 });
        state.online = !!(h && h.ok);
        state.version = h.version;
        state.waking = false;
        state.lastError = "";
      } catch (e) {
        state.online = false;
        state.lastError = e.name === "AbortError" ? "The server didn't answer in time (it may be waking up)." : e.message || String(e);
        state.waking = e.name === "AbortError";
      }
      state.checking = false;
      return state.online;
    },

    // Keep trying in the background until the server answers.
    keepTrying(onUp) {
      if (!state.base || state.online) return;
      const tick = async () => {
        if (state.online) return;
        const ok = await Api.connect(15000);
        if (ok) onUp && onUp();
        else setTimeout(tick, 12000);
      };
      setTimeout(tick, 4000);
    },

    // ---- risk grid for phones ----
    async risk(shiftId) {
      const j = await request("GET", "/risk?shift=" + encodeURIComponent(shiftId), undefined, { timeoutMs: 15000 });
      return Api.inflateRisk(j);
    },

    // Rebuilds the objects the map and router read from the compact arrays.
    inflateRisk(j) {
      const C = window.RidaCatalog;
      const cells = new Map();
      j.cells.forEach((a) => {
        cells.set(a[0], { cell: a[0], level: a[1], harm: a[2], P: { harassment: a[3], street: a[4], violent: a[5] } });
      });
      const shift = C.SHIFTS.find((s) => s.id === j.shift) || C.SHIFTS[0];
      return {
        remote: true,
        v: j.v,
        now: j.now,
        shift,
        floorHarm: j.floorHarm,
        thresholds: j.thresholds,
        cells,
        incidents: j.incidents.map((r) => Object.assign({ sources: [r.source], linked: false, members: [r], synthetic: String(r.id).charAt(0) === "s" && r.source !== "app" }, r)),
        records: j.records || []
      };
    },

    places: {
      async search(q, near, signal) {
        const p = "/places/search?q=" + encodeURIComponent(q) + (near ? "&lat=" + near[0] + "&lng=" + near[1] : "");
        return request("GET", p, undefined, { timeoutMs: 8000, signal });
      },
      async reverse(lat, lng, signal) {
        return request("GET", "/places/reverse?lat=" + lat.toFixed(5) + "&lng=" + lng.toFixed(5), undefined, { timeoutMs: 6000, signal });
      }
    }
  };

  window.RidaApi = Api;
})();
