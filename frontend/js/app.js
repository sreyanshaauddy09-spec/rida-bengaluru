/* Rida: boot, routing between pages, test login, shared model cache. */
(function () {
  "use strict";
  const U = window.RidaUtil;
  const S = window.RidaStore;
  const M = window.RidaModel;
  const C = window.RidaCatalog;

  // ---------- shared model cache ----------
  const cache = new Map();
  let version = 0;
  // Risk grids downloaded from the server, by shift.
  const remote = new Map();
  let remoteVersion = 0;
  let remoteBusy = null;

  // Download all four shifts (about 40 KB each) so switching the "leaving
  // at" time never waits.
  function loadRemote(force) {
    if (S.mode !== "api" || !window.RidaApi) return Promise.resolve();
    if (remoteBusy && !force) return remoteBusy;
    const want = ++remoteVersion;
    remoteBusy = Promise.all(
      C.SHIFTS.map((s) =>
        window.RidaApi.risk(s.id)
          .then((model) => remote.set(s.id, { sv: want, model }))
          .catch((e) => console.warn("Rida: risk grid for " + s.id + " not loaded", e))
      )
    ).then(() => {
      remoteBusy = null;
      if (want === remoteVersion && current && current.refresh) current.refresh();
    });
    return remoteBusy;
  }

  const App = {
    shiftForHour(h) {
      return C.SHIFTS.find((s) => s.hours.includes(h)) || C.SHIFTS[3];
    },
    // The full model, worked out in this browser. The police console needs
    // every detail, so it always uses this.
    getModel(shiftId) {
      const key = shiftId + "@" + version;
      if (!cache.has(key)) {
        const params = M.mergeParams(S.getParams());
        cache.set(key, M.compute(S.getAllIncidents(), { shiftId, params }));
      }
      return cache.get(key);
    },
    // What a citizen's phone needs: when the server is connected, its small
    // risk grid (about 40 KB); otherwise the full model worked out here.
    // Always returns at once; the server grids are fetched ahead of time.
    getRiskModel(shiftId) {
      const hit = remote.get(shiftId);
      if (S.mode === "api" && hit) return hit.model; // may be a second or two old: fine
      if (S.mode === "api") loadRemote();
      return App.getModel(shiftId);
    },
    invalidate() {
      version++;
      cache.clear();
      if (S.mode === "api") loadRemote(true);
    },
    loadRemote,
    go(hash) {
      if (location.hash === hash) render();
      else location.hash = hash;
    }
  };
  window.RidaApp = App;

  // ---------- views ----------
  let current = null;

  function unmount() {
    if (current && current.destroy) {
      try {
        current.destroy();
      } catch (e) {
        console.error(e);
      }
    }
    current = null;
  }

  function render() {
    const root = document.getElementById("app");
    const hash = location.hash || "#/";
    const session = S.getSession();
    unmount();
    root.innerHTML = "";
    // The login, the women's and men's app and the trip-share page use the
    // friendly theme. The police console keeps its own (simple or detailed) look.
    const friendly = !hash.startsWith("#/police");
    document.body.classList.toggle("theme-friendly", friendly);

    if (hash.startsWith("#/trip/")) {
      // A trusted contact's page: no login needed.
      current = window.RidaSafety.mountTrip(root, { id: decodeURIComponent(hash.slice(7)).split("?")[0] });
      return;
    }
    if (hash.startsWith("#/woman") || hash.startsWith("#/man")) {
      const role = hash.startsWith("#/woman") ? "woman" : "man";
      if (!session || session.role !== role) return App.go("#/");
      current = mountPhone(root, role, session);
      return;
    }
    if (hash.startsWith("#/police/report")) {
      if (!session || session.role !== "police") return App.go("#/");
      current = window.RidaWeekly.mount(root, { session });
      return;
    }
    if (hash.startsWith("#/police/fir")) {
      if (!session || session.role !== "police") return App.go("#/");
      current = window.RidaFirDesk.mount(root, { session });
      return;
    }
    if (hash.startsWith("#/police")) {
      if (!session || session.role !== "police") return App.go("#/");
      current = window.RidaPolice.mount(root, { session });
      return;
    }
    current = mountLogin(root);
  }

  // ---------- the customer app, shown as a phone ----------
  const PB_ICONS =
    '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M2 18h3v3H2zM7 14h3v7H7zM12 10h3v11h-3zM17 5h3v16h-3z"/></svg>' +
    '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 5C8.2 5 4.8 6.5 2.3 9l1.9 1.9a11 11 0 0 1 15.6 0L21.7 9C19.2 6.5 15.8 5 12 5zm0 5.5c-2.3 0-4.4.9-6 2.4l1.9 1.9a6.2 6.2 0 0 1 8.2 0l1.9-1.9a8.7 8.7 0 0 0-6-2.4zM12 16l2 2-2 2-2-2z"/></svg>' +
    '<svg viewBox="0 0 28 24" aria-hidden="true"><path d="M3 7h19a2 2 0 0 1 2 2v1h1.5v4H24v1a2 2 0 0 1-2 2H3a2 2 0 0 1-2-2V9a2 2 0 0 1 2-2zm1 3v4h17v-4z"/></svg>';
  function clockText() {
    const d = new Date();
    return (d.getHours() % 12 || 12) + ":" + String(d.getMinutes()).padStart(2, "0");
  }
  function mountPhone(root, role, session) {
    root.innerHTML =
      '<div class="phone-stage"><div class="phone-wrap"><div class="phone">' +
      '<div class="phone-bar"><span class="pb-time" id="pb-time">' + clockText() + '</span><span class="pb-notch"></span><span class="pb-icons">' + PB_ICONS + "</span></div>" +
      '<div class="phone-screen" id="phone-screen"></div><div class="phone-home"></div></div>' +
      '<p class="phone-note"><b>Prototype.</b> This is how the ' + (role === "woman" ? "women\u2019s" : "men\u2019s") + " app looks on a phone. Incidents are synthetic.</p></div></div>";
    const inner = window.RidaCitizen.mount(document.getElementById("phone-screen"), { role, session });
    const tick = setInterval(() => {
      const el = document.getElementById("pb-time");
      if (el) el.textContent = clockText();
    }, 20000);
    return {
      destroy() {
        clearInterval(tick);
        if (inner && inner.destroy) inner.destroy();
      }
    };
  }

  // ---------- login ----------
  function loginArt() {
    // Decorative night map: a hex grid with a few lit and risky cells and a
    // route that bends around them.
    const w = 900, hgt = 900, r = 34;
    const hexW = Math.sqrt(3) * r, rowH = 1.5 * r;
    const lit = new Set(["6,5", "7,5", "7,6", "12,9", "13,9", "3,12", "10,14", "11,14"]);
    const hot = new Set(["8,7", "9,7", "8,8"]);
    let cells = "";
    for (let row = 0; row < Math.ceil(hgt / rowH) + 1; row++) {
      for (let col = 0; col < Math.ceil(w / hexW) + 1; col++) {
        const cx = col * hexW + (row % 2 ? hexW / 2 : 0);
        const cy = row * rowH;
        const pts = [];
        for (let k = 0; k < 6; k++) {
          const a = (Math.PI / 180) * (60 * k - 30);
          pts.push((cx + r * Math.cos(a)).toFixed(1) + "," + (cy + r * Math.sin(a)).toFixed(1));
        }
        const key = col + "," + row;
        let fill = "none", op = 1;
        if (hot.has(key)) { fill = "#e5484d"; op = 0.4; }
        else if (lit.has(key)) { fill = "#f4a73b"; op = 0.3; }
        cells += '<polygon points="' + pts.join(" ") + '" fill="' + fill + '" fill-opacity="' + op + '" stroke="#ddd4f5" stroke-width="1.2"/>';
      }
    }
    // The direct line (dashed) cuts through the risky cells; the Rida route
    // bends below them.
    const route = "M 140 210 C 200 330, 250 420, 380 480 S 640 560, 800 520";
    return (
      '<svg viewBox="0 0 ' + w + " " + hgt + '" preserveAspectRatio="xMidYMid slice" aria-hidden="true">' +
      '<rect width="100%" height="100%" fill="#f3eeff"/>' + cells +
      '<path d="M 140 210 L 800 520" fill="none" stroke="#8d86b0" stroke-opacity="0.7" stroke-width="3" stroke-dasharray="7 11" stroke-linecap="round"/>' +
      '<path d="' + route + '" fill="none" stroke="#5a4bd8" stroke-opacity="0.18" stroke-width="20" stroke-linecap="round"/>' +
      '<path d="' + route + '" fill="none" stroke="#5a4bd8" stroke-width="6" stroke-linecap="round"/>' +
      '<circle cx="140" cy="210" r="11" fill="#5a4bd8" stroke="#fff" stroke-width="4"/>' +
      '<circle cx="800" cy="520" r="11" fill="#f4a73b" stroke="#fff" stroke-width="4"/>' +
      "</svg>"
    );
  }

  function mountLogin(root) {
    const sess = S.getSession();
    root.innerHTML =
      '<main class="login">' +
      '<section class="login-art">' + loginArt() +
      '<div class="art-caption">' + window.RidaSafety.LOGO.replace('width="34" height="34"', 'width="52" height="52"') + '<p class="wordmark">Rida</p><p class="tagline">Safer routes home for ' + U.esc(C.CITY.name) + ".</p></div>" +
      "</section>" +
      '<section class="login-panel" aria-labelledby="login-h">' +
      '<div class="login-head"><h1 id="login-h">Let\u2019s get you home safely.</h1>' +
      '<p class="lead">Choose one to try the test build.</p></div>' +
      '<div class="role-list">' +
      roleButton("woman", "I\u2019m a woman", "Safe routes, reports, ride check", iconWoman()) +
      roleButton("man", "I\u2019m a man", "Safe routes and crime reports", iconMan()) +
      "</div>" +
      '<div class="role-list role-list-quiet">' +
      roleButton("police", "Police console", "Patrol forecast and weekly briefing", iconShield()) +
      "</div>" +
      '<details class="login-more"><summary>About this test build</summary>' +
      '<div class="login-more-body">' +
      '<div class="field"><label for="disp-name">Display name (optional, stays on this device)</label>' +
      '<input id="disp-name" class="input" maxlength="40" autocomplete="off" value="' + U.esc((sess && sess.name) || "") + '"></div>' +
      '<p>It never asks for your identity. Your location is used only when you tap the locate button or choose \"Your location\" as a start.</p>' +
      '<p>Police testers can <button class="link" id="go-fir">open the FIR test desk</button> to lodge test FIRs and Dial 112 calls and watch the model react.</p>' +
      "<p><strong>Where test data goes:</strong> " + U.esc(S.statusText) +
      (S.mode === "local" ? ' <button class="link" id="reset-data">Clear test reports on this device</button>' : "") +
      "</p></div></details>" +
      '<p class="login-foot"><strong>Prototype.</strong> The incidents on the map are made up for testing.</p>' +
      "</section></main>";

    U.$$(".role", root).forEach((b) =>
      b.addEventListener("click", () => {
        const role = b.dataset.role;
        const name = U.$("#disp-name", root).value.trim().slice(0, 40);
        S.setSession({ role, name, at: Date.now() });
        App.go(role === "police" ? "#/police" : "#/" + role);
      })
    );
    U.$("#go-fir", root).addEventListener("click", () => {
      const name = U.$("#disp-name", root).value.trim().slice(0, 40);
      S.setSession({ role: "police", name, at: Date.now() });
      App.go("#/police/fir");
    });
    const reset = U.$("#reset-data", root);
    if (reset)
      reset.addEventListener("click", () => {
        S.resetLocal();
        App.invalidate();
        U.toast("Test reports on this device were cleared.", "ok");
      });
    return { destroy() {} };
  }

  function roleButton(role, title, desc, icon) {
    return (
      '<button class="role role-' + role + '" data-role="' + role + '">' +
      '<span class="role-icon" aria-hidden="true">' + icon + "</span>" +
      '<span><span class="role-title">' + U.esc(title) + '</span><span class="role-desc">' + U.esc(desc) + "</span></span></button>"
    );
  }

  function iconWoman() {
    return '<svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="#5a4bd8" stroke-width="2" stroke-linecap="round"><circle cx="12" cy="8" r="5"/><path d="M12 13v8M9 18h6"/></svg>';
  }
  function iconMan() {
    return '<svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="#3b7fc4" stroke-width="2" stroke-linecap="round"><circle cx="10" cy="14" r="5"/><path d="M14 10l6-6M15 4h5v5"/></svg>';
  }
  function iconShield() {
    return '<svg width="22" height="22" viewBox="0 0 24 24" fill="#1f2544"><path d="M12 2l8 3v6c0 5-3.4 9.3-8 11-4.6-1.7-8-6-8-11V5z"/></svg>';
  }

  // ---------- boot ----------
  function loadScript(src) {
    return new Promise((resolve, reject) => {
      const s = document.createElement("script");
      s.src = src;
      s.onload = resolve;
      s.onerror = () => reject(new Error("Could not load " + src));
      document.head.appendChild(s);
    });
  }

  async function boot() {
    await S.init();
    if (S.mode === "api") loadRemote();
    if (window.RidaImport) window.RidaImport.applySaved();
    let timer = null;
    S.onChange(() => {
      clearTimeout(timer);
      timer = setTimeout(() => {
        App.invalidate();
        if (current && current.refresh) current.refresh();
      }, 250);
    });
    // Synthetic records arrive through the day (see seed.js). Look once a
    // minute and recalculate when new ones are on file, like a live feed.
    let seen = S.syntheticCount();
    setInterval(() => {
      const n = S.syntheticCount();
      if (n === seen) return;
      seen = n;
      App.invalidate();
      if (current && current.refresh) current.refresh();
    }, 60000);
    window.addEventListener("hashchange", render);
    render();
  }

  boot().catch((e) => {
    console.error(e);
    document.getElementById("app").innerHTML =
      '<div class="splash"><div><p class="wordmark" style="font-size:36px;color:#fff">Rida</p><p>Rida could not start: ' +
      U.esc(e.message || String(e)) + "</p></div></div>";
  });
})();
