/*
 * Rida: dashboards for women and men.
 * Same map and route planner for both. Reporting differs:
 *   women: harassment, stalking, groping, unsafe spots + street crime
 *   men:   street crime only (snatching, robbery, assault, theft)
 *   murder, shootings, kidnapping in progress: never a map report; call 112.
 * Report caps: women 7 in any 2 hours, men 5 in any 4 hours (config.js).
 */
(function () {
  "use strict";
  const U = window.RidaUtil;
  const S = window.RidaStore;
  const C = window.RidaCatalog;
  const M = window.RidaModel;
  const RM = window.RidaMap;
  const RT = window.RidaRouting;
  const RG = window.RidaRoadGraph;
  const RR = window.RidaRouter;
  const Safety = window.RidaSafety;
  const Geo = window.RidaGeocode;

  const SAMPLE_TRIPS = [
    { from: [12.9775, 77.572], to: [12.9755, 77.607], fromName: "Majestic", toName: "MG Road", label: "Majestic to MG Road" },
    { from: [12.9784, 77.6408], to: [12.9352, 77.6245], fromName: "Indiranagar", toName: "Koramangala", label: "Indiranagar to Koramangala" },
    { from: [12.9299, 77.583], to: [12.9644, 77.5776], fromName: "Jayanagar", toName: "KR Market", label: "Jayanagar to KR Market" }
  ];

  const WHEN = [
    { v: 0, label: "Just now" },
    { v: 1, label: "In the last hour" },
    { v: 4, label: "Earlier today" },
    { v: 24, label: "Yesterday" }
  ];

  const ROUTE_COLORS = { A: "#5a4bd8", B: "#1fa0b8", C: "#d9822b", F: "#7b809c" };
  const MODE_NOTES = {
    walk: "Footpaths, lanes and both directions of one-way streets.",
    cycle: "Follows one-way rules. On footpaths you walk the bike.",
    twowheeler: "Roads only, following one-way rules.",
    car: "Roads only, following one-way rules."
  };

  function mount(root, ctx) {
    const App = window.RidaApp;
    const role = ctx.role;
    const isWoman = role === "woman";
    const state = {
      tab: "route",
      pick: null,
      from: null,
      to: null,
      fromLabel: null,
      toLabel: null,
      profile: "walk",
      style: "safest",
      depart: "now",
      safety: 0.8,
      graph: null,
      fallback: null,
      results: null,
      selected: "A",
      loading: false,
      loadMsg: "",
      reportPos: null,
      showRisk: true,
      showReports: true,
      ride: null,
      walk: null,
      trip: null,
      area: { on: false, min: 2, marker: null, shownM: null, last: null },
      fcDelay: 10,
      token: 0
    };
    const name = ctx.session && ctx.session.name ? ctx.session.name : "";

    const initial = (name || (isWoman ? "W" : "M")).charAt(0).toUpperCase();
    root.innerHTML =
      '<div class="citizen">' +
      '<section class="c-map" aria-label="Map">' +
      '<div class="map" id="c-map-el"></div>' +
      '<div class="map-toggles">' +
      '<button class="map-toggle" id="tg-risk" aria-pressed="true">Risk areas</button>' +
      '<button class="map-toggle" id="tg-reports" aria-pressed="true">Recent reports</button>' +
      "</div>" +
      '<div class="legend" id="legend"></div>' +
      '<div class="pick-banner" id="pick-banner" hidden></div>' +
      '<button class="sos" id="sos" aria-label="SOS (prototype)">SOS</button>' +
      "</section>" +
      '<aside class="c-panel" aria-label="Rida controls">' +
      '<button class="sheet-handle" id="sheet-handle" aria-label="Show more or less" aria-expanded="false"></button>' +
      '<header class="c-head"><div class="brand">' + Safety.LOGO + '<span class="wordmark">Rida</span></div>' +
      '<div class="who"><span class="avatar" aria-hidden="true">' + U.esc(initial) + '</span><button class="link" id="switch-role">Switch</button></div></header>' +
      '<div class="c-greet" id="c-greet"></div>' +
      '<div class="c-body" id="c-body"></div>' +
      '<p class="test-flag">Prototype. Incidents on the map are synthetic, not real. ' + U.esc(S.mode === "firebase" ? "Reports are shared through Firebase." : "Your reports stay in this browser.") + "</p>" +
      '<nav class="tabs tabbar" role="tablist" aria-label="Sections">' +
      '<button class="tab" role="tab" data-tab="route" aria-selected="true">' + Safety.ICONS.route + "<span>Route</span></button>" +
      '<button class="tab" role="tab" data-tab="stay" aria-selected="false">' + Safety.ICONS.shield + "<span>Stay safe</span></button>" +
      '<button class="tab" role="tab" data-tab="report" aria-selected="false">' + Safety.ICONS.flag + "<span>Report</span></button>" +
      '<button class="tab" role="tab" data-tab="mine" aria-selected="false">' + Safety.ICONS.list + '<span>Mine</span></button>' +
      "</nav>" +
      "</aside></div>";

    const body = U.$("#c-body", root);
    const map = RM.createMap(U.$("#c-map-el", root), { theme: "light" });
    const layers = {
      risk: null,
      reports: null,
      routes: L.layerGroup().addTo(map),
      pins: L.layerGroup().addTo(map),
      ride: L.layerGroup().addTo(map),
      me: L.layerGroup().addTo(map)
    };
    const pins = { from: null, to: null, report: null };

    // The panel floats over the map, so keep routes and pins clear of it.
    function fitOpts() {
      const panel = root.querySelector(".c-panel");
      const h = panel ? panel.offsetHeight : 340;
      return { paddingTopLeft: [24, 70], paddingBottomRight: [24, h + 16] };
    }

    function currentShiftId() {
      const h = state.depart === "now" ? new Date().getHours() : Number(state.depart);
      return App.shiftForHour(h).id;
    }
    function model() {
      return App.getModel(currentShiftId());
    }

    // ---------- map layers ----------
    function drawRisk() {
      if (layers.risk) map.removeLayer(layers.risk);
      layers.risk = null;
      const mdl = model();
      if (state.showRisk) {
        layers.risk = RM.hexLayer(map, Array.from(mdl.cells.values()), {
          minLevel: 1,
          tooltip: (v) =>
            "<strong>" + M.LEVEL_NAMES[v.level] + " risk</strong> for " + U.esc(mdl.shift.label) +
            "<br>Chance of at least one incident in this ~200 m area:<br>harassment " + U.pct(v.P.harassment || 0, 1) +
            ", street crime " + U.pct(v.P.street || 0, 1)
        }).addTo(map);
        layers.risk.eachLayer((l) => l.bringToBack && l.bringToBack());
      }
      U.$("#legend", root).innerHTML =
        "<strong>Risk, " + U.esc(mdl.shift.label) + "</strong>" +
        '<span><span class="sw" style="background:rgba(232,163,61,.45)"></span>Elevated</span>' +
        '<span><span class="sw" style="background:rgba(240,112,58,.65)"></span>High</span>' +
        '<span><span class="sw" style="background:rgba(255,77,77,.8)"></span>Very high</span>' +
        '<span class="fine">' + U.esc(Safety.FINE) + "</span>";
    }

    function drawReports() {
      if (layers.reports) map.removeLayer(layers.reports);
      layers.reports = null;
      if (!state.showReports) return;
      const mdl = model();
      const from = Date.now() - 14 * 86400000;
      const visible = mdl.incidents.filter((r) => r.ts >= from && r.q >= 0.5);
      layers.reports = RM.incidentLayer(map, visible, {
        popup: (r) =>
          "<strong>" + U.esc(C.TYPES[r.kind].label) + "</strong><br>" + U.esc(r.sources.map((s) => C.SOURCES[s]).join(" + ")) + ", " + U.fmtAgo(r.ts) +
          (r.linked ? "<br>" + r.members.length + " records about the same incident, counted once" : "") +
          (r.source === "app" && !r.linked ? "<br>" + (r.corroborations >= 2 ? "Reported by " + r.corroborations + " other people nearby too" : "Reported once so far") : "") +
          (r.synthetic ? "<br><em>Synthetic test record</em>" : r.test ? "<br><em>Test record from the FIR desk</em>" : "")
      }).addTo(map);
    }

    function setPin(kind, latlng, label) {
      if (pins[kind]) layers.pins.removeLayer(pins[kind]);
      pins[kind] = latlng ? L.marker(latlng, { icon: RM.pinIcon(kind, label), keyboard: false }).addTo(layers.pins) : null;
    }

    // ---------- picking points ----------
    const banner = U.$("#pick-banner", root);
    function startPick(kind) {
      state.pick = kind;
      banner.hidden = false;
      root.querySelector(".c-panel").classList.add("peek");
      banner.textContent =
        kind === "from" ? "Tap the map to set your start" : kind === "to" ? "Tap the map to set your destination" : "Tap the map where it happened";
      closeLists();
      U.$$("[data-pick]", root).forEach((b) => b.setAttribute("aria-pressed", String(b.dataset.pick === kind)));
      map.getContainer().style.cursor = "crosshair";
    }
    function endPick() {
      state.pick = null;
      banner.hidden = true;
      root.querySelector(".c-panel").classList.remove("peek");
      U.$$("[data-pick]", root).forEach((b) => b.setAttribute("aria-pressed", "false"));
      map.getContainer().style.cursor = "";
    }
    // "preclick" also fires when the tap lands on a report dot or a route,
    // so picking a point never silently fails.
    map.on("preclick", (e) => {
      if (!state.pick) return;
      setTimeout(() => map.closePopup(), 0);
      const ll = [e.latlng.lat, e.latlng.lng];
      if (state.pick === "from" || state.pick === "to") {
        const k = state.pick;
        state[k] = ll;
        state[k + "Label"] = null;
        setPin(k, ll, k === "from" ? "A" : "B");
        clearResults();
        prefetchStreets();
        nameSpot(k, ll);
      } else if (state.pick === "report") {
        state.reportPos = ll;
        setPin("report", ll, "!");
      }
      const was = state.pick;
      endPick();
      if (was === "from" && !state.to) startPick("to");
      // Keep the report form as it is (the chosen type and details) and
      // only update the location line.
      if (was === "report") updateReportWhere();
      else renderTab();
    });
    const onKey = (e) => {
      if (e.key === "Escape" && state.pick) endPick();
    };

    function updateReportWhere() {
      const t = U.$('.od-field[data-pick="report"] .od-text', body);
      if (!t) return renderTab();
      t.textContent = ptLabel(state.reportPos) || "Place it on the map";
      t.classList.toggle("placeholder", !state.reportPos);
    }
    document.addEventListener("keydown", onKey);

    // ---------- tabs ----------
    function renderTab() {
      U.$$(".tab", root).forEach((t) => t.setAttribute("aria-selected", String(t.dataset.tab === state.tab)));
      renderGreeting();
      if (state.tab === "route") renderRouteTab();
      else if (state.tab === "stay") renderStayTab();
      else if (state.tab === "report") renderReportTab();
      else renderMine();
    }
    U.$$(".tab", root).forEach((t) =>
      t.addEventListener("click", () => {
        state.tab = t.dataset.tab;
        endPick();
        renderTab();
      })
    );

    const GREET = {
      route: ["Where are you headed?", "Pick a start and a destination and Rida finds a safer way."],
      stay: ["Stay safe on the way", "Alerts, a share link for people you trust, and a fake call."],
      report: ["Help keep your street safe", "Reports are anonymous. When more people report the same place, it counts for more."],
      mine: ["Your reports", "See what happened to each one."]
    };
    function renderGreeting() {
      const g = GREET[state.tab] || GREET.route;
      const hi = state.tab === "route" ? "Hi " + (name || "there") + ". " : "";
      const el = U.$("#c-greet", root);
      el.innerHTML =
        "<h1>" + U.esc(hi + g[0]) + "</h1><p>" + U.esc(g[1]) + "</p>" +
        (state.tab === "route" ? '<span class="chip">' + (isWoman ? "Signed in as a woman" : "Signed in as a man") + " (test)</span>" : "");
    }

    function ptLabel(p) {
      return p ? p[0].toFixed(4) + ", " + p[1].toFixed(4) : null;
    }
    // What a box shows: the place name, else the coordinates.
    function placeText(kind) {
      return state[kind + "Label"] || ptLabel(state[kind]) || "";
    }

    // ---------- place search (start and destination) ----------
    const ICON = {
      pin: '<svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true"><path d="M12 21s7-5.6 7-11a7 7 0 1 0-14 0c0 5.4 7 11 7 11z" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round"/><circle cx="12" cy="10" r="2.5" fill="none" stroke="currentColor" stroke-width="2"/></svg>',
      x: '<svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true"><path d="M6 6l12 12M18 6 6 18" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"/></svg>',
      swap: '<svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true"><path d="M8 4v14m0 0-3-3m3 3 3-3M16 20V6m0 0-3 3m3-3 3 3" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>',
      gps: '<svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true"><circle cx="12" cy="12" r="3.2" fill="none" stroke="currentColor" stroke-width="2"/><path d="M12 2v3M12 19v3M2 12h3M19 12h3" stroke="currentColor" stroke-width="2" stroke-linecap="round"/><circle cx="12" cy="12" r="7.5" fill="none" stroke="currentColor" stroke-width="2"/></svg>',
      clock: '<svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true"><circle cx="12" cy="12" r="8.5" fill="none" stroke="currentColor" stroke-width="2"/><path d="M12 7.5V12l3 2" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg>'
    };
    const boxes = { from: null, to: null };
    let searchSeq = 0;

    function placeBoxHtml(kind) {
      const isFrom = kind === "from";
      const text = placeText(kind);
      return (
        '<div class="od-line" data-kind="' + kind + '">' +
        '<div class="od-box"><span class="dot dot-' + kind + '"></span>' +
        '<input class="od-input" id="q-' + kind + '" type="text" inputmode="search" enterkeyhint="search" autocomplete="off" autocapitalize="off" spellcheck="false" ' +
        'role="combobox" aria-expanded="false" aria-autocomplete="list" aria-controls="lb-' + kind + '" ' +
        'aria-label="' + (isFrom ? "Starting point" : "Destination") + '" placeholder="' + (isFrom ? "Choose starting point" : "Choose destination") + '" value="' + U.esc(text) + '">' +
        '<button type="button" class="od-icon od-clear" data-clear="' + kind + '" aria-label="Clear ' + (isFrom ? "start" : "destination") + '"' + (text ? "" : " hidden") + ">" + ICON.x + "</button>" +
        '<button type="button" class="od-icon" data-pick="' + kind + '" aria-pressed="false" aria-label="Choose ' + (isFrom ? "start" : "destination") + ' on the map" title="Choose on the map">' + ICON.pin + "</button></div>" +
        '<ul class="od-list" id="lb-' + kind + '" role="listbox" aria-label="' + (isFrom ? "Start" : "Destination") + ' suggestions" hidden></ul></div>'
      );
    }

    function outsideNote() {
      const out = [];
      if (state.from && !Geo.inCity(state.from[0], state.from[1])) out.push("start");
      if (state.to && !Geo.inCity(state.to[0], state.to[1])) out.push("destination");
      if (!out.length) return "";
      return (
        "The " + out.join(" and ") + (out.length > 1 ? " are" : " is") +
        " outside the Bengaluru city limits that Rida has risk data for. Routes still work, but nothing there is safety-checked."
      );
    }
    function showMsg(text, tone) {
      const el = U.$("#od-msg", body);
      if (!el) return;
      el.textContent = text || "";
      el.className = "od-msg" + (tone ? " " + tone : "");
      el.hidden = !text;
    }
    function refreshNote() {
      showMsg(outsideNote(), "warn");
    }

    function closeLists() {
      ["from", "to"].forEach((k) => {
        const bx = boxes[k];
        if (bx) {
          bx.open = false;
          paintList(k);
        }
      });
    }

    // What the list holds right now: rows plus an optional status line.
    function paintList(kind) {
      const bx = boxes[kind];
      const ul = U.$("#lb-" + kind, body);
      const input = U.$("#q-" + kind, body);
      if (!bx || !ul || !input) return;
      if (!bx.open) {
        ul.hidden = true;
        ul.innerHTML = "";
        input.setAttribute("aria-expanded", "false");
        input.removeAttribute("aria-activedescendant");
        return;
      }
      let html = "";
      bx.rows.forEach((r, i) => {
        const on = i === bx.active;
        let icon = ICON.pin;
        let main = r.place ? r.place.name : "";
        let sub = "";
        if (r.type === "gps") {
          icon = ICON.gps;
          main = "Use my current location";
          sub = "Asks your browser for permission";
        } else if (r.type === "recent") {
          icon = ICON.clock;
          sub = r.place.sub || "Recent";
        } else {
          sub = [r.place.sub, r.place.kind && r.place.kind !== "Area" ? r.place.kind : ""].filter(Boolean).join(" · ");
        }
        html +=
          '<li class="od-opt" role="option" id="opt-' + kind + "-" + i + '" data-i="' + i + '" aria-selected="' + on + '">' +
          '<span class="od-opt-ic">' + icon + "</span>" +
          '<span class="od-opt-tx"><span class="od-opt-main">' + U.esc(main) + "</span>" +
          (sub ? '<span class="od-opt-sub">' + U.esc(sub) + "</span>" : "") + "</span>" +
          (r.place && r.place.inside === false ? '<span class="od-opt-tag" title="Outside the city limits Rida has risk data for">no risk data</span>' : "") +
          "</li>";
      });
      if (bx.status) html += '<li class="od-status" role="presentation">' + U.esc(bx.status) + "</li>";
      ul.innerHTML = html;
      ul.hidden = !html;
      input.setAttribute("aria-expanded", String(!!html));
      if (bx.active >= 0) input.setAttribute("aria-activedescendant", "opt-" + kind + "-" + bx.active);
      else input.removeAttribute("aria-activedescendant");
      const act = U.$('[aria-selected="true"]', ul);
      if (act && act.scrollIntoView) act.scrollIntoView({ block: "nearest" });
    }

    function defaultRows(kind) {
      const rows = [];
      if (kind === "from") rows.push({ type: "gps" });
      Geo.recentPlaces().forEach((p) => rows.push({ type: "recent", place: p }));
      return rows;
    }

    function openDefault(kind) {
      const bx = boxes[kind];
      bx.rows = defaultRows(kind);
      bx.status = "";
      bx.active = -1;
      bx.open = bx.rows.length > 0;
      paintList(kind);
    }

    async function runSearch(kind, text, hard) {
      const bx = boxes[kind];
      const mine = ++searchSeq;
      bx.seq = mine;
      if (bx.ctrl) bx.ctrl.abort();
      bx.ctrl = typeof AbortController === "function" ? new AbortController() : null;
      bx.open = true;
      // Show the on-device matches at once, while the network ones load.
      bx.rows = [];
      bx.status = "Searching…";
      paintList(kind);
      try {
        const res = hard ? await Geo.lookup(text, bx.ctrl && bx.ctrl.signal) : await Geo.suggest(text, bx.ctrl && bx.ctrl.signal);
        if (bx.seq !== mine) return;
        bx.rows = res.places.map((p) => ({ type: "place", place: p }));
        bx.active = hard && bx.rows.length ? 0 : -1;
        bx.status = !res.places.length
          ? res.offline
            ? "Search can't be reached right now. Try a well-known area (like Indiranagar), tap the pin to choose on the map, or use a sample trip."
            : "No match in Bengaluru. Try a nearby landmark, or tap the pin to choose on the map."
          : res.offline
          ? "Showing well-known areas only. Full search can't be reached."
          : "";
        paintList(kind);
      } catch (e) {
        if (e && e.name === "AbortError") return;
        if (bx.seq !== mine) return;
        bx.rows = [];
        bx.status = "Search ran into a problem. Tap the pin to choose on the map.";
        paintList(kind);
      }
      return bx.rows;
    }

    function choose(kind, row) {
      if (!row) return;
      if (row.type === "gps") return useMyLocation(kind);
      const p = row.place;
      if (!p) return;
      Geo.remember(p);
      setPlace(kind, p);
    }

    function setPlace(kind, p) {
      const ll = [p.lat, p.lng];
      state[kind] = ll;
      state[kind + "Label"] = p.name;
      setPin(kind, ll, kind === "from" ? "A" : "B");
      clearResults();
      prefetchStreets();
      if (state.from && state.to) map.fitBounds(L.latLngBounds([state.from, state.to]), Object.assign({ maxZoom: 16 }, fitOpts()));
      else map.flyTo(ll, Math.max(map.getZoom(), 15), { duration: 0.6 });
      closeLists();
      renderRouteTab();
      // Like a maps app: after the start is set, go to the destination box.
      if (kind === "from" && !state.to) {
        const next = U.$("#q-to", body);
        if (next) next.focus();
      }
    }

    // A spot chosen on the map has no name yet. Look one up, quietly.
    async function nameSpot(kind, ll) {
      try {
        const name = await Geo.reverse(ll[0], ll[1]);
        const cur = state[kind];
        if (!name || !cur || cur[0] !== ll[0] || cur[1] !== ll[1] || state[kind + "Label"]) return;
        state[kind + "Label"] = name;
        const el = U.$("#q-" + kind, body);
        if (el && document.activeElement !== el) el.value = name;
      } catch (e) {
        /* the coordinates stay as the label */
      }
    }

    function useMyLocation(kind) {
      closeLists();
      if (!navigator.geolocation) {
        showMsg("This browser can't share your location. Search for a place instead.", "warn");
        return;
      }
      showMsg("Finding your location…", "");
      navigator.geolocation.getCurrentPosition(
        (pos) => {
          const lat = pos.coords.latitude;
          const lng = pos.coords.longitude;
          if (!Geo.inBox(lat, lng)) {
            showMsg("You seem to be outside Bengaluru, and Rida only covers Bengaluru. Search for a place in the city instead.", "warn");
            return;
          }
          showMsg("", "");
          setPlace(kind, { name: "My location", sub: "", kind: "", lat, lng, source: "gps", inside: Geo.inCity(lat, lng) });
        },
        (err) => {
          showMsg(
            err && err.code === 1
              ? "Location is turned off for this site. Allow it in your browser settings, or search for a place."
              : "Couldn't get your location. Search for a place instead.",
            "warn"
          );
        },
        { enableHighAccuracy: true, timeout: 10000, maximumAge: 60000 }
      );
    }

    function clearPlace(kind) {
      state[kind] = null;
      state[kind + "Label"] = null;
      setPin(kind, null);
      clearResults();
      renderRouteTab();
      const el = U.$("#q-" + kind, body);
      if (el) el.focus();
    }

    function swapPlaces() {
      const f = state.from, fl = state.fromLabel;
      state.from = state.to;
      state.fromLabel = state.toLabel;
      state.to = f;
      state.toLabel = fl;
      setPin("from", state.from, "A");
      setPin("to", state.to, "B");
      clearResults();
      prefetchStreets();
      renderRouteTab();
    }

    function bindPlaceBoxes() {
      ["from", "to"].forEach((kind) => {
        const input = U.$("#q-" + kind, body);
        const ul = U.$("#lb-" + kind, body);
        const bx = (boxes[kind] = { rows: [], active: -1, status: "", open: false, seq: 0, ctrl: null, timer: null });
        const debounce = (window.RIDA_CONFIG.geocoder && window.RIDA_CONFIG.geocoder.debounceMs) || 280;
        const minChars = (window.RIDA_CONFIG.geocoder && window.RIDA_CONFIG.geocoder.minChars) || 2;

        input.addEventListener("focus", () => {
          input.select();
          if (state.pick) endPick();
          openDefault(kind);
        });
        input.addEventListener("input", () => {
          clearTimeout(bx.timer);
          const text = input.value.trim();
          U.$('[data-clear="' + kind + '"]', body).hidden = !input.value;
          if (!text) return openDefault(kind);
          if (text.length < minChars) {
            bx.rows = [];
            bx.status = "Keep typing…";
            bx.open = true;
            return paintList(kind);
          }
          bx.timer = setTimeout(() => runSearch(kind, text, false), debounce);
        });
        input.addEventListener("keydown", async (e) => {
          if (e.key === "ArrowDown" || e.key === "ArrowUp") {
            if (!bx.open) return openDefault(kind);
            if (!bx.rows.length) return;
            e.preventDefault();
            const n = bx.rows.length;
            bx.active = e.key === "ArrowDown" ? (bx.active + 1) % n : (bx.active - 1 + n) % n;
            paintList(kind);
          } else if (e.key === "Enter") {
            e.preventDefault();
            clearTimeout(bx.timer);
            if (bx.open && bx.active >= 0 && bx.rows[bx.active]) return choose(kind, bx.rows[bx.active]);
            const text = input.value.trim();
            if (!text) return;
            const rows = await runSearch(kind, text, true);
            if (rows && rows.length && boxes[kind] === bx) choose(kind, rows[0]);
          } else if (e.key === "Escape") {
            if (bx.open) {
              e.stopPropagation();
              bx.open = false;
              paintList(kind);
            }
          }
        });
        input.addEventListener("blur", () => {
          // Give a tap on a suggestion time to land, then put the box back to
          // the chosen place so the box and the pin never disagree.
          setTimeout(() => {
            if (document.activeElement === input) return;
            clearTimeout(bx.timer);
            bx.open = false;
            paintList(kind);
            input.value = placeText(kind);
            const x = U.$('[data-clear="' + kind + '"]', body);
            if (x) x.hidden = !input.value;
          }, 160);
        });
        // mousedown keeps the input focused (touch screens send it too), and
        // the click then picks the row. Scrolling the list still works.
        ul.addEventListener("mousedown", (e) => e.preventDefault());
        ul.addEventListener("click", (e) => {
          const li = e.target.closest(".od-opt");
          if (li) choose(kind, bx.rows[Number(li.dataset.i)]);
        });
      });
      U.$$("[data-clear]", body).forEach((b) => b.addEventListener("click", () => clearPlace(b.dataset.clear)));
      U.$$("[data-pick]", body).forEach((b) => b.addEventListener("click", () => startPick(b.dataset.pick)));
      const sw = U.$("#od-swap", body);
      if (sw) sw.addEventListener("click", swapPlaces);
    }

    // ---------- route planner ----------
    function renderRouteTab() {
      const hourNow = new Date().getHours();
      let opts = '<option value="now"' + (state.depart === "now" ? " selected" : "") + ">Now (" + U.hourLabel(hourNow) + ")</option>";
      for (let h = 0; h < 24; h++)
        opts += '<option value="' + h + '"' + (String(state.depart) === String(h) ? " selected" : "") + ">" + U.hourLabel(h) + "</option>";
      const pct = Math.round(state.safety * 100);
      body.innerHTML =
        '<div class="od od-search">' +
        placeBoxHtml("from") +
        '<div class="od-swap-row"><button type="button" class="od-swap" id="od-swap" aria-label="Swap start and destination" title="Swap start and destination"' + (state.from || state.to ? "" : " disabled") + ">" + ICON.swap + "</button></div>" +
        placeBoxHtml("to") +
        '<p class="od-msg" id="od-msg" role="status" aria-live="polite" hidden></p>' +
        '<div class="row"><span class="hint">Sample trips:</span>' +
        SAMPLE_TRIPS.map((t, i) => '<button class="link" data-sample="' + i + '" title="' + U.esc(t.label) + '">' + (i + 1) + "</button>").join("") +
        "</div>" +
        '<p class="hint od-help">Type a place, street or landmark in Bengaluru, or tap the pin to choose on the map.</p></div>' +
        '<fieldset class="seg"><legend>Travel by</legend>' +
        Object.keys(RT.PROFILES)
          .map((k) => '<label><input type="radio" name="profile" value="' + k + '"' + (state.profile === k ? " checked" : "") + "><span>" + RT.PROFILES[k].label + "</span></label>")
          .join("") +
        '</fieldset><p class="hint mode-note" id="mode-note">' + U.esc(MODE_NOTES[state.profile]) + "</p>" +
        '<fieldset class="seg"><legend>Kind of route</legend>' +
        Object.keys(RR.STYLES)
          .map((k) => '<label><input type="radio" name="style" value="' + k + '"' + (state.style === k ? " checked" : "") + "><span>" + RR.STYLES[k].label + "</span></label>")
          .join("") +
        '</fieldset><p class="hint" id="style-note">' + U.esc(RR.STYLES[state.style].blurb) + "</p>" +
        '<div class="field"><label for="depart">Leaving at</label><select id="depart" class="input">' + opts + "</select></div>" +
        '<div class="slider-wrap"><label for="safety" class="field-label">How much should safety count? <span id="safety-val">' + pct + "%</span></label>" +
        '<div class="slider-track"><input type="range" id="safety" min="0" max="100" value="' + pct + '" aria-describedby="safety-help"><span class="hard-tick" style="left:' + RR.HARD_FROM * 100 + '%" aria-hidden="true"></span></div>' +
        '<div class="row-between"><span>Fastest</span><span>Safest</span></div>' +
        '<p class="hint" id="safety-help">' + safetyHelp() + "</p></div>" +
        '<button class="btn btn-lamp btn-block" id="find"' + (state.from && state.to ? "" : " disabled") + ">Find routes</button>" +
        '<div class="results" id="results" aria-live="polite"></div>';

      bindPlaceBoxes();
      refreshNote();
      U.$$("[data-sample]", body).forEach((b) =>
        b.addEventListener("click", () => {
          const t = SAMPLE_TRIPS[Number(b.dataset.sample)];
          state.from = t.from;
          state.to = t.to;
          state.fromLabel = t.fromName;
          state.toLabel = t.toName;
          setPin("from", t.from, "A");
          setPin("to", t.to, "B");
          clearResults();
          prefetchStreets();
          map.fitBounds(L.latLngBounds([t.from, t.to]), Object.assign({ maxZoom: 16 }, fitOpts()));
          renderRouteTab();
        })
      );
      U.$$('input[name="profile"]', body).forEach((r) =>
        r.addEventListener("change", () => {
          state.profile = r.value;
          U.$("#mode-note", body).textContent = MODE_NOTES[state.profile];
          if (state.results) replan();
        })
      );
      U.$$('input[name="style"]', body).forEach((r) =>
        r.addEventListener("change", () => {
          state.style = r.value;
          U.$("#style-note", body).textContent = RR.STYLES[state.style].blurb;
          U.$("#safety-help", body).innerHTML = safetyHelp();
          if (state.results) replan();
        })
      );
      U.$("#depart", body).addEventListener("change", (e) => {
        state.depart = e.target.value;
        drawRisk();
        drawReports();
        if (state.results) replan();
      });
      let timer = null;
      U.$("#safety", body).addEventListener("input", (e) => {
        state.safety = Number(e.target.value) / 100;
        U.$("#safety-val", body).textContent = Math.round(state.safety * 100) + "%";
        U.$("#safety-help", body).innerHTML = safetyHelp();
        clearTimeout(timer);
        if (state.results) timer = setTimeout(replan, 150);
      });
      U.$("#find", body).addEventListener("click", findRoutes);
      renderResults();
    }

    function safetyHelp() {
      if (state.style === "safest" && state.safety > 0)
        return "Safest never enters <strong>high</strong> or <strong>very high</strong> risk cells (red) unless there is no other way, goes round <strong>elevated</strong> ones (yellow) when the detour is reasonable, and keeps to straight, busy roads with few turns.";
      return state.safety >= RR.HARD_FROM
        ? "Routes never enter <strong>high</strong> or <strong>very high</strong> risk cells unless there is no other way, and keep clear of elevated ones where they can."
        : "Routes may cross high-risk cells when that saves a lot of time. Move the slider past the mark (" + Math.round(RR.HARD_FROM * 100) + "%) to avoid them completely.";
    }

    function clearResults() {
      state.results = null;
      state.fallback = null;
      layers.routes.clearLayers();
    }

    // Start downloading the streets as soon as both points are known, so
    // they are usually ready by the time "Find routes" is pressed.
    function prefetchStreets() {
      if (!state.from || !state.to) return;
      try {
        RG.prefetch(state.from, state.to);
      } catch (e) {
        /* the real request reports any problem */
      }
    }

    async function findRoutes() {
      if (!state.from || !state.to) return;
      stopRide();
      stopWalk();
      const token = ++state.token;
      state.loading = true;
      state.loadMsg = "Loading the streets around your trip…";
      state.results = null;
      state.fallback = null;
      layers.routes.clearLayers();
      renderResults();
      try {
        state.graph = await RG.load(state.from, state.to, (msg) => {
          if (token !== state.token) return;
          state.loadMsg = msg;
          renderResults();
        });
        state.graphErr = null;
      } catch (e) {
        console.warn("Rida: street data unavailable", e);
        state.graph = null;
        state.graphErr = e;
      }
      if (token !== state.token) return;
      if (!state.graph) await loadFallback(token);
      state.loading = false;
      replan();
    }

    // Load a corridor 1.5 km wider on each side and plan again.
    async function widenSearch() {
      const token = ++state.token;
      state.loading = true;
      state.loadMsg = "Loading streets over a wider area…";
      renderResults();
      try {
        const g = await RG.load(state.from, state.to, (msg) => {
          if (token !== state.token) return;
          state.loadMsg = msg;
          renderResults();
        }, { wide: true });
        if (token !== state.token) return;
        state.graph = g;
      } catch (e) {
        console.warn(e);
        U.toast("The wider street data couldn't be loaded: " + shortErr(e) + ".", "warn");
      }
      if (token !== state.token) return;
      state.loading = false;
      replan();
    }

    async function loadFallback(token) {
      state.loadMsg = "Street data isn't available, so asking the public routing server instead…";
      renderResults();
      try {
        const raw = await RT.candidates(state.from, state.to, state.profile, model());
        if (token === state.token) state.fallback = { raw, profile: state.profile };
      } catch (e) {
        console.error(e);
        if (token === state.token) state.fallback = null;
      }
    }

    function replan(opts) {
      if (!state.from || !state.to) return;
      const fit = !(opts && opts.fit === false);
      const mdl = model();
      if (state.graph) {
        try {
          const out = RR.plan(state.graph, { mode: state.profile, style: state.style, safety: state.safety, from: state.from, to: state.to, mdl });
          state.results = Object.assign({ kind: "graph", source: state.graph.meta.source }, out);
        } catch (e) {
          console.warn(e);
          state.results = { kind: "error", message: e.message, code: e.code };
        }
      } else if (state.fallback) {
        if (state.fallback.profile !== state.profile) {
          // Fallback routes depend on the travel mode: fetch them again.
          const token = ++state.token;
          state.loading = true;
          state.results = null;
          renderResults();
          loadFallback(token).then(() => {
            if (token !== state.token) return;
            state.loading = false;
            replan();
          });
          return;
        }
        const scored = state.fallback.raw.routes.map((r) => Object.assign({}, r, RR.exposure(r.coords, mdl)));
        const ranked = RT.rank(scored, state.safety);
        const routes = ranked.slice(0, 3).map((r, i) => Object.assign({}, r, { id: "ABC".charAt(i) }));
        const fast = scored.slice().sort((a, b) => a.durationS - b.durationS)[0];
        const fastest = Object.assign({}, fast, { id: "F" });
        routes.forEach((r) => (r.sameAsFastest = r.coords === fast.coords));
        state.results = {
          kind: "fallback",
          approx: state.fallback.raw.approx,
          routes,
          fastest,
          notes: [],
          hard: RR.isHard(state.style, state.safety),
          unavoidable: RR.isHard(state.style, state.safety) && routes[0] && routes[0].redM > 0
        };
      } else {
        state.results = { kind: "error", message: "No routing service could be reached." };
      }
      const ids = (state.results.routes || []).map((r) => r.id).concat(state.results.fastest ? ["F"] : []);
      if (!ids.includes(state.selected)) state.selected = "A";
      drawRoutes(fit);
      renderResults();
      // Bring the results into view in the panel the first time they appear.
      if (fit && state.results && state.results.routes) {
        const r = U.$("#results", body);
        if (r && r.scrollIntoView) r.scrollIntoView({ behavior: "smooth", block: "start" });
      }
    }

    function selectedRoute() {
      const res = state.results;
      if (!res || !res.routes) return null;
      if (state.selected === "F") return res.fastest;
      return res.routes.find((r) => r.id === state.selected) || res.routes[0];
    }

    // Stretches of a line that pass through High or Very high cells.
    function redRuns(coords) {
      const mdl = model();
      const runs = [];
      let cur = null;
      const pts = [];
      for (let i = 0; i < coords.length - 1; i++) {
        const a = coords[i];
        const b = coords[i + 1];
        const d = U.distM(a[0], a[1], b[0], b[1]);
        const k = Math.max(1, Math.ceil(d / 25));
        for (let j = 0; j < k; j++) pts.push([a[0] + ((b[0] - a[0]) * j) / k, a[1] + ((b[1] - a[1]) * j) / k]);
      }
      pts.push(coords[coords.length - 1]);
      pts.forEach((p) => {
        const red = M.riskAt(mdl, p[0], p[1]).level >= 2;
        if (red) {
          if (!cur) {
            cur = [];
            runs.push(cur);
          }
          cur.push(p);
        } else if (cur) {
          cur.push(p);
          cur = null;
        }
      });
      return runs.filter((r) => r.length > 1);
    }

    function drawRoutes(fit) {
      layers.routes.clearLayers();
      const res = state.results;
      if (!res || !res.routes || !res.routes.length) return;
      const sel = selectedRoute();
      const all = res.routes.slice();
      if (res.fastest && !res.routes.some((r) => r.sameAsFastest)) all.push(res.fastest);
      all.forEach((r) => {
        if (r === sel) return;
        L.polyline(r.coords, { color: ROUTE_COLORS[r.id], weight: 4, opacity: 0.75, dashArray: r.id === "F" ? "6 8" : null })
          .on("click", () => {
            state.selected = r.id;
            drawRoutes(false);
            renderResults();
          })
          .addTo(layers.routes);
      });
      const col = ROUTE_COLORS[sel.id] || ROUTE_COLORS.A;
      L.polyline(sel.coords, { color: col, weight: 16, opacity: 0.22, interactive: false }).addTo(layers.routes);
      L.polyline(sel.coords, { color: col, weight: 5, opacity: 1, interactive: false }).addTo(layers.routes);
      redRuns(sel.coords).forEach((run) =>
        L.polyline(run, { color: "#ff4d4d", weight: 7, opacity: 0.95, dashArray: "3 7", interactive: false }).addTo(layers.routes)
      );
      if (fit !== false) map.fitBounds(L.latLngBounds([].concat.apply([], all.map((r) => r.coords))), Object.assign({ maxZoom: 17 }, fitOpts()));
    }

    const mins = (s) => Math.max(1, Math.round(s / 60));
    const round10 = (m) => Math.round(m / 10) * 10;

    function exposureChip(r) {
      if (r.redM >= 20) return '<span class="level-chip lv-3">' + U.fmtInt(round10(r.redM)) + " m high-risk</span>";
      if (r.elevatedM >= 20) return '<span class="level-chip lv-1">No high-risk cells</span>';
      return '<span class="level-chip lv-0">No risk cells</span>';
    }

    function bullets(r, res) {
      const f = res.fastest;
      const items = [];
      if (r.id !== "F") {
        if (r.redM < 20) items.push("Avoids all high and very high risk cells");
        else if (res.unavoidable) items.push(U.fmtInt(round10(r.redM)) + " m through high-risk cells: there is no way round");
        else items.push(U.fmtInt(round10(r.redM)) + " m through high-risk cells (the safety setting allows it)");
      } else if (r.redM >= 20) items.push(U.fmtInt(round10(r.redM)) + " m through high or very high risk cells");
      items.push(r.elevatedM >= 20 ? U.fmtInt(round10(r.elevatedM)) + " m through elevated-risk cells" : "No elevated-risk cells");
      if (r.redM < 20 && r.clearanceM != null) {
        if (r.clearanceM < 40) items.push("Passes right by a high-risk cell");
        else items.push("Stays about " + U.fmtInt(Math.round(r.clearanceM / 50) * 50) + " m from the nearest high-risk cell");
      }
      if (r.id !== "F" && f && !r.sameAsFastest) {
        const extra = Math.round((r.durationS - f.durationS) / 60);
        items.push(
          (extra > 0 ? extra + " min longer than the fastest route" : "As quick as the fastest route") +
            (f.redM >= 20 ? ", which passes " + U.fmtInt(round10(f.redM)) + " m through high-risk cells" : "")
        );
      }
      if (res.kind === "graph") {
        if (res.style === "scenic") items.push(Math.round(r.greenShare * 100) + "% of the way beside parks, gardens or water");
        if (res.style === "quiet") items.push(Math.round(r.quietShare * 100) + "% on quiet streets and paths");
        if (res.style === "main") items.push(Math.round(r.mainShare * 100) + "% on main roads");
        if (res.style === "safest" && r.turns != null)
          items.push(r.turns + " turn" + (r.turns === 1 ? "" : "s") + ", " + Math.round(r.mainShare * 100) + "% on main roads" + (f && f.turns != null && r.id !== "F" ? " (fastest route: " + f.turns + " turns)" : ""));
        if (res.mode === "cycle" && r.pushM > 50) items.push("Walk the bike for " + U.fmtInt(round10(r.pushM)) + " m on footpaths");
      }
      if (r.nearReports) items.push(r.nearReports + " recent report" + (r.nearReports > 1 ? "s" : "") + " within 120 m");
      return '<ul class="why">' + items.map((t) => "<li>" + U.esc(t) + "</li>").join("") + "</ul>";
    }

    function routeCard(r, res, idx) {
      const pressed = state.selected === r.id;
      const isFast = r.id === "F";
      const title = isFast
        ? "Fastest route, for comparison"
        : "Route " + r.id + (idx === 0 ? (r.sameAsFastest ? ": recommended, and also the fastest" : ": recommended") : "");
      const meta = (r.distanceM / 1000).toFixed(1) + " km" + (r.via && r.via.length ? ", via " + r.via.join(" and ") : "");
      return (
        '<button class="option' + (isFast ? " option-fast" : "") + '" data-id="' + r.id + '" aria-pressed="' + pressed + '">' +
        '<span class="opt-title"><span class="dot" style="background:' + ROUTE_COLORS[r.id] + '"></span>' + U.esc(title) + "</span>" +
        '<span class="row"><span class="opt-time">' + mins(r.durationS) + " min</span>" + exposureChip(r) + "</span>" +
        '<span class="opt-meta">' + U.esc(meta) + "</span>" +
        (pressed || !isFast ? bullets(r, res) : "") +
        "</button>"
      );
    }

    function renderResults() {
      const el = U.$("#results", body);
      if (!el) return;
      if (state.loading) {
        el.innerHTML = '<div class="notice loading"><span class="spinner" aria-hidden="true"></span>' + U.esc(state.loadMsg || "Finding routes…") + "</div>";
        return;
      }
      const res = state.results;
      if (!res) {
        el.innerHTML = "";
        return;
      }
      if (res.kind === "error") {
        el.innerHTML = '<div class="notice notice-warn"><strong>No route found.</strong> ' + U.esc(res.message || "") + ". Try points closer to a street, or a different travel mode.</div>";
        return;
      }
      let html = "";
      if (res.kind === "fallback") {
        html += res.approx
          ? '<div class="notice notice-warn">Neither the street data nor the routing service could be reached, so these are approximate lines. Times are estimates.</div>'
          : '<div class="notice notice-warn"><strong>Street data couldn\'t be loaded</strong>' + (state.graphErr ? " (" + U.esc(shortErr(state.graphErr)) + ")" : "") +
            ", so these routes come from the public routing server. Rida picked the ones with the least distance through high-risk cells. Route kinds (scenic, quiet, main roads) need street data. <button class=\"link\" id=\"retry\">Try street data again</button></div>";
      }
      if (res.hard && res.unavoidable) {
        const g = res.kind === "graph" && state.graph ? state.graph.meta : null;
        const km = g && g.buf ? (g.buf / 1000).toFixed(1) : null;
        html +=
          '<div class="notice notice-risk"><strong>No way round' + (km ? " within " + km + " km" : "") + ".</strong> " +
          (res.kind === "graph" ? "For this travel mode, every street between these points" + (km ? " within " + km + " km of the direct line" : "") + " crosses a high-risk cell, so these routes keep that stretch as short as possible." : "Every route found crosses a high-risk cell, so these keep that stretch as short as possible.") +
          (g && !g.wide ? '<div class="row" style="margin-top:8px"><button class="btn btn-small btn-lamp" id="widen">Look for a way round over a wider area</button></div>' : "") +
          "</div>";
      }
      (res.notes || []).forEach((n) => (html += '<div class="notice">' + U.esc(n) + "</div>"));
      res.routes.forEach((r, i) => (html += routeCard(r, res, i)));
      if (res.routes.length === 1 && res.kind === "graph")
        html += '<p class="hint">Only one route meets the safety setting here. Other ways are much longer or cross risk cells.</p>';
      if (res.fastest && !res.routes.some((r) => r.sameAsFastest)) html += routeCard(res.fastest, res, -1);
      if (res.kind === "graph")
        html += '<p class="hint source-note">Streets &copy; OpenStreetMap contributors' + (res.source === "cache" ? " (saved copy in this browser)" : "") + ". Planned in " + res.ms + " ms.</p>";
      const selR = selectedRoute();
      const quietRoute = selR && selR.redM < 20 && selR.elevatedM < 20;
      html +=
        '<div class="notice"><strong>Try it out.</strong> Rida can walk your chosen route for you and warn you before each risky stretch. Or it can play a night cab that drifts off route, to show the check-in and alert.' +
        (quietRoute ? ' <span class="hint">This route stays clear of risk areas, so you may hear no warnings. Tap the dashed fastest route to see one.</span>' : "") +
        '<div class="row" style="margin-top:10px"><button class="btn btn-small btn-lamp" id="walk-start">' + (state.walk ? "Restart walk" : "Walk it with alerts") + '</button>' +
        '<button class="btn btn-small btn-quiet" id="ride-start">' + (state.ride ? "Restart cab ride check" : "Cab ride check") + "</button></div></div>";
      el.innerHTML = html;
      U.$$(".option", el).forEach((b) =>
        b.addEventListener("click", () => {
          state.selected = b.dataset.id;
          drawRoutes(false);
          renderResults();
        })
      );
      const retry = U.$("#retry", el);
      if (retry) retry.addEventListener("click", findRoutes);
      const widen = U.$("#widen", el);
      if (widen) widen.addEventListener("click", widenSearch);
      U.$("#ride-start", el).addEventListener("click", startRide);
      U.$("#walk-start", el).addEventListener("click", startWalk);
    }

    function shortErr(e) {
      const m = String((e && e.message) || e || "");
      if (/too_long|longer than/i.test(m) || (e && e.code === "too_long")) return "trips over " + RG.MAX_TRIP_M / 1000 + " km use the routing server";
      if (/No street-data server/i.test(m)) return "the street-data servers are busy";
      return m.length > 80 ? m.slice(0, 80) + "…" : m;
    }

    // ---------- report ----------
    function capMeter() {
      const cap = S.capStatus(role);
      const dots = Array.from({ length: cap.max }, (_, i) => '<span class="' + (i < cap.used ? "used" : "") + '"></span>').join("");
      const win = cap.hours === 1 ? "hour" : cap.hours + " hours";
      return (
        '<div class="cap-meter' + (cap.left ? "" : " is-full") + '" id="cap-meter">' +
        '<div class="row-between"><strong>' + (cap.left ? cap.left + " of " + cap.max + " reports left" : "Report limit reached") + "</strong>" +
        '<span class="hint">' + cap.max + " in any " + win + "</span></div>" +
        '<div class="cap-dots" aria-hidden="true">' + dots + "</div>" +
        '<p class="hint">' +
        (cap.left
          ? "Each report stays counted for " + win + " after you send it. Unused reports don't carry over."
          : "Your next report can be sent at " + new Date(cap.nextAt).toLocaleTimeString("en-IN", { hour: "2-digit", minute: "2-digit" }) +
            ". SOS and calling 112 are never limited.") +
        "</p></div>"
      );
    }

    function renderReportTab() {
      const kinds = C.REPORTABLE[role];
      const cap = S.capStatus(role);
      body.innerHTML =
        (isWoman
          ? ""
          : '<div class="notice"><strong>Harassment reports are made in the women\'s app.</strong> You can report street crime here. If someone is being attacked, or there is a shooting or kidnapping in progress, call 112. Those are never map reports.</div>') +
        capMeter() +
        '<form id="report-form" class="form-grid" novalidate>' +
        '<fieldset class="chips-pick" style="border:0;padding:0;margin:0"><legend class="field-label" style="margin-bottom:8px">What happened?</legend>' +
        kinds.map((k) => '<label><input type="radio" name="kind" value="' + k + '"><span>' + U.esc(C.TYPES[k].label) + "</span></label>").join("") +
        "</fieldset>" +
        '<div class="field"><span class="field-label">Where?</span>' +
        '<button type="button" class="od-field" data-pick="report" aria-pressed="false"><span class="dot" style="background:#9c3d86"></span><span class="od-text' + (state.reportPos ? "" : " placeholder") + '">' +
        (ptLabel(state.reportPos) || "Place it on the map") + "</span></button>" +
        '<p class="hint">The point is moved by up to 50 m before it is shared, so no one can tell exactly where you stood.</p></div>' +
        '<div class="field"><label for="when">When?</label><select id="when" class="input">' +
        WHEN.map((w) => '<option value="' + w.v + '">' + w.label + "</option>").join("") +
        "</select></div>" +
        '<fieldset class="chips-pick" style="border:0;padding:0;margin:0"><legend class="field-label" style="margin-bottom:8px">Vehicle involved (optional)</legend>' +
        [["none", "None"], ["twowheeler", "Two-wheeler"], ["auto", "Auto or e-rickshaw"], ["car", "Car"]]
          .map((v) => '<label><input type="radio" name="vehicle" value="' + v[0] + '"><span>' + v[1] + "</span></label>")
          .join("") +
        "</fieldset>" +
        '<fieldset class="chips-pick" style="border:0;padding:0;margin:0"><legend class="field-label" style="margin-bottom:8px">How many people? (optional)</legend>' +
        [["1", "One"], ["2", "Two"], ["3", "Three or more"]].map((v) => '<label><input type="radio" name="people" value="' + v[0] + '"><span>' + v[1] + "</span></label>").join("") +
        "</fieldset>" +
        '<fieldset class="chips-pick" style="border:0;padding:0;margin:0"><legend class="field-label" style="margin-bottom:8px">Anything else? (optional)</legend>' +
        '<label><input type="checkbox" name="weapon"><span>A weapon was shown</span></label>' +
        '<label><input type="checkbox" name="crowd"><span>It happened in a crowd</span></label>' +
        '<label><input type="checkbox" name="alone"><span>I was walking alone</span></label>' +
        "</fieldset>" +
        '<p class="hint">There is no free-text box on purpose: Rida maps places, never people, so names and photos can\'t be added.</p>' +
        '<button type="submit" class="btn btn-lamp btn-block"' + (cap.left ? "" : " disabled") + ">Submit report</button>" +
        "</form>" +
        '<div class="notice notice-risk"><strong>In danger right now?</strong> Call 112 from your phone. This test build doesn\'t place calls.</div>';

      U.$(".od-field", body).addEventListener("click", () => startPick("report"));
      U.$("#report-form", body).addEventListener("submit", submitReport);
    }

    function moTag(f) {
      if (f.weapon) return "knife-point";
      if (f.vehicle === "twowheeler" && Number(f.people) >= 2) return "bike-pair";
      if (f.vehicle === "auto") return "auto-follow";
      if (f.vehicle === "car") return "car-follow";
      if (f.crowd) return "crowd-groping";
      if (f.alone) return "lone-walker";
      return null;
    }

    async function submitReport(e) {
      e.preventDefault();
      const form = e.target;
      const kindEl = form.querySelector('input[name="kind"]:checked');
      if (!kindEl) return U.toast("Choose what happened first.", "warn");
      if (!state.reportPos) return U.toast("Place the report on the map first.", "warn");
      const kind = kindEl.value;
      if (!C.REPORTABLE[role].includes(kind)) return U.toast("That type of report isn't available here.", "warn");
      const vehicleEl = form.querySelector('input[name="vehicle"]:checked');
      const peopleEl = form.querySelector('input[name="people"]:checked');
      const f = {
        vehicle: vehicleEl ? vehicleEl.value : null,
        people: peopleEl ? peopleEl.value : null,
        weapon: form.querySelector('input[name="weapon"]').checked,
        crowd: form.querySelector('input[name="crowd"]').checked,
        alone: form.querySelector('input[name="alone"]').checked
      };
      // Shift the point by up to 50 m in a random direction.
      const ang = Math.random() * 2 * Math.PI;
      const dist = Math.sqrt(Math.random()) * 50;
      const [lat, lng] = U.offsetM(state.reportPos[0], state.reportPos[1], Math.cos(ang) * dist, Math.sin(ang) * dist);
      const hoursAgo = Number(U.$("#when", form).value);
      const btn = form.querySelector('button[type="submit"]');
      btn.disabled = true;
      try {
        const rec = await S.addReport({
          kind,
          lat: +lat.toFixed(6),
          lng: +lng.toFixed(6),
          ts: Date.now() - hoursAgo * 3600000 - Math.floor(Math.random() * 20) * 60000,
          reporterRole: role,
          mo: moTag(f),
          vehicle: f.vehicle,
          people: f.people ? Number(f.people) : null
        });
        U.toast(
          rec.delivery === "queued"
            ? "Report saved on this device. It will be sent as soon as you're back online."
            : "Report sent. It is on the map now. If others report the same place, it counts for more.",
          "ok"
        );
        state.reportPos = null;
        setPin("report", null);
        state.tab = "mine";
        renderTab();
      } catch (err) {
        console.error(err);
        if (err.code === "cap") {
          U.toast(
            "You've reached the report limit. Your next report can be sent at " +
              new Date(err.nextAt).toLocaleTimeString("en-IN", { hour: "2-digit", minute: "2-digit" }) + ". In danger? Call 112.",
            "warn"
          );
          renderReportTab();
        } else if (/permission|insufficient/i.test(err.message || "")) {
          U.toast("The server refused this report. You may have reached the report limit, or your device clock is wrong.", "warn");
          btn.disabled = false;
        } else {
          U.toast("The report wasn't saved: " + (err.message || err), "warn");
          btn.disabled = false;
        }
      }
    }

    // ---------- my reports ----------
    function myReports() {
      const me = S.deviceId();
      return S.getUserReports()
        .filter((r) => r.uid === me)
        .sort((a, b) => b.createdAt - a.createdAt);
    }

    function statusOf(r, rec) {
      if (r.status === "withdrawn") return { cls: "dismissed", label: "You withdrew this report" };
      if (rec && rec.event && rec.event.members.some((x) => x.source === "app" && x.id !== r.id && x.uid !== r.uid)) return { cls: "verified", label: "Others reported it too" };
      if (rec && rec.corroborations >= 2) return { cls: "verified", label: "Others reported nearby too" };
      return { cls: "pending", label: "Received: on the map" };
    }

    function renderMine() {
      const mdl = model();
      const byId = new Map(mdl.records.map((r) => [r.id, r]));
      const mine = myReports();
      const cap = S.capStatus(role);
      if (!mine.length) {
        body.innerHTML =
          capMeter() +
          '<p class="empty" style="color:var(--muted-on-dark)">You haven\'t reported anything yet. Reports you make appear here with their status.</p>';
        return;
      }
      body.innerHTML =
        (cap.used ? capMeter() : "") +
        '<ul class="my-list">' +
        mine
          .map((r) => {
            const rec = byId.get(r.id);
            const st = statusOf(r, rec);
            return (
              '<li><div class="row-between"><strong>' + U.esc(C.TYPES[r.kind] ? C.TYPES[r.kind].label : r.kind) + '</strong><span class="status st-' + st.cls + '">' + U.esc(st.label) + "</span></div>" +
              '<span class="hint">' + U.fmtDateTime(r.ts) + ", sent " + U.fmtAgo(r.createdAt) + "</span>" +
              '<button class="link" data-goto="' + r.lat + "," + r.lng + '">Show on map</button></li>'
            );
          })
          .join("") +
        "</ul>";
      U.$$("[data-goto]", body).forEach((b) =>
        b.addEventListener("click", () => {
          const [la, ln] = b.dataset.goto.split(",").map(Number);
          map.setView([la, ln], 16);
        })
      );
    }

    // ---------- ride check demo ----------
    const hudHost = U.$(".c-map", root);
    function stopRide() {
      if (state.ride) {
        clearInterval(state.ride.timer);
        clearInterval(state.ride.countdown);
        if (state.ride.modal) state.ride.modal.close();
        if (state.ride.hud) state.ride.hud.remove();
      }
      state.ride = null;
      layers.ride.clearLayers();
      U.$("#legend", root).hidden = false;
    }

    function startRide() {
      const sel = selectedRoute();
      if (!sel) return;
      stopRide();
      stopWalk();
      stopArea();
      const route = sel.coords;
      const hud = document.createElement("div");
      hud.className = "ride-hud";
      hud.innerHTML =
        '<div class="row-between"><strong id="ride-title">Ride check on</strong><button class="btn btn-small btn-quiet" id="ride-stop">Stop</button></div>' +
        '<span class="hint" id="ride-status">Following the planned route.</span><div class="bar"><span id="ride-bar"></span></div>';
      hudHost.appendChild(hud);
      U.$("#legend", root).hidden = true;
      U.$("#ride-stop", hud).addEventListener("click", stopRide);
      L.polyline(route, { color: "#2f9e6e", weight: 3, opacity: 0.9 }).addTo(layers.ride);
      const marker = L.marker(route[0], { icon: RM.pinIcon("ride", "🚕"), keyboard: false, zIndexOffset: 1000 }).addTo(layers.ride);
      const trail = L.polyline([], { color: "#ff4d4d", weight: 4, opacity: 0.9, dashArray: "4 6" }).addTo(layers.ride);
      const ride = { hud, marker, trail, route, f: 0, phase: "route", dev: null, devStep: 0, timer: null, countdown: null, modal: null };
      state.ride = ride;
      const TICK = 100, ROUTE_MS = 26000, DEV_TICKS = 80;

      ride.timer = setInterval(() => {
        if (ride.phase === "route") {
          ride.f = Math.min(1, ride.f + TICK / ROUTE_MS);
          marker.setLatLng(U.pointAlong(route, ride.f));
          U.$("#ride-bar", hud).style.width = Math.round(ride.f * 100) + "%";
          if (!ride.deviated && ride.f >= 0.35) beginDeviation();
          if (ride.f >= 1) {
            clearInterval(ride.timer);
            U.$("#ride-title", hud).textContent = "Ride complete";
            U.$("#ride-status", hud).textContent = "You reached your destination. The demo ends here.";
          }
        } else if (ride.phase === "deviate") {
          ride.devStep++;
          const t = Math.min(1, ride.devStep / DEV_TICKS);
          const p = [ride.dev.from[0] + (ride.dev.to[0] - ride.dev.from[0]) * t, ride.dev.from[1] + (ride.dev.to[1] - ride.dev.from[1]) * t];
          marker.setLatLng(p);
          trail.addLatLng(p);
          const off = U.distToPolylineM(p[0], p[1], route);
          const lv = M.riskAt(model(), p[0], p[1]).level;
          U.$("#ride-status", hud).textContent = "Off route by " + Math.round(off) + " m.";
          if ((off > 150 && lv >= 2) || off > 450 || t >= 1) checkIn(p, off, lv);
        } else if (ride.phase === "return") {
          ride.devStep++;
          const t = Math.min(1, ride.devStep / 40);
          const p = [ride.back.from[0] + (ride.back.to[0] - ride.back.from[0]) * t, ride.back.from[1] + (ride.back.to[1] - ride.back.from[1]) * t];
          marker.setLatLng(p);
          if (t >= 1) {
            ride.phase = "route";
            hud.classList.remove("alerting");
            U.$("#ride-status", hud).textContent = "Back on the planned route.";
          }
        }
      }, TICK);

      function beginDeviation() {
        ride.deviated = true;
        const here = U.pointAlong(route, ride.f);
        const mdl = model();
        let target = null, best = Infinity;
        mdl.cells.forEach((v) => {
          if (v.level < 2) return;
          const [la, ln] = h3.cellToLatLng(v.cell);
          const d = U.distM(here[0], here[1], la, ln);
          if (d < 300 || d > 2500) return;
          if (U.distToPolylineM(la, ln, route) < 250) return;
          if (d < best) {
            best = d;
            target = [la, ln];
          }
        });
        if (!target) target = U.offsetM(here[0], here[1], 600, 500);
        ride.dev = { from: here, to: target };
        ride.devStep = 0;
        ride.phase = "deviate";
        trail.setLatLngs([here]);
        marker.setIcon(L.divIcon({ className: "rida-pin rida-pin-ride alert", html: "<span>🚕</span>", iconSize: [26, 26], iconAnchor: [13, 13] }));
        hud.classList.add("alerting");
        U.$("#ride-title", hud).textContent = "Ride check: vehicle left the route";
      }

      function checkIn(p, off, lv) {
        ride.phase = "paused";
        let left = Math.max(5, Number(window.RIDA_CONFIG.rideCheckSeconds) || 12);
        ride.modal = U.modal({
          title: "Are you OK?",
          tone: "alert",
          dismissable: false,
          html:
            "<p>Your ride has left the planned route by about " + Math.round(off) + " m and is heading into an area with a " +
            M.LEVEL_NAMES[Math.max(lv, 2)].toLowerCase() + " risk score.</p>" +
            '<p>If you don\'t answer, Rida alerts your trusted contacts.</p><div class="countdown" id="cd">' + left + "</div>" +
            '<p class="muted">A real trip would wait about 60 seconds. The demo waits ' + left + ".</p>",
          actions: [
            { label: "I'm safe", kind: "safe", onClick: () => riderOk(p, off, lv) },
            { label: "Get help now", kind: "danger", onClick: () => escalate(p, off, lv) }
          ]
        });
        ride.countdown = setInterval(() => {
          left--;
          const cd = document.getElementById("cd");
          if (cd) cd.textContent = String(Math.max(0, left));
          if (left <= 0) {
            clearInterval(ride.countdown);
            if (ride.modal) ride.modal.close();
            escalate(p, off, lv);
          }
        }, 1000);
      }

      function logAlert(p, off, lv, outcome) {
        S.addRideAlert({
          lat: +p[0].toFixed(5),
          lng: +p[1].toFixed(5),
          ts: Date.now(),
          role,
          outcome,
          deviationM: Math.round(off),
          level: lv,
          profile: state.profile
        }).catch((e) => console.error(e));
      }

      function riderOk(p, off, lv) {
        clearInterval(ride.countdown);
        ride.modal = null;
        logAlert(p, off, lv, "rider_ok");
        U.$("#ride-status", hud).textContent = "Thanks. Rida will keep watching the route.";
        ride.back = { from: p, to: U.pointAlong(route, Math.min(1, ride.f + 0.06)) };
        ride.f = Math.min(1, ride.f + 0.06);
        ride.devStep = 0;
        ride.phase = "return";
      }

      function escalate(p, off, lv) {
        clearInterval(ride.countdown);
        clearInterval(ride.timer);
        ride.modal = null;
        logAlert(p, off, lv, "escalated");
        U.$("#ride-title", hud).textContent = "Help alert sent (test)";
        U.$("#ride-status", hud).textContent = "In a real trip, trusted contacts and police would now see this ride.";
        U.modal({
          title: "Help alert sent (test)",
          tone: "alert",
          html:
            "<ul><li>Your trusted contacts get your live location and the ride details.</li>" +
            "<li>A police alert is prepared with the trip time, the vehicle details from the ride app, your live position and the path it took off route.</li>" +
            "<li>Rida offers to connect you to Dial 112.</li></ul>" +
            "<p><strong>Nothing was actually sent and no one was called.</strong> The police console now shows this test alert.</p>",
          actions: [{ label: "End the demo", onClick: () => stopRide() }]
        });
      }
    }

    // ---------- stay safe: area alerts, trip sharing, fake call ----------
    const hudHost0 = U.$(".c-map", root);
    const hud = Safety.createHud(hudHost0, {
      onReroute() {
        stopWalk();
        stopArea();
        hud.hide();
        state.tab = "route";
        renderTab();
      }
    });
    const watcher = Safety.createWatcher({
      getModel: model,
      minLevel: () => state.area.min,
      onEvent(ev) {
        state.area.last = ev;
        const m = ev.zone === "approach" ? Math.round(ev.m / 10) * 10 : null;
        if (ev.changed || (ev.zone === "approach" && m !== state.area.shownM)) {
          state.area.shownM = m;
          if (ev.zone !== "clear" || ev.wasAlert) hud.show(ev);
        }
        paintMe(ev);
        updateAreaPill();
      }
    });

    function meIcon() {
      return L.divIcon({ className: "rida-pin rida-pin-me", html: "<span></span>", iconSize: [26, 26], iconAnchor: [13, 13] });
    }
    function paintMe(ev) {
      const mk = (state.walk && state.walk.marker) || state.area.marker;
      const el = mk && mk.getElement && mk.getElement();
      if (!el) return;
      el.classList.toggle("warn", ev.zone === "approach" || (ev.zone === "inside" && ev.level < 3));
      el.classList.toggle("alert", ev.zone === "inside" && ev.level >= 3);
    }
    function currentPos() {
      if (state.walk && state.walk.marker) {
        const ll = state.walk.marker.getLatLng();
        return [ll.lat, ll.lng];
      }
      if (state.area.marker) {
        const ll = state.area.marker.getLatLng();
        return [ll.lat, ll.lng];
      }
      if (state.from) return state.from;
      const c = map.getCenter();
      return [c.lat, c.lng];
    }

    function pillFor(ev) {
      if (!state.area.on) return { cls: "sp-off", text: "Alerts are off" };
      if (!ev) return { cls: "sp-0", text: "Drag the dot to start" };
      if (ev.zone === "approach") return { cls: "sp-" + ev.level, text: M.LEVEL_NAMES[ev.level] + " risk area ahead, about " + Math.round(ev.m / 10) * 10 + " m" };
      if (ev.zone === "inside") return { cls: "sp-" + ev.level, text: "Inside a " + M.LEVEL_NAMES[ev.level].toLowerCase() + " risk area" };
      return { cls: "sp-0", text: "No risk area near you" };
    }
    function updateAreaPill() {
      const el = U.$("#area-pill", body);
      if (!el) return;
      const p = pillFor(state.area.last);
      el.className = "status-pill " + p.cls;
      el.innerHTML = "<i></i>" + U.esc(p.text);
    }

    function startArea() {
      stopRide();
      stopWalk();
      state.area.on = true;
      state.area.last = null;
      state.area.shownM = null;
      watcher.reset();
      const start = state.from || [map.getCenter().lat, map.getCenter().lng];
      if (!map.getBounds().contains(start)) map.setView(start, 16);
      const mk = L.marker(start, { draggable: true, icon: meIcon(), keyboard: false, zIndexOffset: 1200 }).addTo(layers.me);
      mk.bindTooltip("Drag me along a street", { permanent: true, direction: "top", offset: [0, -16], className: "rida-tip" });
      const move = () => {
        const ll = mk.getLatLng();
        mk.unbindTooltip();
        watcher.update([ll.lat, ll.lng]);
      };
      mk.on("drag", move);
      mk.on("dragend", move);
      state.area.marker = mk;
      watcher.update(start);
    }
    function stopArea() {
      if (state.area.marker) layers.me.removeLayer(state.area.marker);
      state.area.marker = null;
      if (state.area.on) {
        state.area.on = false;
        state.area.last = null;
        hud.hide();
        watcher.reset();
      }
      const sw = U.$("#area-on", body);
      if (sw) sw.checked = false;
      updateAreaPill();
    }

    // ---------- walk the chosen route with heads-up alerts (demo) ----------
    function stopWalk() {
      if (state.walk) {
        clearInterval(state.walk.timer);
        if (state.walk.hud) state.walk.hud.remove();
        layers.me.clearLayers();
        state.walk = null;
        watcher.reset();
        hud.hide();
      }
    }

    function startWalk() {
      const sel = selectedRoute();
      if (!sel) return;
      stopRide();
      stopWalk();
      stopArea();
      const route = sel.coords;
      const total = U.polylineLengthM(route);
      const bar = document.createElement("div");
      bar.className = "ride-hud";
      bar.innerHTML =
        '<div class="row-between"><strong id="walk-title">Walking with Rida (demo)</strong><button class="btn btn-small btn-quiet" id="walk-stop">Stop</button></div>' +
        '<span class="hint" id="walk-status">Rida is walking your route and will warn you before any risky stretch.</span><div class="bar"><span id="walk-bar"></span></div>';
      hudHost0.appendChild(bar);
      U.$("#legend", root).hidden = true;
      U.$("#walk-stop", bar).addEventListener("click", () => {
        stopWalk();
        U.$("#legend", root).hidden = false;
      });
      const marker = L.marker(route[0], { icon: meIcon(), keyboard: false, zIndexOffset: 1200 }).addTo(layers.me);
      const trail = L.polyline([route[0]], { color: "#5a4bd8", weight: 6, opacity: 0.95, interactive: false }).addTo(layers.me);
      const DEMO_MS = Math.min(60000, Math.max(30000, total * 16));
      const TICK = 150;
      const w = { route, total, f: 0, marker, trail, hud: bar, timer: null, lastShare: 0 };
      state.walk = w;
      watcher.reset();
      w.timer = setInterval(() => {
        w.f = Math.min(1, w.f + TICK / DEMO_MS);
        const pos = U.pointAlong(route, w.f);
        marker.setLatLng(pos);
        trail.addLatLng(pos);
        const walked = w.f * total;
        const aheadPts = Safety.AHEAD_STEPS.filter((d) => walked + d <= total).map((d) => ({ m: d, p: U.pointAlong(route, Math.min(1, (walked + d) / total)) }));
        watcher.update(pos, { aheadPts });
        U.$("#walk-bar", bar).style.width = Math.round(w.f * 100) + "%";
        if (!map.getBounds().pad(-0.25).contains(pos)) map.panTo(pos, { animate: true, duration: 0.4 });
        if (state.trip && Date.now() - w.lastShare > 600) {
          w.lastShare = Date.now();
          Safety.Trips.update(state.trip, { pos, progress: w.f });
        }
        if (w.f >= 1) {
          clearInterval(w.timer);
          U.$("#walk-title", bar).textContent = "You have arrived";
          U.$("#walk-status", bar).innerHTML = state.trip
            ? 'Tell the people watching your trip: <button class="link" id="walk-safe">I reached safely</button>'
            : "The demo ends here.";
          const safeBtn = U.$("#walk-safe", bar);
          if (safeBtn)
            safeBtn.addEventListener("click", () => {
              Safety.Trips.end(state.trip, "safe");
              Safety.sounds.ok();
              U.$("#walk-status", bar).textContent = "Your contacts can see that you reached safely.";
            });
        }
      }, TICK);
    }

    // ---------- trip sharing ----------
    function activeTrip() {
      return state.trip ? Safety.Trips.get(state.trip) : null;
    }
    function startShare() {
      const sel = selectedRoute();
      const pos = currentPos();
      const t = Safety.Trips.create({
        who: name || "Your friend",
        pos,
        route: sel ? sel.coords : [],
        label: state.from && state.to ? "From " + placeText("from") + " to " + placeText("to") : "Sharing live position"
      });
      state.trip = t.id;
      return t;
    }
    function stopShare(status) {
      if (state.trip) Safety.Trips.end(state.trip, status || "safe");
      state.trip = null;
    }

    function contactsHtml() {
      const list = Safety.Contacts.all();
      return (
        '<div class="contacts">' +
        list.map((n) => '<div class="contact"><span class="av">' + U.esc(n.charAt(0).toUpperCase()) + "</span><span>" + U.esc(n) + '</span><button data-rm="' + U.esc(n) + '" aria-label="Remove ' + U.esc(n) + '">&times;</button></div>').join("") +
        "</div>" +
        (list.length < 3
          ? '<form class="add-contact" id="add-contact"><input class="input" id="contact-name" maxlength="24" placeholder="Add a trusted contact (name only)" autocomplete="off"><button class="btn btn-small btn-quiet" type="submit">Add</button></form>'
          : '<p class="fine">Up to three contacts.</p>')
      );
    }

    function renderStayTab() {
      const p = pillFor(state.area.last);
      const trip = activeTrip();
      const link = trip ? Safety.Trips.link(trip.id) : "";
      body.innerHTML =
        '<div class="stay">' +
        // area alerts
        '<section class="card"><div class="switch-row"><h2><span class="ico amber">' + Safety.ICONS.bell + "</span>Area alerts</h2>" +
        '<label class="switch"><input type="checkbox" id="area-on"' + (state.area.on ? " checked" : "") + '><span class="track"></span><span class="thumb"></span><span class="sr-only">Turn area alerts on</span></label></div>' +
        "<p>Rida warns you before you walk into a higher-risk area, and again while you are inside one. In the real app this runs quietly on your phone.</p>" +
        '<span class="status-pill ' + p.cls + '" id="area-pill" style="justify-self:start"><i></i>' + U.esc(p.text) + "</span>" +
        '<div class="chip-row" role="group" aria-label="Which areas to warn about">' +
        '<button class="chip-btn" data-min="2" aria-pressed="' + (state.area.min === 2) + '">High and very high</button>' +
        '<button class="chip-btn" data-min="1" aria-pressed="' + (state.area.min === 1) + '">Also elevated</button></div>' +
        '<p class="fine">Prototype: switch it on, then drag the purple dot along a street on the map. Or plan a route and press "Walk it with alerts". Rida only reads your location if you ask it to, in the route search.</p></section>' +
        // trip sharing
        '<section class="card"><h2><span class="ico mint">' + Safety.ICONS.share + "</span>Share my trip</h2>" +
        "<p>People you trust follow your trip on a link in any browser. They don't need the app.</p>" +
        contactsHtml() +
        (trip
          ? '<div class="linkbox"><code>' + U.esc(link) + '</code><button class="btn btn-small btn-quiet" id="copy-link">Copy</button></div>' +
            '<div class="row"><a class="btn btn-small btn-lamp" href="' + U.esc(link) + '" target="_blank" rel="noopener">See what contacts see</a>' +
            '<button class="btn btn-small btn-safe" id="trip-safe">I reached safely</button>' +
            '<button class="btn btn-small btn-quiet" id="trip-stop">Stop sharing</button></div>'
          : '<button class="btn btn-lamp btn-block" id="trip-start">Start sharing my trip</button>') +
        '<p class="fine">Prototype: the link works only in this browser, so you can open it in another tab to see it update. Contacts are names only here; no phone numbers are collected.</p></section>' +
        // fake call
        '<section class="card"><h2><span class="ico rose">' + Safety.ICONS.phone + "</span>Fake call</h2>" +
        "<p>Need a reason to leave, or want someone to think you are on the phone? Rida rings like a real call.</p>" +
        '<div class="field"><label for="fc-name">Who is calling?</label><input id="fc-name" class="input" maxlength="24" value="Mom" autocomplete="off"></div>' +
        '<div class="chip-row" role="group" aria-label="Ring after">' +
        [[0, "Now"], [10, "10 s"], [30, "30 s"], [60, "1 min"]].map((d) => '<button class="chip-btn" data-fc="' + d[0] + '" aria-pressed="' + (state.fcDelay === d[0]) + '">' + d[1] + "</button>").join("") +
        '</div><button class="btn btn-lamp btn-block" id="fc-start">Start fake call</button>' +
        '<p class="fine">A pretend call. It needs no signal and no one is dialled.</p></section>' +
        // SOS
        '<section class="card"><h2><span class="ico rose">' + Safety.ICONS.sos + "</span>SOS</h2>" +
        "<p>The red SOS button is always on the map. Hold it for 2 seconds to see what the real app would do: call 112, text your contacts, save audio, share your live trip and send an SMS if there is no internet.</p>" +
        '<button class="btn btn-quiet" id="sos-try">Try the SOS screen</button></section>' +
        "</div>";

      U.$("#area-on", body).addEventListener("change", (e) => {
        if (e.target.checked) startArea();
        else stopArea();
        updateAreaPill();
      });
      U.$$("[data-min]", body).forEach((b) =>
        b.addEventListener("click", () => {
          state.area.min = Number(b.dataset.min);
          U.$$("[data-min]", body).forEach((x) => x.setAttribute("aria-pressed", String(x === b)));
          watcher.reset();
          if (state.area.marker) {
            const ll = state.area.marker.getLatLng();
            watcher.update([ll.lat, ll.lng]);
          }
        })
      );
      U.$$("[data-rm]", body).forEach((b) =>
        b.addEventListener("click", () => {
          Safety.Contacts.remove(b.dataset.rm);
          renderStayTab();
        })
      );
      const form = U.$("#add-contact", body);
      if (form)
        form.addEventListener("submit", (e) => {
          e.preventDefault();
          Safety.Contacts.add(U.$("#contact-name", body).value);
          renderStayTab();
        });
      const ts = U.$("#trip-start", body);
      if (ts)
        ts.addEventListener("click", () => {
          startShare();
          renderStayTab();
          U.toast("Trip sharing is on. Open the link in a new tab to see what a contact sees.", "ok");
        });
      const cl = U.$("#copy-link", body);
      if (cl)
        cl.addEventListener("click", () => {
          try {
            navigator.clipboard.writeText(link);
            U.toast("Link copied.", "ok");
          } catch (e) {
            U.toast("Select the link and copy it.", "warn");
          }
        });
      const tsafe = U.$("#trip-safe", body);
      if (tsafe)
        tsafe.addEventListener("click", () => {
          stopShare("safe");
          Safety.sounds.ok();
          U.toast("Your contacts can see that you reached safely.", "ok");
          renderStayTab();
        });
      const tstop = U.$("#trip-stop", body);
      if (tstop)
        tstop.addEventListener("click", () => {
          stopShare("safe");
          renderStayTab();
        });
      U.$$("[data-fc]", body).forEach((b) =>
        b.addEventListener("click", () => {
          state.fcDelay = Number(b.dataset.fc);
          U.$$("[data-fc]", body).forEach((x) => x.setAttribute("aria-pressed", String(x === b)));
        })
      );
      U.$("#fc-start", body).addEventListener("click", () => {
        Safety.fakeCall({ name: U.$("#fc-name", body).value, delaySec: state.fcDelay });
        if (state.fcDelay) U.toast("Your phone will ring in " + (state.fcDelay >= 60 ? "1 minute" : state.fcDelay + " seconds") + ".", "ok");
      });
      U.$("#sos-try", body).addEventListener("click", openSos);
    }

    // ---------- SOS ----------
    function openSos() {
      Safety.openSOS({
        role,
        getPos: currentPos,
        getTrip: activeTrip,
        makeTrip: startShare
      });
    }
    U.$("#sos", root).addEventListener("click", openSos);

    // ---------- toggles and switching ----------
    U.$("#tg-risk", root).addEventListener("click", (e) => {
      state.showRisk = !state.showRisk;
      e.currentTarget.setAttribute("aria-pressed", String(state.showRisk));
      drawRisk();
    });
    U.$("#tg-reports", root).addEventListener("click", (e) => {
      state.showReports = !state.showReports;
      e.currentTarget.setAttribute("aria-pressed", String(state.showReports));
      drawReports();
    });
    U.$("#sheet-handle", root).addEventListener("click", () => {
      const panel = U.$(".c-panel", root);
      const open = panel.classList.toggle("expanded");
      U.$("#sheet-handle", root).setAttribute("aria-expanded", String(open));
      setTimeout(() => map.invalidateSize(), 280);
    });
    U.$("#switch-role", root).addEventListener("click", () => {
      S.clearSession();
      window.RidaApp.go("#/");
    });

    drawRisk();
    drawReports();
    renderTab();
    setTimeout(() => map.invalidateSize(), 50);

    return {
      refresh() {
        drawRisk();
        drawReports();
          if (state.tab === "mine") renderMine();
        else if (state.tab === "report") {
          const m = U.$("#cap-meter", body);
          if (m) m.outerHTML = capMeter();
          const btn = U.$('#report-form button[type="submit"]', body);
          if (btn) btn.disabled = !S.capStatus(role).left;
        }
        // New reports or test records change the risk under the routes.
        if (state.results && state.results.kind !== "error" && !state.loading) replan({ fit: false });
      },
      destroy() {
        stopRide();
        stopWalk();
        stopArea();
        hud.destroy();
        document.removeEventListener("keydown", onKey);
        RM.removeMap(map);
      }
    };
  }

  window.RidaCitizen = { mount };
})();
