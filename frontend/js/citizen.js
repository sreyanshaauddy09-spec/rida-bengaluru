/*
 * Rida: the app for women and men.
 * One map and one route planner for both. Reporting differs:
 *   women: harassment, stalking, groping, unsafe spots + street crime
 *   men:   street crime only (snatching, robbery, assault, theft)
 *   murder, shootings, kidnapping in progress: never a map report; call 112.
 * Report caps: women 7 in any 2 hours, men 5 in any 4 hours (config.js).
 *
 * Layout: a full-screen map; a "Where to?" search at the top; a bottom sheet
 * you can drag between peek, half and full (sheet.js) holding four tabs;
 * a full-screen place search (placesearch.js); Start navigation (navigate.js).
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
  const Sheet = window.RidaSheet;
  const PS = window.RidaPlaceSearch;
  const Nav = window.RidaNav;

  // A few trips to try from the search screen (for testing).
  const SAMPLE_TRIPS = [
    { from: [12.9775, 77.572], to: [12.9755, 77.607], fromName: "Majestic", toName: "MG Road", label: "Majestic to MG Road" },
    { from: [12.9784, 77.6408], to: [12.9352, 77.6245], fromName: "Indiranagar", toName: "Koramangala", label: "Indiranagar to Koramangala" },
    { from: [12.9299, 77.583], to: [12.9644, 77.5776], fromName: "Jayanagar", toName: "KR Market", label: "Jayanagar to KR Market" }
  ];
  // Used when someone tests from outside Bengaluru.
  const TEST_SPOT = { name: "Majestic (test spot)", sub: "", kind: "", lat: 12.9775, lng: 77.572, source: "test", inside: true };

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

  const ICON = {
    search: '<svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true"><circle cx="11" cy="11" r="6.5" fill="none" stroke="currentColor" stroke-width="2.2"/><path d="m16 16 4.5 4.5" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"/></svg>',
    layers: '<svg viewBox="0 0 24 24" width="22" height="22" aria-hidden="true"><path d="M12 3 2.5 8 12 13l9.5-5zM2.5 12.5 12 17.5l9.5-5M2.5 16.5 12 21.5l9.5-5" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linejoin="round"/></svg>',
    locate: '<svg viewBox="0 0 24 24" width="22" height="22" aria-hidden="true"><circle cx="12" cy="12" r="3.2" fill="none" stroke="currentColor" stroke-width="2"/><path d="M12 2.5v3M12 18.5v3M2.5 12h3M18.5 12h3" stroke="currentColor" stroke-width="2" stroke-linecap="round"/><circle cx="12" cy="12" r="7.5" fill="none" stroke="currentColor" stroke-width="2"/></svg>',
    swap: '<svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true"><path d="M8 4v14m0 0-3-3m3 3 3-3M16 20V6m0 0-3 3m3-3 3 3" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>',
    x: '<svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true"><path d="M6 6l12 12M18 6 6 18" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"/></svg>',
    walk: '<svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true"><circle cx="13" cy="4.5" r="2" fill="currentColor"/><path d="M10 21l2-6-2.5-2.5L11 8l-3 2v3M12 15l3 2.5V21M13.5 8.5l3 3 3-1" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>',
    cycle: '<svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true"><circle cx="6" cy="16" r="3.5" fill="none" stroke="currentColor" stroke-width="2"/><circle cx="18" cy="16" r="3.5" fill="none" stroke="currentColor" stroke-width="2"/><path d="M6 16l4-8h4l4 8M10 8 12 16M9 6h3" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>',
    twowheeler: '<svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true"><circle cx="5.5" cy="16.5" r="3" fill="none" stroke="currentColor" stroke-width="2"/><circle cx="18.5" cy="16.5" r="3" fill="none" stroke="currentColor" stroke-width="2"/><path d="M8 16.5h6l3-7h-3M14 16.5l-1.5-5H9" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>',
    car: '<svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true"><path d="M4 16v-4l2-5h12l2 5v4M4 16h16M4 16v2.5M20 16v2.5M7 12h10" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/><circle cx="7.5" cy="14.5" r=".8" fill="currentColor"/><circle cx="16.5" cy="14.5" r=".8" fill="currentColor"/></svg>'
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
      trip: null,
      area: { on: false, min: 2, marker: null, shownM: null, last: null },
      fcDelay: 10,
      token: 0,
      moreOpen: false,
      drop: null,
      card: null,
      here: null,
      pickedAt: 0,
      searching: false
    };
    const name = ctx.session && ctx.session.name ? ctx.session.name : "";
    const initial = (name || (isWoman ? "W" : "M")).charAt(0).toUpperCase();

    root.innerHTML =
      '<div class="citizen">' +
      '<section class="c-map" aria-label="Map">' +
      '<div class="map" id="c-map-el"></div>' +
      '<div class="map-top" id="map-top">' +
      '<button type="button" class="search-pill" id="open-search" aria-label="Search for a place">' + ICON.search + '<span id="pill-text">Where to?</span></button>' +
      '<button type="button" class="avatar-btn" id="open-menu" aria-label="Account and test information" aria-haspopup="true" aria-expanded="false">' + U.esc(initial) + "</button>" +
      "</div>" +
      '<span class="test-badge" id="test-badge">Test build &middot; synthetic data</span>' +
      '<div class="map-fabs" id="map-fabs">' +
      '<button type="button" class="fab" id="fab-layers" aria-label="Map layers" aria-expanded="false" aria-haspopup="true">' + ICON.layers + "</button>" +
      '<button type="button" class="fab" id="fab-locate" aria-label="Show where I am">' + ICON.locate + "</button>" +
      '<div class="fab-zoom"><button type="button" class="fab" id="fab-zin" aria-label="Zoom in">+</button><button type="button" class="fab" id="fab-zout" aria-label="Zoom out">&minus;</button></div>' +
      "</div>" +
      '<div class="pop pop-layers" id="pop-layers" hidden></div>' +
      '<div class="pop pop-menu" id="pop-menu" hidden></div>' +
      '<div class="pick-banner" id="pick-banner" hidden></div>' +
      '<div class="info-card" id="info-card" hidden></div>' +
      '<button type="button" class="sos" id="sos" aria-label="SOS: share my trip and location right now"><span>SOS</span></button>' +
      "</section>" +
      '<aside class="c-sheet" id="c-sheet" aria-label="Rida controls">' +
      '<div class="sheet-head"><button type="button" class="sheet-grab" id="sheet-grab" role="slider" aria-label="Drag to move this panel up or down" aria-valuemin="0" aria-valuemax="2" aria-valuenow="1"><span></span></button></div>' +
      '<div class="c-body" id="c-body"></div>' +
      '<nav class="tabbar" role="tablist" aria-label="Sections">' +
      '<button class="tab" role="tab" data-tab="route" aria-selected="true">' + Safety.ICONS.route + "<span>Route</span></button>" +
      '<button class="tab" role="tab" data-tab="stay" aria-selected="false">' + Safety.ICONS.shield + "<span>Stay safe</span></button>" +
      '<button class="tab" role="tab" data-tab="report" aria-selected="false">' + Safety.ICONS.flag + "<span>Report</span></button>" +
      '<button class="tab" role="tab" data-tab="mine" aria-selected="false">' + Safety.ICONS.list + "<span>Mine</span></button>" +
      "</nav></aside></div>";

    const body = U.$("#c-body", root);
    const host = U.$(".citizen", root);
    const mapHost = U.$(".c-map", root);
    const map = RM.createMap(U.$("#c-map-el", root), { theme: "light", zoomControl: false, basemapControl: false });
    const layers = {
      risk: null,
      reports: null,
      routes: L.layerGroup().addTo(map),
      pins: L.layerGroup().addTo(map),
      ride: L.layerGroup().addTo(map),
      me: L.layerGroup().addTo(map),
      here: L.layerGroup().addTo(map)
    };
    const pins = { from: null, to: null, report: null, drop: null };
    const sheet = Sheet.create(host, U.$("#c-sheet", root), { start: "half" });

    // The sheet floats over the map, so keep routes and pins clear of it.
    function fitOpts() {
      return { paddingTopLeft: [24, 84], paddingBottomRight: [24, sheet.height + 16] };
    }
    // Bring a point into the part of the map the sheet isn't covering.
    function showAbove(ll, zoom) {
      const size = map.getSize();
      const targetY = Math.max(120, (size.y - sheet.height) * 0.42);
      const z = zoom || Math.max(map.getZoom(), 16);
      const pt = map.project(ll, z).subtract(L.point(0, size.y / 2 - targetY));
      map.flyTo(map.unproject(pt, z), z, { duration: 0.5 });
    }

    function currentShiftId() {
      const h = state.depart === "now" ? new Date().getHours() : Number(state.depart);
      return App.shiftForHour(h).id;
    }
    function model() {
      return App.getRiskModel(currentShiftId());
    }

    // ---------- map layers ----------
    function drawRisk() {
      if (layers.risk) map.removeLayer(layers.risk);
      layers.risk = null;
      if (state.showRisk) {
        layers.risk = RM.hexLayer(map, Array.from(model().cells.values()), { minLevel: 1 }).addTo(map);
        layers.risk.eachLayer((l) => l.bringToBack && l.bringToBack());
      }
      paintLayersPop();
    }

    function drawReports() {
      if (layers.reports) map.removeLayer(layers.reports);
      layers.reports = null;
      if (!state.showReports) return;
      const mdl = model();
      const from = Date.now() - 14 * 86400000;
      const visible = mdl.incidents.filter((r) => r.ts >= from && r.q >= 0.5);
      layers.reports = RM.reportLayer(map, visible, {
        onSelect: (r) => showReportCard(r),
        padBottom: () => sheet.height + 20
      }).addTo(map);
    }

    function setPin(kind, latlng, label) {
      if (pins[kind]) layers.pins.removeLayer(pins[kind]);
      pins[kind] = latlng ? L.marker(latlng, { icon: RM.pinIcon(kind, label), keyboard: false, interactive: kind === "drop" ? false : true }).addTo(layers.pins) : null;
    }

    // ---------- the card above the sheet (a tapped spot or a tapped report) ----------
    const card = U.$("#info-card", root);
    function hideCard() {
      card.hidden = true;
      card.innerHTML = "";
      state.card = null;
      if (state.drop) {
        state.drop = null;
        setPin("drop", null);
      }
      if (layers.reports && layers.reports.select) layers.reports.select(null);
    }
    function levelChip(level, shiftLabel) {
      const lv = Math.max(0, Math.min(3, level || 0));
      return '<span class="level-chip lv-' + lv + '">' + (lv === 0 ? "Low risk" : M.LEVEL_NAMES[lv] + " risk") + "</span>" + (shiftLabel ? '<span class="ic-when"> ' + U.esc(shiftLabel) + "</span>" : "");
    }

    function showReportCard(r) {
      state.card = { type: "report", id: r.id };
      const t = C.TYPES[r.kind] ? C.TYPES[r.kind].label : r.kind;
      const srcs = (r.sources || [r.source]).map((s) => C.SOURCES[s] || s).join(" + ");
      let extra = "";
      if (r.linked && r.members) extra = r.members.length + " records about the same incident, counted once.";
      else if (r.source === "app") extra = r.corroborations >= 2 ? "Reported by " + r.corroborations + " other people nearby too." : "Reported once so far.";
      card.hidden = false;
      card.innerHTML =
        '<div class="ic-head"><strong>' + U.esc(t) + '</strong><button type="button" class="ic-x" aria-label="Close">' + ICON.x + "</button></div>" +
        '<p class="ic-sub">' + U.esc(srcs) + " &middot; " + U.esc(U.fmtAgo(r.ts)) + "</p>" +
        (extra ? '<p class="ic-sub">' + U.esc(extra) + "</p>" : "") +
        '<p class="ic-fine">' + (r.synthetic ? "Synthetic test record." : r.test ? "Test record from the FIR desk." : "Reported through the app.") + "</p>";
      card.querySelector(".ic-x").addEventListener("click", hideCard);
      if (state.drop) {
        state.drop = null;
        setPin("drop", null);
      }
      if (sheet.snap === "full") sheet.set("half");
      showAbove([r.lat, r.lng], Math.max(map.getZoom(), 16));
    }

    function showPinCard(ll) {
      state.card = { type: "pin" };
      const mdl = model();
      const lv = M.riskAt(mdl, ll[0], ll[1]);
      const inCity = Geo.inCity(ll[0], ll[1]);
      card.hidden = false;
      card.innerHTML =
        '<div class="ic-head"><strong id="ic-title">Dropped pin</strong><button type="button" class="ic-x" aria-label="Close">' + ICON.x + "</button></div>" +
        '<p class="ic-sub" id="ic-sub">' + U.esc(ll[0].toFixed(4) + ", " + ll[1].toFixed(4)) + "</p>" +
        '<p class="ic-risk">' + (inCity ? levelChip(lv.level, "for " + mdl.shift.label.split(" (")[0].toLowerCase()) : '<span class="ic-when">Outside the Bengaluru limits Rida has risk data for</span>') + "</p>" +
        '<div class="ic-actions"><button type="button" class="btn btn-lamp btn-small" data-act="dir">Directions</button>' +
        '<button type="button" class="btn btn-quiet btn-small" data-act="from">Start here</button>' +
        '<button type="button" class="btn btn-quiet btn-small" data-act="report">Report here</button></div>';
      card.querySelector(".ic-x").addEventListener("click", hideCard);
      card.querySelector('[data-act="dir"]').addEventListener("click", () => {
        const p = { name: (state.drop && state.drop.name) || "Dropped pin", lat: ll[0], lng: ll[1], inside: inCity };
        hideCard();
        setDestination(p);
      });
      card.querySelector('[data-act="from"]').addEventListener("click", () => {
        const p = { name: (state.drop && state.drop.name) || "Dropped pin", lat: ll[0], lng: ll[1], inside: inCity };
        hideCard();
        setPlace("from", p);
        state.tab = "route";
        renderTab();
      });
      card.querySelector('[data-act="report"]').addEventListener("click", () => {
        hideCard();
        state.reportPos = ll;
        setPin("report", ll, "!");
        state.tab = "report";
        renderTab();
        sheet.atLeast("half");
      });
      // Put a name on it, quietly.
      Geo.reverse(ll[0], ll[1]).then(
        (n) => {
          if (!n || !state.drop || state.drop.ll !== ll) return;
          state.drop.name = n;
          const t = U.$("#ic-title", card);
          const s = U.$("#ic-sub", card);
          if (t) t.textContent = n;
          if (s) s.textContent = ll[0].toFixed(4) + ", " + ll[1].toFixed(4);
        },
        () => {}
      );
    }

    // Tap a spot on the map: drop a pin and offer what to do with it.
    function dropPin(ll) {
      hideCard();
      state.drop = { ll, name: null };
      setPin("drop", ll, "");
      showPinCard(ll);
      if (sheet.snap === "full") sheet.set("half");
      showAbove(ll, Math.max(map.getZoom(), 15));
    }

    // ---------- picking points on the map ----------
    const banner = U.$("#pick-banner", root);
    function startPick(kind) {
      state.pick = kind;
      hideCard();
      banner.hidden = false;
      sheet.set("peek");
      banner.innerHTML =
        "<span>" + (kind === "from" ? "Tap the map to set your start" : kind === "to" ? "Tap the map to set your destination" : "Tap the map where it happened") + '</span><button type="button" class="pick-cancel" id="pick-cancel">Cancel</button>';
      U.$("#pick-cancel", banner).addEventListener("click", () => {
        endPick();
        sheet.set("half");
      });
      U.$$("[data-pick]", root).forEach((b) => b.setAttribute("aria-pressed", String(b.dataset.pick === kind)));
      map.getContainer().style.cursor = "crosshair";
    }
    function endPick() {
      state.pick = null;
      banner.hidden = true;
      U.$$("[data-pick]", root).forEach((b) => b.setAttribute("aria-pressed", "false"));
      map.getContainer().style.cursor = "";
    }
    // "preclick" also fires when the tap lands on a report dot or a route,
    // so picking a point never silently fails.
    map.on("preclick", (e) => {
      if (!state.pick) return;
      state.pickedAt = Date.now();
      const ll = [e.latlng.lat, e.latlng.lng];
      const was = state.pick;
      endPick();
      if (was === "from" || was === "to") {
        const p = { name: null, lat: ll[0], lng: ll[1], inside: Geo.inCity(ll[0], ll[1]) };
        setPlace(was, p);
        nameSpot(was, ll);
      } else if (was === "report") {
        state.reportPos = ll;
        setPin("report", ll, "!");
        sheet.set("half");
        updateReportWhere();
      }
    });
    // A plain tap on the map drops a pin.
    map.on("click", (e) => {
      if (state.pick || Date.now() - state.pickedAt < 500) return;
      if (nav.active || state.searching) return;
      closePops();
      if (state.card && state.card.type === "report") return hideCard();
      dropPin([e.latlng.lat, e.latlng.lng]);
    });
    const onKey = (e) => {
      if (e.key === "Escape") {
        if (state.pick) {
          endPick();
          sheet.set("half");
        } else if (state.card) hideCard();
      }
    };
    document.addEventListener("keydown", onKey);

    function updateReportWhere() {
      const t = U.$('.od-field[data-pick="report"] .od-text', body);
      if (!t) return renderTab();
      t.textContent = ptLabel(state.reportPos) || "Place it on the map";
      t.classList.toggle("placeholder", !state.reportPos);
    }

    // ---------- tabs ----------
    function renderTab() {
      U.$$(".tab", root).forEach((t) => t.setAttribute("aria-selected", String(t.dataset.tab === state.tab)));
      paintPill();
      if (state.tab === "route") renderRouteTab();
      else if (state.tab === "stay") renderStayTab();
      else if (state.tab === "report") renderReportTab();
      else renderMine();
      body.scrollTop = 0;
    }
    U.$$(".tab", root).forEach((t) =>
      t.addEventListener("click", () => {
        if (state.tab === t.dataset.tab) {
          sheet.atLeast("half");
          return;
        }
        state.tab = t.dataset.tab;
        endPick();
        renderTab();
        sheet.atLeast("half");
      })
    );

    function ptLabel(p) {
      return p ? p[0].toFixed(4) + ", " + p[1].toFixed(4) : null;
    }
    // What a place shows: its name, else the coordinates.
    function placeText(kind) {
      return state[kind + "Label"] || ptLabel(state[kind]) || "";
    }
    function paintPill() {
      const el = U.$("#pill-text", root);
      if (!el) return;
      const t = placeText("to");
      el.textContent = t || "Where to?";
      el.classList.toggle("has", !!t);
    }
    function showMsg(text, tone) {
      const el = U.$("#od-msg", body);
      if (!el) return;
      el.textContent = text || "";
      el.className = "od-msg" + (tone ? " " + tone : "");
      el.hidden = !text;
    }
    function outsideNote() {
      const out = [];
      if (state.from && !Geo.inCity(state.from[0], state.from[1])) out.push("start");
      if (state.to && !Geo.inCity(state.to[0], state.to[1])) out.push("destination");
      if (!out.length) return "";
      return "The " + out.join(" and ") + (out.length > 1 ? " are" : " is") + " outside the Bengaluru city limits that Rida has risk data for. Routes still work, but nothing there is safety-checked.";
    }

    // ---------- choosing places ----------
    function openSearch(kind) {
      if (state.searching) return;
      hideCard();
      closePops();
      state.searching = true;
      PS.open(host, {
        kind: kind || (state.from ? "to" : "to"),
        from: state.from ? { name: placeText("from"), lat: state.from[0], lng: state.from[1] } : null,
        to: state.to ? { name: placeText("to"), lat: state.to[0], lng: state.to[1] } : null,
        samples: SAMPLE_TRIPS,
        locate: (k, say) => locateForSearch(k, say),
        onPick: (k, p) => setPlace(k, p, true),
        onClear: (k) => clearPlace(k),
        onSwap: () => swapPlaces(true),
        onPickOnMap: (k) => {
          state.searching = false;
          state.tab = "route";
          renderTab();
          startPick(k);
        },
        onSample: (i) => {
          state.searching = false;
          applySample(i);
        },
        onClose: (reason) => {
          state.searching = false;
          if (reason === "done") planIfReady();
        }
      });
    }

    function planIfReady() {
      state.tab = "route";
      renderTab();
      sheet.atLeast("half");
      if (state.from && state.to) {
        map.fitBounds(L.latLngBounds([state.from, state.to]), Object.assign({ maxZoom: 16 }, fitOpts()));
        findRoutes();
      }
    }

    // Set the start or destination. Quiet = the search screen is still open.
    function setPlace(kind, p, quiet) {
      const ll = [p.lat, p.lng];
      state[kind] = ll;
      state[kind + "Label"] = p.name || null;
      setPin(kind, ll, kind === "from" ? "A" : "B");
      clearResults();
      stopWalk();
      prefetchStreets();
      paintPill();
      if (quiet) return;
      renderRouteTab();
      if (state.from && state.to) planIfReady();
      else map.flyTo(ll, Math.max(map.getZoom(), 15), { duration: 0.6 });
    }

    // "Directions" from a tapped place: the destination is that place; the
    // start is where you are if that can be found, else you choose.
    async function setDestination(p) {
      setPlace("to", p, true);
      state.tab = "route";
      renderTab();
      sheet.atLeast("half");
      if (state.from) return planIfReady();
      showMsg("Finding where you are to start from…");
      const here = await autoStart();
      if (here) {
        setPlace("from", here, true);
        return planIfReady();
      }
      showMsg("");
      openSearch("from");
    }

    // The start for a trip: where the phone is, if known and in Bengaluru.
    async function autoStart() {
      try {
        const fix = await Geo.locate();
        if (!fix.inBox) return null;
        paintHere(fix);
        return { name: "My location", sub: "", kind: "", lat: fix.lat, lng: fix.lng, source: "gps", inside: fix.inCity };
      } catch (e) {
        return null;
      }
    }

    // The "Your location" row in the search screen.
    async function locateForSearch(kind, say) {
      try {
        const fix = await Geo.locate((better) => paintHere(better));
        paintHere(fix);
        if (!fix.inBox) {
          const msg = "You seem to be outside Bengaluru, and Rida only covers Bengaluru. For testing, I've put you at Majestic.";
          say && say(msg);
          U.toast(msg, "warn");
          return Object.assign({}, TEST_SPOT);
        }
        return { name: "My location", sub: "", kind: "", lat: fix.lat, lng: fix.lng, source: "gps", inside: fix.inCity };
      } catch (e) {
        const msg =
          e.code === "denied"
            ? "Location is turned off for this site. Allow it in your browser settings. For testing, I've put you at Majestic."
            : e.code === "unsupported"
            ? "This browser can't share its location. For testing, I've put you at Majestic."
            : "Couldn't get a location fix in time. For testing, I've put you at Majestic.";
        say && say(msg);
        U.toast(msg, "warn");
        return Object.assign({}, TEST_SPOT);
      }
    }

    // Blue dot (with how sure the phone is) for where the person is.
    function paintHere(fix) {
      state.here = [fix.lat, fix.lng];
      layers.here.clearLayers();
      if (!fix.inBox) return;
      if (fix.accuracy && fix.accuracy < 400) L.circle([fix.lat, fix.lng], { radius: fix.accuracy, color: "#4285f4", weight: 1, fillColor: "#4285f4", fillOpacity: 0.12, interactive: false }).addTo(layers.here);
      L.marker([fix.lat, fix.lng], {
        icon: L.divIcon({ className: "here-dot", html: "<span></span>", iconSize: [22, 22], iconAnchor: [11, 11] }),
        keyboard: false,
        interactive: false,
        zIndexOffset: 900
      }).addTo(layers.here);
    }

    // The locate button on the map.
    async function locateMe() {
      const btn = U.$("#fab-locate", root);
      btn.classList.add("busy");
      try {
        const fix = await Geo.locate((better) => paintHere(better));
        if (!fix.inBox) {
          U.toast("You seem to be outside Bengaluru, and Rida only covers Bengaluru. The map shows the city centre.", "warn");
          map.flyTo(window.RIDA_CONFIG.center, 12, { duration: 0.6 });
          return;
        }
        paintHere(fix);
        showAbove([fix.lat, fix.lng], 16);
      } catch (e) {
        U.toast(
          e.code === "denied"
            ? "Location is turned off for this site. Allow it in your browser settings."
            : e.code === "unsupported"
            ? "This browser can't share its location."
            : "Couldn't get a location fix. Try again, or tap the map to choose a spot.",
          "warn"
        );
      } finally {
        btn.classList.remove("busy");
      }
    }

    // A spot chosen on the map has no name yet. Look one up, quietly.
    async function nameSpot(kind, ll) {
      try {
        const n = await Geo.reverse(ll[0], ll[1]);
        const cur = state[kind];
        if (!n || !cur || cur[0] !== ll[0] || cur[1] !== ll[1] || state[kind + "Label"]) return;
        state[kind + "Label"] = n;
        paintPill();
        if (state.tab === "route" && !state.loading) {
          const t = U.$('[data-open="' + kind + '"] .rt-txt', body);
          if (t) {
            t.textContent = n;
            t.classList.remove("placeholder");
          }
        }
      } catch (e) {
        /* the coordinates stay as the label */
      }
    }

    function applySample(i) {
      const t = SAMPLE_TRIPS[i];
      state.from = t.from;
      state.to = t.to;
      state.fromLabel = t.fromName;
      state.toLabel = t.toName;
      setPin("from", t.from, "A");
      setPin("to", t.to, "B");
      clearResults();
      prefetchStreets();
      paintPill();
      planIfReady();
    }

    function clearPlace(kind) {
      state[kind] = null;
      state[kind + "Label"] = null;
      setPin(kind, null);
      clearResults();
      paintPill();
      if (state.tab === "route" && !state.searching) renderRouteTab();
    }

    function swapPlaces(quiet) {
      const f = state.from, fl = state.fromLabel;
      state.from = state.to;
      state.fromLabel = state.toLabel;
      state.to = f;
      state.toLabel = fl;
      setPin("from", state.from, "A");
      setPin("to", state.to, "B");
      clearResults();
      prefetchStreets();
      paintPill();
      if (!quiet) {
        renderRouteTab();
        if (state.from && state.to) findRoutes();
      }
    }

    // ---------- route planner ----------
    // The two place boxes: full size while planning, one line once routes show.
    function isCompact() {
      return !!(state.from && state.to && (state.loading || (state.results && state.results.kind !== "error")));
    }
    function paintHead() {
      const host = U.$("#rt-head", body);
      if (!host) return;
      const f = placeText("from");
      const t = placeText("to");
      const compact = isCompact();
      state.headCompact = compact;
      host.innerHTML = compact
        ? '<div class="rt-places rt-compact"><button type="button" class="rt-sum" data-open="to" aria-label="Change start or destination">' +
          '<span class="dot dot-from"></span><span class="rt-txt">' + U.esc(f) + '</span><span class="rt-arrow" aria-hidden="true">&rarr;</span><span class="dot dot-to"></span><span class="rt-txt">' + U.esc(t) + "</span></button>" +
          '<button type="button" class="rt-swap" id="rt-swap" aria-label="Swap start and destination">' + ICON.swap + "</button></div>"
        : '<div class="rt-places">' +
          '<button type="button" class="rt-place" data-open="from"><span class="dot dot-from"></span><span class="rt-txt' + (f ? "" : " placeholder") + '">' + U.esc(f || "Choose start") + "</span></button>" +
          '<button type="button" class="rt-place" data-open="to"><span class="dot dot-to"></span><span class="rt-txt' + (t ? "" : " placeholder") + '">' + U.esc(t || "Where to?") + "</span></button>" +
          '<button type="button" class="rt-swap" id="rt-swap" aria-label="Swap start and destination"' + (state.from || state.to ? "" : " disabled") + ">" + ICON.swap + "</button>" +
          "</div>";
      U.$$("[data-open]", host).forEach((b) => b.addEventListener("click", () => openSearch(b.dataset.open)));
      U.$("#rt-swap", host).addEventListener("click", () => swapPlaces(false));
    }

    function renderRouteTab() {
      const hourNow = new Date().getHours();
      let opts = '<option value="now"' + (state.depart === "now" ? " selected" : "") + ">Now (" + U.hourLabel(hourNow) + ")</option>";
      for (let h = 0; h < 24; h++)
        opts += '<option value="' + h + '"' + (String(state.depart) === String(h) ? " selected" : "") + ">" + U.hourLabel(h) + "</option>";
      const pct = Math.round(state.safety * 100);
      const ready = !!(state.from && state.to);
      body.innerHTML =
        '<div id="rt-head"></div>' +
        '<div class="modes" role="radiogroup" aria-label="Travel by">' +
        Object.keys(RT.PROFILES)
          .map((k) => '<button type="button" class="mode" role="radio" data-mode="' + k + '" aria-checked="' + (state.profile === k) + '">' + (ICON[k] || "") + "<span>" + RT.PROFILES[k].label + "</span></button>")
          .join("") +
        "</div>" +
        '<p class="od-msg" id="od-msg" role="status" aria-live="polite" hidden></p>' +
        (ready ? "" : '<p class="rt-hint">Search above, or tap anywhere on the map to drop a pin and get directions.</p>') +
        '<div class="results" id="results" aria-live="polite"></div>' +
        (ready && !state.results && !state.loading ? '<button class="btn btn-lamp btn-block" id="find">Find routes</button>' : "") +
        '<details class="more" id="more"' + (state.moreOpen ? " open" : "") + "><summary>More options</summary>" +
        '<div class="more-body">' +
        '<p class="mode-note" id="mode-note">' + U.esc(MODE_NOTES[state.profile]) + "</p>" +
        '<div class="field"><span class="field-label">Kind of route</span><div class="chip-row" role="radiogroup" aria-label="Kind of route">' +
        Object.keys(RR.STYLES)
          .map((k) => '<button type="button" class="chip-btn" role="radio" data-style="' + k + '" aria-checked="' + (state.style === k) + '" aria-pressed="' + (state.style === k) + '">' + RR.STYLES[k].label + "</button>")
          .join("") +
        '</div><p class="hint" id="style-note">' + U.esc(RR.STYLES[state.style].blurb) + "</p></div>" +
        '<div class="field"><label for="depart">Leaving at</label><select id="depart" class="input">' + opts + "</select></div>" +
        '<div class="slider-wrap"><label for="safety" class="field-label">How much should safety count? <span id="safety-val">' + pct + "%</span></label>" +
        '<div class="slider-track"><input type="range" id="safety" min="0" max="100" value="' + pct + '" aria-describedby="safety-help"><span class="hard-tick" style="left:' + RR.HARD_FROM * 100 + '%" aria-hidden="true"></span></div>' +
        '<div class="row-between"><span>Fastest</span><span>Safest</span></div>' +
        '<p class="hint" id="safety-help">' + safetyHelp() + "</p></div>" +
        "</div></details>";

      paintHead();
      refreshNote();
      U.$$(".mode", body).forEach((b) =>
        b.addEventListener("click", () => {
          state.profile = b.dataset.mode;
          U.$$(".mode", body).forEach((x) => x.setAttribute("aria-checked", String(x === b)));
          U.$("#mode-note", body).textContent = MODE_NOTES[state.profile];
          if (state.results) replan();
        })
      );
      U.$$("[data-style]", body).forEach((b) =>
        b.addEventListener("click", () => {
          state.style = b.dataset.style;
          U.$$("[data-style]", body).forEach((x) => {
            x.setAttribute("aria-checked", String(x === b));
            x.setAttribute("aria-pressed", String(x === b));
          });
          U.$("#style-note", body).textContent = RR.STYLES[state.style].blurb;
          U.$("#safety-help", body).innerHTML = safetyHelp();
          if (state.results) replan();
        })
      );
      U.$("#more", body).addEventListener("toggle", (e) => (state.moreOpen = e.target.open));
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
      const find = U.$("#find", body);
      if (find) find.addEventListener("click", findRoutes);
      renderResults();
    }

    function refreshNote() {
      showMsg(outsideNote(), "warn");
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
      // Make sure the sheet is tall enough to show the result.
      if (fit && state.results && state.results.routes) sheet.atLeast("half");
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
        L.polyline(r.coords, { color: ROUTE_COLORS[r.id], weight: 6, opacity: 0.8, dashArray: r.id === "F" ? "6 8" : null, bubblingMouseEvents: false })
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
      if (r.elevatedM >= 20) return '<span class="level-chip lv-1">No high-risk areas</span>';
      return '<span class="level-chip lv-0">Clear of risk areas</span>';
    }

    // One plain sentence about a route, for the main card.
    function oneLine(r, res) {
      const f = res.fastest;
      const bits = [];
      if (r.id === "F") bits.push(r.redM >= 20 ? "Goes through high-risk areas" : "Shortest time");
      else if (r.redM < 20) bits.push("Avoids high-risk areas");
      else if (res.unavoidable) bits.push("No way round the high-risk area");
      else bits.push("Passes through some high-risk areas");
      if (r.id !== "F" && f && !r.sameAsFastest) {
        const extra = Math.round((r.durationS - f.durationS) / 60);
        bits.push(extra > 0 ? extra + " min longer than the fastest" : "as quick as the fastest");
      } else if (r.sameAsFastest) bits.push("also the fastest");
      return bits.join(" · ");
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

    function routeTitle(r, idx) {
      if (r.id === "F") return "Fastest route";
      return "Route " + r.id + (idx === 0 ? " · recommended" : "");
    }

    function renderResults() {
      const el = U.$("#results", body);
      if (!el) return;
      if (isCompact() !== !!state.headCompact) paintHead();
      const findBtn = U.$("#find", body);
      if (findBtn && (state.loading || state.results)) findBtn.remove();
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
      const all = res.routes.slice();
      if (res.fastest && !res.routes.some((r) => r.sameAsFastest)) all.push(res.fastest);
      const sel = selectedRoute();
      const selIdx = res.routes.indexOf(sel);
      let html = "";
      // The chosen route, with the Start button right under it.
      html +=
        '<section class="rec" aria-label="Chosen route">' +
        '<div class="rec-top"><span class="dot" style="background:' + ROUTE_COLORS[sel.id] + '"></span><span class="rec-name">' + U.esc(routeTitle(sel, selIdx)) + "</span></div>" +
        '<div class="rec-main"><strong class="rec-time">' + mins(sel.durationS) + ' min</strong><span class="rec-dist">' + (sel.distanceM / 1000).toFixed(1) + " km</span>" + exposureChip(sel) + "</div>" +
        '<p class="rec-line">' + U.esc(oneLine(sel, res)) + (sel.via && sel.via.length ? " · via " + U.esc(sel.via.join(" and ")) : "") + "</p>" +
        '<div class="rec-actions"><button class="btn btn-lamp btn-start" id="nav-start">' +
        '<svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true"><path d="M12 3l7 17-7-4-7 4z" fill="currentColor"/></svg>Start</button>' +
        '<button class="btn btn-quiet" id="nav-preview" title="Watch the trip play out, without moving">Preview</button></div>' +
        "</section>";

      // The other routes, one line each.
      const others = all.filter((r) => r !== sel);
      if (others.length) {
        html += '<ul class="alts" aria-label="Other routes">';
        others.forEach((r) => {
          const idx = res.routes.indexOf(r);
          html +=
            '<li><button type="button" class="alt" data-id="' + r.id + '"><span class="dot" style="background:' + ROUTE_COLORS[r.id] + '"></span>' +
            '<span class="alt-name">' + U.esc(routeTitle(r, idx)) + "</span><span class=\"alt-time\">" + mins(r.durationS) + " min</span>" + exposureChip(r) + "</button></li>";
        });
        html += "</ul>";
      }
      if (res.routes.length === 1 && res.kind === "graph") html += '<p class="hint">Only one route meets the safety setting here. Other ways are much longer or cross risk cells.</p>';
      html += '<div class="rt-notes">';
      if (res.kind === "fallback") {
        html += res.approx
          ? '<div class="notice notice-warn">Neither the street data nor the routing service could be reached, so these are approximate lines. Times are estimates.</div>'
          : '<div class="notice notice-warn"><strong>Street data couldn\'t be loaded</strong>' + (state.graphErr ? " (" + U.esc(shortErr(state.graphErr)) + ")" : "") +
            ", so these routes come from the public routing server. <button class=\"link\" id=\"retry\">Try street data again</button></div>";
      }
      if (res.hard && res.unavoidable) {
        const g = res.kind === "graph" && state.graph ? state.graph.meta : null;
        const km = g && g.buf ? (g.buf / 1000).toFixed(1) : null;
        html +=
          '<div class="notice notice-risk"><strong>No way round' + (km ? " within " + km + " km" : "") + ".</strong> Every street between these points crosses a high-risk cell, so the route keeps that stretch as short as possible." +
          (g && !g.wide ? '<div class="row" style="margin-top:8px"><button class="btn btn-small btn-lamp" id="widen">Look over a wider area</button></div>' : "") +
          "</div>";
      }
      (res.notes || []).forEach((n) => (html += '<div class="notice">' + U.esc(n) + "</div>"));

      html += "</div>";
      html +=
        '<details class="more why-more"><summary>Why this route</summary><div class="more-body">' + bullets(sel, res) +
        (res.kind === "graph" ? '<p class="hint source-note">Streets &copy; OpenStreetMap contributors' + (res.source === "cache" ? " (saved copy in this browser)" : "") + ". Planned in " + res.ms + " ms.</p>" : "") +
        "</div></details>" +
        '<details class="more"><summary>Try a cab ride check</summary><div class="more-body"><p class="hint">Plays a night cab that drifts off your route, to show the check-in and the alert.</p>' +
        '<button class="btn btn-small btn-quiet" id="ride-start">' + (state.ride ? "Restart cab ride check" : "Start cab ride check") + "</button></div></details>";
      el.innerHTML = html;
      U.$$(".alt", el).forEach((b) =>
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
      U.$("#nav-start", el).addEventListener("click", () => startNav(false));
      U.$("#nav-preview", el).addEventListener("click", () => startNav(true));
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
      const mk = state.area.marker;
      const el = mk && mk.getElement && mk.getElement();
      if (!el) return;
      el.classList.toggle("warn", ev.zone === "approach" || (ev.zone === "inside" && ev.level < 3));
      el.classList.toggle("alert", ev.zone === "inside" && ev.level >= 3);
    }
    function currentPos() {
      if (state.area.marker) {
        const ll = state.area.marker.getLatLng();
        return [ll.lat, ll.lng];
      }
      if (state.here) return state.here;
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

    // ---------- Start: follow-me navigation ----------
    const nav = Nav.create({
      map,
      host: mapHost,
      watcher,
      padding: () => ({ top: 96, bottom: 150 }),
      onStart() {
        host.classList.add("nav-on");
        hideCard();
        closePops();
        stopRide();
        stopArea();
        sheet.hide(true);
        layers.routes.clearLayers();
        layers.here.clearLayers();
        hud.hide();
      },
      onStop() {
        host.classList.remove("nav-on");
        sheet.hide(false);
        hud.hide();
        if (state.results && state.results.routes) drawRoutes(true);
      },
      onProgress(pos, f) {
        state.here = pos;
        if (state.trip) Safety.Trips.update(state.trip, { pos, progress: f });
      },
      hasTrip: () => !!activeTrip(),
      onArrived() {
        if (state.trip) {
          Safety.Trips.end(state.trip, "safe");
          Safety.sounds.ok();
        }
      },
      onReroute(pos) {
        state.from = pos;
        state.fromLabel = "My location";
        setPin("from", pos, "A");
        clearResults();
        renderTab();
        findRoutes();
      }
    });

    function startNav(preview) {
      const sel = selectedRoute();
      if (!sel) return;
      Geo.remember && state.to && state.toLabel && Geo.remember({ name: state.toLabel, sub: "", kind: "", lat: state.to[0], lng: state.to[1] });
      nav.start(sel.coords, { forceSim: !!preview, durationS: sel.durationS, destName: state.toLabel || "your destination" });
    }
    // The old name, still used by the ride check and area alerts.
    function stopWalk() {
      if (nav.active) nav.stop();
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
        '<p class="fine">Prototype: switch it on, then drag the purple dot along a street on the map. Or plan a route and press Start. Rida only reads your location when you ask it to (the locate button, or "Your location" in search) or press Start.</p></section>' +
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
        '<p class="fine">'+ (window.RidaApi && window.RidaApi.online ? "The link opens on any phone while the trip is on." : "Demo mode: the link works only in this browser. Open it in another tab to see it update.") + ' Contacts are names only here; no phone numbers are collected.</p></section>' +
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
        '<button class="btn btn-quiet" id="sos-try">Send a test SOS</button></section>' +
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

    // ---------- SOS: one tap ----------
    function openSos() {
      Safety.openSOS({
        role,
        name,
        getPos: currentPos,
        getTrip: activeTrip,
        makeTrip: startShare
      });
    }
    U.$("#sos", root).addEventListener("click", openSos);

    // ---------- layers and account pop-ups ----------
    const popLayers = U.$("#pop-layers", root);
    const popMenu = U.$("#pop-menu", root);
    function closePops() {
      popLayers.hidden = true;
      popMenu.hidden = true;
      U.$("#fab-layers", root).setAttribute("aria-expanded", "false");
      U.$("#open-menu", root).setAttribute("aria-expanded", "false");
    }
    function paintLayersPop() {
      if (!popLayers) return;
      const mdl = model();
      popLayers.innerHTML =
        "<h2>Map layers</h2>" +
        '<label class="lp-row"><span class="lp-main"><strong>Risk areas</strong><small>' + U.esc(mdl.shift.label) + "</small></span>" +
        '<span class="switch"><input type="checkbox" id="lp-risk"' + (state.showRisk ? " checked" : "") + '><span class="track"></span><span class="thumb"></span></span></label>' +
        '<div class="lp-legend"><span><i style="background:rgba(232,163,61,.55)"></i>Elevated</span><span><i style="background:rgba(219,106,51,.7)"></i>High</span><span><i style="background:rgba(184,50,44,.85)"></i>Very high</span></div>' +
        '<label class="lp-row"><span class="lp-main"><strong>Recent reports</strong><small>Last 14 days</small></span>' +
        '<span class="switch"><input type="checkbox" id="lp-reports"' + (state.showReports ? " checked" : "") + '><span class="track"></span><span class="thumb"></span></span></label>' +
        '<div class="lp-row lp-style"><span class="lp-main"><strong>Map style</strong></span><span class="seg-mini">' +
        '<button type="button" data-bm="osm" aria-pressed="' + (map._ridaBasemap === "osm") + '">Streets</button><button type="button" data-bm="esri" aria-pressed="' + (map._ridaBasemap === "esri") + '">Clean</button></span></div>' +
        '<p class="fine">' + U.esc(Safety.FINE) + " Incidents shown are synthetic test data.</p>";
      U.$("#lp-risk", popLayers).addEventListener("change", (e) => {
        state.showRisk = e.target.checked;
        drawRisk();
      });
      U.$("#lp-reports", popLayers).addEventListener("change", (e) => {
        state.showReports = e.target.checked;
        drawReports();
      });
      U.$$("[data-bm]", popLayers).forEach((b) =>
        b.addEventListener("click", () => {
          map._ridaSetBasemap(b.dataset.bm);
          U.$$("[data-bm]", popLayers).forEach((x) => x.setAttribute("aria-pressed", String(x === b)));
        })
      );
    }
    function paintMenu() {
      popMenu.innerHTML =
        '<div class="pm-head"><span class="avatar">' + U.esc(initial) + '</span><span><strong>' + U.esc(name || (isWoman ? "Test woman" : "Test man")) + "</strong><small>Signed in as a " + (isWoman ? "woman" : "man") + " (test)</small></span></div>" +
        '<p class="fine"><strong>Test build.</strong> Incidents on the map are synthetic, not real. ' + U.esc(S.statusText) + "</p>" +
        '<button type="button" class="btn btn-quiet btn-block" id="switch-role">Switch role</button>';
      U.$("#switch-role", popMenu).addEventListener("click", () => {
        S.clearSession();
        window.RidaApp.go("#/");
      });
    }
    U.$("#fab-layers", root).addEventListener("click", (e) => {
      const open = popLayers.hidden;
      closePops();
      if (open) {
        paintLayersPop();
        popLayers.hidden = false;
        e.currentTarget.setAttribute("aria-expanded", "true");
      }
    });
    U.$("#open-menu", root).addEventListener("click", (e) => {
      const open = popMenu.hidden;
      closePops();
      if (open) {
        paintMenu();
        popMenu.hidden = false;
        e.currentTarget.setAttribute("aria-expanded", "true");
      }
    });
    U.$("#fab-locate", root).addEventListener("click", locateMe);
    U.$("#fab-zin", root).addEventListener("click", () => map.zoomIn());
    U.$("#fab-zout", root).addEventListener("click", () => map.zoomOut());
    U.$("#open-search", root).addEventListener("click", () => openSearch("to"));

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
        if (state.results && state.results.kind !== "error" && !state.loading && !nav.active) replan({ fit: false });
      },
      destroy() {
        nav.destroy();
        stopRide();
        stopArea();
        hud.destroy();
        sheet.destroy();
        document.removeEventListener("keydown", onKey);
        RM.removeMap(map);
      }
    };
  }

  window.RidaCitizen = { mount };
})();
