/*
 * Rida: police console (test build).
 *
 * Made for officers who do not work with computers all day. One page: a map
 * and a short list. It has two ways of looking:
 *   "Reported so far"      only what people and police have reported.
 *   "What may happen next" adds the forecast and the moving patterns.
 * Nothing predictive appears until the second one is chosen.
 * Reports are simply taken in. Nobody has to confirm them; the console
 * watches for more reports arriving at the same place.
 */
(function () {
  "use strict";
  const U = window.RidaUtil;
  const S = window.RidaStore;
  const C = window.RidaCatalog;
  const M = window.RidaModel;
  const RM = window.RidaMap;
  const I = window.RidaInsights;
  const SR = window.RidaSeries;
  const D = window.RidaDeploy;

  const DAY = 86400000;
  const HOUR = 3600000;
  const MOVE_COLOR = "#6a3fb5";
  const PLAN_COLOR = "#0f6b3a";
  const DEPLOY_KEY = "rida.v1.deploy";
  // Plain-language names for the cluster statuses.
  const PLAIN_STATUS = { Escalating: "Getting worse", Persistent: "Keeps happening", Emerging: "New and growing" };
  const GROUP_LABELS = { harassment: "Harassment", street: "Street crime", violent: "Violent" };

  // Results that take a moment to work out are kept per model run.
  const seriesCache = new WeakMap();
  function seriesOf(mdl) {
    let s = seriesCache.get(mdl);
    if (!s) {
      s = SR.detect(mdl);
      seriesCache.set(mdl, s);
    }
    return s;
  }

  function loadDeploy() {
    try {
      const v = JSON.parse(localStorage.getItem(DEPLOY_KEY) || "null");
      if (v && typeof v === "object") return Object.assign({}, D.DEFAULTS, v);
    } catch (e) {
      /* ignore */
    }
    return Object.assign({}, D.DEFAULTS);
  }
  function saveDeploy(v) {
    try {
      localStorage.setItem(DEPLOY_KEY, JSON.stringify(v));
    } catch (e) {
      /* ignore */
    }
  }

  function mount(root, ctx) {
    const App = window.RidaApp;
    const RT = window.RidaRouting;
    const state = {
      predict: false,
      showAllSpots: false,
      shift: App.shiftForHour(new Date().getHours()).id,
      tab: "overview",
      selected: null,
      statusFilter: "all",
      shade: "shift",
      horizon: 48,
      deploy: loadDeploy(),
      plan: null,
      planFor: null,
      layers: { risk: true, clusters: true, boxes: false, series: false, incidents: false, alerts: true, live: true, moving: false, plan: true },
      sources: { fir: true, call112: true, import: true, app: true },
      groups: { harassment: true, street: true, violent: true },
      known: null,
      fresh: new Set(),
      flash: null,
      focus: null
    };
    let mdl = App.getModel(state.shift);
    const name = ctx.session && ctx.session.name ? ctx.session.name : "";

    root.innerHTML =
      '<div class="police simple">' +
      '<header class="p-top">' +
      '<span class="wordmark">Rida</span>' +
      '<span class="console-name" id="console-name">Police console, ' + U.esc(C.CITY.name) + (name ? " (" + U.esc(name) + ")" : "") + "</span>" +
      '<span class="chip synthetic-flag" id="data-chip">Synthetic test data</span>' +
      '<span class="spacer"></span>' +
      '<div class="mode-switch" role="group" aria-label="What to show">' +
      '<button data-mode="now" aria-pressed="true">Reported so far</button>' +
      '<button data-mode="next" aria-pressed="false">What may happen next</button></div>' +
      '<span class="spacer"></span>' +
      '<span class="live" id="live" aria-live="polite"></span>' +
      '<label class="shift-pick"><span>Shift</span><select id="shift" class="input">' +
      C.SHIFTS.map((s) => '<option value="' + s.id + '"' + (s.id === state.shift ? " selected" : "") + ">" + U.esc(s.label) + "</option>").join("") +
      "</select></label>" +
      '<button class="btn btn-lamp btn-small" id="brief">Weekly summary</button>' +
      '<button class="btn btn-lamp btn-small" id="import">Bring in data</button>' +
      '<button class="btn btn-quiet btn-small" id="firdesk">FIR test desk</button>' +
      '<button class="btn btn-quiet btn-small" id="switch">Switch role</button>' +
      "</header>" +
      '<div class="p-main">' +
      '<section class="p-map" aria-label="Map">' +
      '<div class="map" id="p-map-el"></div>' +
      '<div class="mode-badge" id="mode-badge"></div>' +
      '<div class="tn-simple-layers" role="group" aria-label="Map">' +
      '<button data-sl="risk" aria-pressed="true">Where reports are</button>' +
      '<button data-sl="clusters" aria-pressed="true">Problem spots</button>' +
      '<button data-sl="live" aria-pressed="true">Last 24 hours</button></div>' +
      "</section>" +
      '<aside class="p-side" aria-label="Details">' +
      '<nav class="simple-nav" role="tablist" aria-label="Sections">' +
      '<button class="tab" role="tab" data-stab="overview" aria-selected="true">Overview</button>' +
      '<button class="tab" role="tab" data-stab="reports" aria-selected="false">Reports <span class="count" id="sn-reports"></span></button>' +
      '<button class="tab" role="tab" data-stab="plan" aria-selected="false">Patrol plan</button>' +
      '<button class="tab" role="tab" data-stab="alerts" aria-selected="false">Ride alerts <span class="count" id="sn-alerts"></span></button>' +
      "</nav>" +
      '<div class="p-body" id="p-body"></div>' +
      "</aside></div></div>";

    const body = U.$("#p-body", root);
    const map = RM.createMap(U.$("#p-map-el", root), { theme: "light" });
    const R = map._ridaRenderer;
    const groups = {};
    ["risk", "boxes", "clusters", "incidents", "series", "moving", "plan", "live", "focus", "markers"].forEach((k) => (groups[k] = L.layerGroup().addTo(map)));

    function selected() {
      return state.selected ? mdl.clusters.find((c) => c.id === state.selected) || null : null;
    }
    function statusVisible(cl) {
      return state.statusFilter === "all" || cl.status === state.statusFilter;
    }
    function clusterIndex() {
      const m = new Map();
      mdl.clusters.forEach((c) => c.cells.forEach((x) => m.set(x, c)));
      return m;
    }

    // ---------- map ----------
    // Everything shares one canvas, so layers are redrawn together in a fixed
    // order: risk, patrol boxes, cluster cells, incidents, series, focus.
    function drawAll() {
      Object.keys(groups).forEach((k) => groups[k].clearLayers());
      const sel = selected();
      if (state.layers.risk) addRisk();
      if (state.layers.boxes) addBoxes(sel);
      if (state.layers.clusters) addClusters(sel);
      if (state.layers.incidents) addIncidents();
      if (state.layers.series) addSeries(sel);
      if (state.predict && state.layers.moving) addMoving();
      if (state.layers.plan && state.tab === "plan") addPlan();
      if (state.layers.live) addLive();
      if (sel) addFocus(sel);
      if (state.flash) {
        groups.focus.addLayer(L.circle(state.flash, { renderer: R, radius: 70, color: "#e8a33d", weight: 3, fillOpacity: 0.12, interactive: false }));
      }
      addMarkers(sel);
    }

    // The two heaviest layers are built once per model run and reused
    // whenever the map is redrawn (tab switches, selections).
    const layerCache = { risk: null, incidents: null };

    function addRisk() {
      const shadeKey = state.predict ? state.shade : "reports";
      const rc = layerCache.risk;
      if (rc && rc.mdl === mdl && rc.shade === shadeKey) {
        groups.risk.addLayer(rc.layer);
        return;
      }
      if (!state.predict) {
        // Reported so far: shade each ~200 m area by how many incidents were
        // reported there in the last 4 weeks. No model, no forecast.
        const from = mdl.now - 28 * DAY;
        const counts = new Map();
        mdl.incidents.forEach((e) => {
          if (e.q > 0 && e.ts >= from) counts.set(e.cell, (counts.get(e.cell) || 0) + 1);
        });
        const arr = Array.from(counts.entries()).map(([cell, n]) => ({ cell, n }));
        const layer = RM.hexLayer(map, arr, {
          minLevel: 1,
          fillScale: 0.75,
          levelOf: (v) => (v.n >= 5 ? 3 : v.n >= 3 ? 2 : 1),
          tooltip: (v) => "<strong>" + v.n + " report" + (v.n > 1 ? "s" : "") + "</strong> in the last 4 weeks in this ~200 m area"
        });
        layerCache.risk = { mdl, shade: shadeKey, layer };
        groups.risk.addLayer(layer);
        return;
      }
      const k = state.shade === "shift" ? -1 : M.HORIZONS.indexOf(Number(state.shade));
      const capNote = (v) => (v.capped ? "<br><em>Held at Elevated: only one lone report here so far. More reports at this place raise it.</em>" : "");
      const layer = RM.hexLayer(map, Array.from(mdl.cells.values()), {
          minLevel: 1,
          fillScale: 0.7,
          levelOf: k < 0 ? (v) => v.level : (v) => v.fcLevel[k],
          tooltip:
            k < 0
              ? (v) =>
                  "<strong>" + M.LEVEL_NAMES[v.level] + " risk</strong>, " + U.esc(mdl.shift.label) +
                  "<br>Chance of at least one incident in this ~200 m cell this shift:<br>street crime " + U.pct(v.P.street || 0, 1) +
                  ", harassment " + U.pct(v.P.harassment || 0, 1) + ", violent " + U.pct(v.P.violent || 0, 2) + capNote(v) +
                  "<br><em>Levels rank cells across the city: High is the top 7% this shift.</em>"
              : (v) => {
                  const e = v.fc[k];
                  return (
                    "<strong>" + M.LEVEL_NAMES[v.fcLevel[k]] + "</strong>, next " + M.HORIZONS[k] + " hours" +
                    "<br>Chance of at least one incident in this ~200 m cell:<br>street crime " + U.pct(1 - Math.exp(-e.street), 1) +
                    ", harassment " + U.pct(1 - Math.exp(-e.harassment), 1) + ", violent " + U.pct(1 - Math.exp(-e.violent), 2) + capNote(v)
                  );
                }
      });
      layerCache.risk = { mdl, shade: shadeKey, layer };
      groups.risk.addLayer(layer);
    }

    // Incidents of the last 24 hours, larger and ringed; ones that arrived
    // while the console was open pulse.
    function addLive() {
      const from = mdl.now - 24 * HOUR;
      mdl.incidents
        .filter((e) => e.ts >= from && e.q > 0)
        .forEach((e) => {
          const col = RM.GROUP_COLORS.light[e.group];
          const isNew = e.members.some((r) => state.fresh.has(r.id));
          const recent = mdl.now - e.ts < 3 * HOUR;
          const m = L.circleMarker([e.lat, e.lng], {
            renderer: R,
            radius: recent ? 8 : 6.5,
            color: "#ffffff",
            weight: 2.4,
            fillColor: col,
            fillOpacity: 0.95
          });
          m.bindPopup(incidentPopup(e));
          groups.live.addLayer(m);
          if (isNew || recent)
            groups.markers.addLayer(
              L.marker([e.lat, e.lng], {
                icon: L.divIcon({ className: "rida-pulse" + (isNew ? " is-new" : ""), html: '<span style="border-color:' + col + '"></span>', iconSize: [40, 40], iconAnchor: [20, 20] }),
                keyboard: false,
                interactive: false
              })
            );
        });
    }

    // Moving series: incidents (older ones paler), the fitted track up to
    // now, the projection for the next 72 hours with its likely areas.
    function addMoving() {
      const sr = seriesOf(mdl);
      sr.moving.forEach((s) => {
        if (s.areas) {
          const top = s.areas[0] ? s.areas[0].share : 1;
          s.areas.slice(0, 8).forEach((a) => {
            if (a.share < 0.02) return;
            const poly = L.polygon(M.cellBoundary(a.cell), {
              renderer: R,
              color: MOVE_COLOR,
              weight: 1,
              opacity: 0.7,
              fillColor: MOVE_COLOR,
              fillOpacity: 0.08 + 0.32 * (a.share / top)
            });
            poly.bindTooltip("<strong>" + s.id + " next 72 h</strong>: " + U.pct(a.share) + " of the projection<br>" + U.esc(a.where), { sticky: true, className: "rida-tip" });
            groups.moving.addLayer(poly);
          });
        }
        const span = Math.max(1, s.latest - s.since);
        s.members.forEach((r) => {
          const age = (r.ts - s.since) / span;
          groups.moving.addLayer(
            L.circleMarker([r.lat, r.lng], { renderer: R, radius: 4, color: MOVE_COLOR, weight: 1.4, fillColor: MOVE_COLOR, fillOpacity: 0.15 + 0.8 * age, interactive: false })
          );
        });
        groups.moving.addLayer(L.polyline([s.first, s.current], { renderer: R, color: MOVE_COLOR, weight: 4, opacity: 0.9, interactive: false }));
        const end = s.steps[s.steps.length - 1];
        groups.moving.addLayer(L.polyline([s.current, end.center], { renderer: R, color: MOVE_COLOR, weight: 3, opacity: 0.9, dashArray: "8 7", interactive: false }));
        s.steps
          .filter((st) => st.h === 24 || st.h === 48 || st.h === 72)
          .forEach((st) =>
            groups.moving.addLayer(L.circle(st.center, { renderer: R, radius: st.r, color: MOVE_COLOR, weight: 1.2, dashArray: "4 4", fill: false, interactive: false }))
          );
        groups.markers.addLayer(
          L.marker(s.current, {
            icon: L.divIcon({ className: "rida-series-tag", html: "<span>" + s.id + "</span>", iconSize: [30, 20], iconAnchor: [15, 10] }),
            title: s.id + ": " + SR.label(s),
            zIndexOffset: 700
          }).on("click", () => {
            goTab("overview");
          })
        );
      });
    }

    function currentPlan() {
      const key = mdl.now + "|" + mdl.shift.id + "|" + state.predict + "|" + JSON.stringify(state.deploy);
      if (state.plan && state.planFor === key && state.planModel === mdl) return state.plan;
      state.plan = D.plan(mdl, state.deploy, { series: state.predict ? seriesOf(mdl) : null });
      state.planFor = key;
      state.planModel = mdl;
      return state.plan;
    }

    function addPlan() {
      const pl = currentPlan();
      pl.units.forEach((u) => {
        groups.plan.addLayer(
          L.circle(u.center, { renderer: R, radius: u.radiusM, color: PLAN_COLOR, weight: 1.2, opacity: 0.8, fillColor: PLAN_COLOR, fillOpacity: u.type === "car" ? 0.04 : 0.08, interactive: false })
        );
        u.stops.forEach((st) => {
          groups.plan.addLayer(L.polyline([u.center, st.center], { renderer: R, color: PLAN_COLOR, weight: 1, opacity: 0.6, interactive: false }));
          groups.plan.addLayer(L.circleMarker(st.center, { renderer: R, radius: 3, color: PLAN_COLOR, weight: 1.5, fillColor: "#fff", fillOpacity: 1, interactive: false }));
        });
        groups.markers.addLayer(
          L.marker(u.center, {
            icon: L.divIcon({ className: "rida-unit rida-unit-" + u.type + (u.withWoman ? " has-woman" : ""), html: "<span>" + u.id + "</span>", iconSize: [34, 20], iconAnchor: [17, 10] }),
            title: u.id + ": " + u.label + (u.withWoman ? " with a woman officer" : "") + ", " + U.hourLabel(u.window[0]) + "–" + U.hourLabel(u.window[1]),
            zIndexOffset: 800
          })
        );
      });
    }

    function addBoxes(sel) {
      mdl.clusters.forEach((cl) => {
        if (!statusVisible(cl)) return;
        const isSel = !!sel && sel.id === cl.id;
        cl.briefCells.forEach((bc) =>
          groups.boxes.addLayer(
            RM.cellOutline(map, bc, { color: "#14213d", weight: isSel ? 2.6 : 1.3, opacity: sel && !isSel ? 0.35 : 0.85, dashArray: "7 6", interactive: false })
          )
        );
      });
    }

    function addClusters(sel) {
      const order = state.predict ? forecastOrder(M.HORIZONS.indexOf(state.horizon)) : null;
      mdl.clusters.forEach((cl) => {
        if (!statusVisible(cl)) return;
        const isSel = !!sel && sel.id === cl.id;
        if (order && !isSel && !state.showAllSpots && order.indexOf(cl) >= 5) return;
        cl.cells.forEach((c) => {
          const poly = L.polygon(M.cellBoundary(c), {
            renderer: R,
            color: "#14213d",
            weight: isSel ? 1.4 : 0.8,
            opacity: sel && !isSel ? 0.35 : 0.85,
            fillColor: "#14213d",
            fillOpacity: isSel ? 0.4 : sel ? 0.1 : 0.28
          });
          poly.bindTooltip("<strong>" + cl.id + "</strong>, " + cl.status.toLowerCase() + "<br>" + U.esc(I.mainCrime(cl)) + ", " + cl.recentCount + " incidents in 28 days", {
            sticky: true,
            className: "rida-tip"
          });
          poly.on("click", () => selectCluster(cl.id, true));
          groups.clusters.addLayer(poly);
        });
      });
    }

    // One dot per incident. A linked incident lists every record behind it.
    function incidentPopup(ev) {
      const t = C.TYPES[ev.kind];
      let html = "<strong>" + U.esc(t.label) + "</strong><br>" + U.fmtDateTime(ev.ts) + " (" + U.fmtAgo(ev.ts) + ")";
      if (ev.linked) html += '<br><span class="linked-tag">' + ev.members.length + " records, counted once</span>";
      html += '<ul class="pop-list">';
      ev.members.forEach((r) => {
        let line = C.SOURCES[r.source];
        if (r.source === "app") line += " from a " + (r.reporterRole === "man" ? "man" : "woman") + (r.status === "withdrawn" ? " (withdrawn by the reporter)" : "");
        if (r.source === "fir" && r.arrest) line += ", arrest made";
        if (r.test) line += " (test)";
        html += "<li>" + U.esc(line) + "</li>";
      });
      html += "</ul>";
      if (ev.mo) html += "Method: " + U.esc(C.MO[ev.mo].toLowerCase()) + ".<br>";
      html += ev.imported ? '<br><span class="real-tag">From your file</span>' : ev.synthetic ? "<em>Synthetic test data</em>" : '<br><span class="real-tag">' + (ev.test ? "FIR desk test" : "From a tester") + "</span>";
      return html;
    }

    function addIncidents() {
      const key = JSON.stringify([state.sources, state.groups]);
      const ic = layerCache.incidents;
      if (ic && ic.mdl === mdl && ic.key === key) {
        groups.incidents.addLayer(ic.layer);
        return;
      }
      const from = mdl.now - 28 * DAY;
      const list = mdl.incidents.filter((r) => r.ts >= from && r.q > 0 && r.sources.some((s) => state.sources[s]) && state.groups[r.group]);
      const layer = RM.incidentLayer(map, list, { popup: incidentPopup, radius: 3.6 });
      layerCache.incidents = { mdl, key, layer };
      groups.incidents.addLayer(layer);
    }

    // Arrow from one point to another; the head is sized in screen pixels.
    function arrow(from, to) {
      const mpp = (156543.03 * Math.cos((from[0] * Math.PI) / 180)) / Math.pow(2, map.getZoom());
      groups.series.addLayer(L.polyline([from, to], { renderer: R, color: I.SERIES_COLOR, weight: 4, opacity: 0.95, interactive: false }));
      const a = U.project(from[0], from[1], from[0]);
      const b = U.project(to[0], to[1], from[0]);
      const ang = Math.atan2(b[1] - a[1], b[0] - a[0]);
      const len = 13 * mpp;
      const pts = [to];
      [ang + Math.PI * 0.82, ang - Math.PI * 0.82].forEach((x) => pts.push(U.offsetM(to[0], to[1], Math.sin(x) * len, Math.cos(x) * len)));
      groups.series.addLayer(L.polygon(pts, { renderer: R, color: I.SERIES_COLOR, weight: 1, fillColor: I.SERIES_COLOR, fillOpacity: 1, interactive: false }));
    }

    // Linked series. Selected cluster: spokes from each linked incident to
    // the centre of its period, plus the movement arrow. Overview: only the
    // arrows of series that are really moving.
    function addSeries(sel) {
      const SC = I.SERIES_COLOR;
      if (!sel) {
        // Overview: a small direction arrow on the rank marker of each
        // cluster whose series is moving.
        mdl.clusters.filter(statusVisible).forEach((cl) => {
          const tri = I.triangulate(cl, mdl);
          if (!tri.drift || !tri.drift.moving) return;
          groups.markers.addLayer(
            L.marker(cl.center, {
              icon: L.divIcon({
                className: "rida-drift",
                html: '<span style="transform:rotate(' + Math.round(tri.drift.deg) + 'deg)"><i></i></span>',
                iconSize: [64, 64],
                iconAnchor: [32, 32]
              }),
              keyboard: false,
              interactive: false,
              zIndexOffset: 400
            })
          );
        });
        return;
      }
      const tri = I.triangulate(sel, mdl);
      tri.hubs.forEach((h) =>
        h.members.forEach((r) =>
          groups.series.addLayer(L.polyline([[r.lat, r.lng], h.centre], { renderer: R, color: SC, weight: 1.3, opacity: 0.6, interactive: false }))
        )
      );
      tri.hubs.forEach((h) =>
        h.members.forEach((r) =>
          groups.series.addLayer(L.circleMarker([r.lat, r.lng], { renderer: R, radius: 3.4, color: SC, weight: 1.6, fillColor: "#ffffff", fillOpacity: 1, interactive: false }))
        )
      );
      const moving = tri.drift && tri.drift.moving;
      if (moving) arrow(tri.drift.from, tri.drift.to);
      tri.hubs.forEach((h) => {
        if (moving && h.kind === "later") return;
        groups.series.addLayer(
          L.circleMarker(h.centre, { renderer: R, radius: 7, color: SC, weight: 3, fillColor: h.kind === "earlier" ? "#ffffff" : SC, fillOpacity: 1, interactive: false })
        );
      });
    }

    function addFocus(cl) {
      I.triangulate(cl, mdl).patrol.forEach((p) => {
        groups.focus.addLayer(L.polygon(M.cellBoundary(p.cell), { renderer: R, color: "#14213d", weight: 3, fill: false, interactive: false }));
        groups.markers.addLayer(
          L.marker(p.center, {
            icon: L.divIcon({ className: "rida-patrol", html: "<span>P" + p.n + "</span>", iconSize: [30, 20], iconAnchor: [15, 10] }),
            keyboard: false,
            interactive: false
          })
        );
      });
    }

    function addMarkers(sel) {
      if (state.layers.clusters) {
        const order = state.predict ? forecastOrder(M.HORIZONS.indexOf(state.horizon)) : null;
        mdl.clusters.forEach((cl) => {
          if (!statusVisible(cl)) return;
          const isSel = !!sel && sel.id === cl.id;
          if (isSel) return;
          const no = order ? order.indexOf(cl) + 1 : cl.rank;
          if (order && no > 5 && !state.showAllSpots) return;
          const m = L.marker(cl.center, {
            icon: L.divIcon({
              className: "rida-rank rk-" + cl.status.toLowerCase() + (isSel ? " is-sel" : ""),
              html: "<span>" + no + "</span>",
              iconSize: [28, 28],
              iconAnchor: [14, 14]
            }),
            title: cl.id + ", " + cl.status,
            zIndexOffset: isSel ? 900 : 500
          });
          m.on("click", () => selectCluster(cl.id, true));
          groups.markers.addLayer(m);
        });
      }
      if (state.layers.alerts) {
        S.getAlerts().forEach((a) => {
          if (typeof a.lat !== "number" || typeof a.lng !== "number") return;
          const esc = a.outcome === "escalated";
          groups.markers.addLayer(
            L.marker([a.lat, a.lng], { icon: RM.pinIcon(esc ? "alert" : "ok", esc ? "!" : "✓"), zIndexOffset: 1000 }).bindPopup(
              "<strong>" + (esc ? "Ride alert: escalated" : "Ride check: rider safe") + "</strong><br>" + U.fmtDateTime(a.ts || a.createdAt) +
                "<br>Left the route by " + (a.deviationM || 0) + " m" + (a.level >= 2 ? " toward a " + M.LEVEL_NAMES[a.level].toLowerCase() + "-risk area" : "") + "."
            )
          );
        });
      }
    }

    // Only the selected cluster's movement arrow is sized to the zoom, so
    // only that part is redrawn when zooming.
    map.on("zoomend", () => {
      const sel = selected();
      if (!state.layers.series || !sel) return;
      groups.series.clearLayers();
      addSeries(sel);
    });

    // Zoom to the cluster's own cells and linked incidents (the ~2 km patrol
    // box stays visible around them as a dashed outline).
    function zoomToCluster(cl) {
      const pts = [].concat.apply([], cl.cells.map((c) => M.cellBoundary(c))).concat(cl.series.map((r) => [r.lat, r.lng]));
      map.fitBounds(L.latLngBounds(pts).pad(0.35), { maxZoom: 16 });
    }

    function selectCluster(id, zoom) {
      state.selected = id;
      state.tab = "overview";
      renderPanel();
      body.scrollTop = 0;
      drawAll();
      const cl = selected();
      if (zoom && cl) zoomToCluster(cl);
    }

    function showPoint(lat, lng) {
      state.flash = [lat, lng];
      drawAll();
      map.setView([lat, lng], 16);
    }

    // ---------- the two ways of looking ----------
    function setShade(v) {
      state.shade = v;
    }

    function setMode(predict) {
      if (predict === state.predict) return;
      state.predict = predict;
      state.layers.moving = false;
      setShade(predict ? String(state.horizon) : "shift");
      state.selected = null;
      if (state.tab === "overview") state.tab = "overview";
      U.$$("[data-mode]", root).forEach((b) => b.setAttribute("aria-pressed", String(b.dataset.mode === (predict ? "next" : "now"))));
      U.$(".police", root).classList.toggle("predicting", predict);
      syncBadge();
      renderPanel();
      drawAll();
    }

    function syncBadge() {
      const badge = U.$("#mode-badge", root);
      badge.innerHTML =
        "<span>" + (state.predict
          ? "Showing a forecast for the next " + state.horizon + " hours. It is an estimate."
          : "Showing what has been reported so far. No forecast.") + "</span>" +
        '<button type="button" id="badge-switch">' + (state.predict ? "Hide forecast" : "Show forecast") + "</button>";
      U.$("#badge-switch", badge).addEventListener("click", () => setMode(!state.predict));
      badge.classList.toggle("is-predict", state.predict);
      const rb = U.$('[data-sl="risk"]', root);
      if (rb) rb.textContent = state.predict ? "Forecast shading" : "Where reports are";
    }

    function goTab(tab) {
      state.tab = tab;
      if (tab !== "overview") state.selected = null;
      U.$$(".simple-nav .tab", root).forEach((t) => t.setAttribute("aria-selected", String(t.dataset.stab === tab)));
      renderPanel();
      drawAll();
      body.scrollTop = 0;
    }

    function renderPanel() {
      U.$$(".simple-nav .tab", root).forEach((t) => t.setAttribute("aria-selected", String(t.dataset.stab === state.tab)));
      if (state.tab === "reports") renderReports();
      else if (state.tab === "plan") renderPlan();
      else if (state.tab === "alerts") renderAlerts();
      else if (state.predict) renderNext();
      else renderNow();
      updateCounts();
    }

    function updateCounts() {
      const alerts = S.getAlerts();
      const esc = alerts.filter((a) => a.outcome === "escalated" && (a.ts || a.createdAt) >= mdl.now - 7 * DAY).length;
      const sa = U.$("#sn-alerts", root);
      if (sa) sa.textContent = esc ? String(esc) : "";
      const n24 = mdl.records.filter((r) => (S.getUseImports() || r.source === "app") && r.ts >= mdl.now - DAY && r.status !== "withdrawn").length;
      const sr = U.$("#sn-reports", root);
      if (sr) sr.textContent = n24 ? String(n24) : "";
    }

    function cap1(t) {
      return t ? t.charAt(0).toUpperCase() + t.slice(1) : t;
    }
    function countIncidents(fromDays, toDays) {
      return mdl.incidents.filter((e) => e.q > 0 && e.ts >= mdl.now - fromDays * DAY && e.ts < mdl.now - toDays * DAY).length;
    }
    const tile = (n, label, sub, hot) =>
      '<div class="tn-tile static' + (hot ? " hot" : "") + '"><span class="n">' + U.fmtInt(n) + '</span><span class="l">' + label + "</span>" + (sub ? '<span class="s">' + sub + "</span>" : "") + "</div>";

    function spotCard(cl, picked) {
      const k = M.HORIZONS.indexOf(state.horizon);
      const chance = state.predict && cl.fc && cl.fc[k] ? I.chanceLabel(cl.fc[k].P) : null;
      return (
        '<article class="tn-spot lv-' + cl.status.toLowerCase() + '"' + (picked ? ' aria-current="true"' : "") + ">" +
        '<div class="tn-title"><span class="tn-rank">' + cl.rank + "</span><span>" + U.esc(cap1(I.nearLabel(cl) || cl.id)) + "</span></div>" +
        '<div><span class="tn-tag ' + cl.status.toLowerCase() + '">' + U.esc(PLAIN_STATUS[cl.status] || cl.status) + "</span></div>" +
        '<p class="tn-why">' + cl.recentCount + " reports in the last 4 weeks, mostly " + U.esc(I.mainCrime(cl).toLowerCase()) + ", usually between " + U.esc(I.peakLabel(cl)) + "." +
        (chance ? " Chance of at least one more in the next " + state.horizon + " hours: <strong>" + U.esc(chance) + "</strong>." : "") + "</p>" +
        '<div class="tn-do"><strong>What to do:</strong> ' + U.esc(cl.action) + "</div>" +
        '<div class="row"><button class="btn btn-small" data-spot-map="' + U.esc(cl.id) + '">Show on map</button></div></article>'
      );
    }
    function bindSpots() {
      U.$$("[data-spot-map]", body).forEach((b) =>
        b.addEventListener("click", () => {
          const cl = mdl.clusters.find((c) => c.id === b.dataset.spotMap);
          if (cl) {
            state.selected = cl.id;
            renderPanel();
            body.scrollTop = 0;
            drawAll();
            zoomToCluster(cl);
          }
        })
      );
      U.$$("[data-show]", body).forEach((b) =>
        b.addEventListener("click", () => {
          const ll = b.dataset.show.split(",").map(Number);
          showPoint(ll[0], ll[1]);
        })
      );
      const gp = U.$("#go-plan", body);
      if (gp) gp.addEventListener("click", () => goTab("plan"));
      const gw = U.$("#go-weekly", body);
      if (gw) gw.addEventListener("click", () => App.go("#/police/report?shift=" + state.shift));
    }

    // ---------- Overview: reported so far ----------
    function renderNow() {
      const d1 = countIncidents(1, 0);
      const d7 = countIncidents(7, 0);
      const p7 = countIncidents(14, 7);
      const delta = p7 ? Math.round(((d7 - p7) / p7) * 100) : null;
      const picked = selected();
      let list = mdl.clusters.slice(0, 3);
      if (picked && !list.includes(picked)) list = [picked].concat(list.slice(0, 2));
      else if (picked) list = [picked].concat(list.filter((c) => c !== picked));
      body.innerHTML =
        '<div class="tn-head"><h2>What has been reported</h2><p>Only what people and police have reported so far, for the ' + U.esc(mdl.shift.label.replace(/ \(.*\)$/, "").toLowerCase()) + " shift. Nothing here is a forecast.</p></div>" +
        '<button class="btn btn-lamp forecast-btn" id="go-next">See what may happen next</button>' +
        '<div class="tn-tiles three">' +
        tile(d1, "Last 24 hours", "") +
        tile(d7, "Last 7 days", delta == null ? "" : (delta >= 0 ? "+" : "") + delta + "% on the week before") +
        tile(mdl.clusters.length, "Problem spots", "places with repeat reports") +
        "</div>" +
        '<h3 class="section-title">' + (picked ? "Selected spot" : "Where to send patrols first") + "</h3>" +
        (list.length ? list.map((c) => spotCard(c, picked && c === picked)).join("") : '<p class="empty">No place has had repeat reports in the last 4 weeks.</p>') +
        (picked ? '<button class="link" id="clear-sel">Show all spots</button>' : "") +
        '<div class="row"><button class="btn btn-lamp" id="go-plan">Make a patrol plan</button><button class="btn btn-quiet" id="go-weekly">Weekly summary</button></div>' +
        '<p class="muted">Reports are taken in as they arrive. When more reports come in at the same place, it moves up this list.</p>';
      const cs = U.$("#clear-sel", body);
      if (cs) cs.addEventListener("click", () => { state.selected = null; renderPanel(); drawAll(); });
      U.$("#go-next", body).addEventListener("click", () => setMode(true));
      bindSpots();
    }

    // ---------- Overview: what may happen next ----------
    // A calm layout: the most likely prediction first, the others below it
    // in order, and for each one a "why" that lists every factor. Every
    // original piece is still here: the three horizons, the city total, the
    // problem spots with what to do, places to keep an eye on, moving
    // patterns and the link to the patrol plan.
    const FV = window.RidaForecastView;

    function peakHoursOf(hist) {
      let best = -1, start = 0;
      for (let s = 0; s < 24; s++) {
        const sum = hist[s] + hist[(s + 1) % 24] + hist[(s + 2) % 24];
        if (sum > best) {
          best = sum;
          start = s;
        }
      }
      return U.hourLabel(start) + "–" + U.hourLabel((start + 3) % 24);
    }

    function meterW(p) {
      return Math.max(3, Math.min(100, Math.round(p * 100)));
    }

    // How many incidents, in words a person can picture.
    function expectedText(E) {
      if (E < 0.5) return "less than 1 incident";
      const n = Math.round(E);
      return "about " + n + " incident" + (n === 1 ? "" : "s");
    }
    function sureWord(cl) {
      const lvl = cl.confidence >= 66 ? "high" : cl.confidence >= 40 ? "medium" : "low";
      return { lvl, text: lvl === "high" ? "Fairly sure" : lvl === "medium" ? "Moderately sure" : "Not very sure" };
    }

    // The forecast order: most expected incidents first. (The chance of "at
    // least one" is near 100% for every busy spot, so it can't rank them.)
    function forecastOrder(k) {
      return mdl.clusters.slice().sort((a, b) => b.fc[k].E - a.fc[k].E);
    }

    // One prediction: what, where, when, how many, why, how sure.
    function forecastCard(cl, no, k, top, picked) {
      const ex = FV.explainSpot(mdl, cl, k);
      const kinds = ex.mix.slice(0, 2).map((m) => m.label);
      const what = kinds.length ? kinds[0] + (kinds[1] ? ", then " + kinds[1].toLowerCase() : "") : I.mainCrime(cl);
      const sure = sureWord(cl);
      const st = cl.status.toLowerCase();
      return (
        '<article class="fp-card lv-' + st + '"' + (picked ? ' aria-current="true"' : "") + ">" +
        '<header class="fp-top"><span class="tn-rank">' + no + '</span><h4 class="fp-place">' + U.esc(cap1(I.nearLabel(cl) || cl.id)) + "</h4>" +
        '<span class="fp-sure ' + sure.lvl + '">' + sure.text + "</span></header>" +
        '<div class="fp-count"><strong>' + U.esc(expectedText(ex.E)) + '</strong><span> expected in the next ' + ex.H + ' hours</span>' +
        '<span class="fp-meter" aria-hidden="true"><span style="width:' + Math.max(4, Math.round((ex.E / top) * 100)) + '%"></span></span></div>' +
        '<dl class="fp-facts">' +
        "<div><dt>What</dt><dd>" + U.esc(what) + "</dd></div>" +
        "<div><dt>Where</dt><dd>" + U.esc(cap1(I.nearLabel(cl) || cl.id)) + ", " + cl.cells.length + " area" + (cl.cells.length === 1 ? "" : "s") + " of about 200 m</dd></div>" +
        "<div><dt>When</dt><dd>Busiest " + U.esc(I.peakLabel(cl)) + "</dd></div>" +
        "<div><dt>Why</dt><dd>" + U.esc(FV.topReasons(ex).join(" · ")) + "</dd></div>" +
        "</dl>" +
        '<details class="fv-more"><summary>See the numbers behind this</summary>' +
        '<p class="tn-why">' + cl.recentCount + " reports in the last 4 weeks, mostly " + U.esc(I.mainCrime(cl).toLowerCase()) + ".</p>" +
        FV.mixHtml(ex) + FV.factorsHtml(ex) + FV.sureHtml(ex) + "</details>" +
        '<div class="tn-do"><strong>What to do:</strong> ' + U.esc(cl.action) + "</div>" +
        '<div class="row"><button class="btn btn-small" data-spot-map="' + U.esc(cl.id) + '">Show on map</button></div>' +
        "</article>"
      );
    }

    function watchDetails(w, k) {
      const ex = FV.explainCell(mdl, w.v, k);
      return (
        '<details class="fv-card fv-watch"><summary>' +
        '<span class="fv-sum-main"><span class="fv-place">' + U.esc(SR.whereLabel(w.p)) + "</span>" +
        '<span class="fv-sum-sub">' + U.esc(ex.mix[0].label) + " most likely</span></span>" +
        '<span class="fv-pct"><strong>' + U.esc(I.chanceLabel(ex.P)) + '</strong><span class="fv-meter"><span style="width:' + meterW(ex.P) + '%"></span></span></span></summary>' +
        '<div class="fv-body"><p class="tn-why">A single small area (about 200 m across) with no repeat pattern yet. The estimate comes from the model alone.</p>' +
        FV.factorsHtml(ex) +
        '<div class="row"><button class="btn btn-small" data-show="' + w.p[0] + "," + w.p[1] + '">Show on map</button></div></div></details>'
      );
    }

    function movingDetails(s) {
      const a = (s.areas || [])[0];
      const mo = C.MO[s.mo] ? C.MO[s.mo].toLowerCase() : s.mo;
      const chk = s.check && s.check.inside != null ? s.check : null;
      return (
        '<div class="tn-moving"><strong>' + U.esc(s.id) + " is moving " + U.esc(s.dir.dir) + ".</strong>" +
        "<span>About " + (s.moveM / 1000).toFixed(1) + " km so far, from " + U.esc(SR.whereLabel(s.first)) + " to " + U.esc(SR.whereLabel(s.current)) + "." +
        (a ? " Most likely next: " + U.esc(a.where) + "." : "") + "</span>" +
        '<details class="fv-more"><summary>Why this guess</summary><ul class="fv-plain">' +
        "<li><strong>Same pattern.</strong> " + s.n + " " + U.esc(C.TYPES[s.topType] ? C.TYPES[s.topType].label.toLowerCase() : "incident") + " reports over " + Math.round(s.spanDays) + " days" + (mo ? ", all showing: " + U.esc(mo) : "") + ".</li>" +
        "<li><strong>Direction and speed.</strong> Heading " + U.esc(s.dir.dir) + ", about " + (s.moveM / 1000 / Math.max(1, s.spanDays)).toFixed(2) + " km a day.</li>" +
        "<li><strong>Usual hours.</strong> " + U.esc(peakHoursOf(s.hourHist)) + ".</li>" +
        (chk ? "<li><strong>Looking back.</strong> With the last " + chk.days + " days left out, " + chk.inside + " of the " + chk.held + " later incidents fell inside the area this method guessed.</li>" : "") +
        "</ul></details>" +
        '<div class="row"><button class="btn btn-small" data-show="' + s.current[0] + "," + s.current[1] + '">Show on map</button></div></div>'
      );
    }

    function renderNext() {
      const k = M.HORIZONS.indexOf(state.horizon);
      const H = state.horizon;
      const f = mdl.forecast[k];
      const sr = seriesOf(mdl);
      const picked = selected();
      const byCluster = clusterIndex();
      const ordered = forecastOrder(k);
      const TOP = 5;
      let list = ordered.slice(0, TOP);
      if (picked && !list.includes(picked)) list = list.concat([picked]);
      const topE = (ordered[0] && ordered[0].fc[k].E) || 1;
      // Single small areas outside any problem spot with the highest forecast.
      const watch = [];
      mdl.cells.forEach((v) => {
        if (byCluster.has(v.cell) || !M.getStudySet().has(v.cell)) return;
        watch.push(v);
      });
      watch.sort((a, b) => b.fc[k].harm - a.fc[k].harm);
      const watchTop = [];
      for (const v of watch) {
        if (watchTop.length >= 3) break;
        const p = M.cellLatLng(v.cell);
        if (watchTop.some((w) => U.distM(w.p[0], w.p[1], p[0], p[1]) < 700)) continue;
        watchTop.push({ v, p });
      }
      const chip = (h) => '<button data-h="' + h + '" aria-pressed="' + (H === h) + '">Next ' + h + " hours</button>";
      const shiftName = mdl.shift.label.replace(/ \(.*\)$/, "").toLowerCase();
      body.innerHTML =
        '<div class="tn-head predict"><h2>Forecast</h2><p>Where new incidents are most likely to be reported, so you can decide where to patrol. It is an estimate and can be wrong.</p></div>' +
        '<button class="btn btn-quiet back-btn" id="go-now">Back to what has been reported</button>' +
        '<details class="fp-how" id="fp-how"' + (state.howOpen === false ? "" : " open") + "><summary>How to read this forecast</summary>" +
        '<dl class="fp-explain">' +
        "<div><dt>What</dt><dd>New harassment and street-crime incidents likely to be reported. An estimate, not a certainty.</dd></div>" +
        "<div><dt>Where</dt><dd>Problem spots, meaning places with repeat reports. The top " + TOP + " are numbered here and on the map.</dd></div>" +
        "<div><dt>When</dt><dd>The next 24, 48 or 72 hours. Each spot also shows its busiest hours.</dd></div>" +
        "<div><dt>How</dt><dd>The place's usual level over the last 4 weeks, plus time of day, surroundings and any recent surge.</dd></div>" +
        "<div><dt>How sure</dt><dd>Shown on every spot, from how much history it rests on.</dd></div>" +
        "</dl></details>" +
        '<div class="filter-chips" role="group" aria-label="How far ahead">' + chip(24) + chip(48) + chip(72) + "</div>" +
        '<p class="lede-small">Across ' + U.esc(C.CITY.name) + ", about <strong>" + U.fmtInt(f.total.all) + " incidents</strong> are expected in the next " + H + " hours (street crime " + U.fmtInt(f.total.street) + ", harassment " + U.fmtInt(f.total.harassment) + "). Spots below are ranked for the " + U.esc(shiftName) + " shift and the next " + H + " hours.</p>" +
        (list.length
          ? '<h3 class="section-title">Where to look first</h3><div class="fp-list">' +
            list.map((c) => forecastCard(c, ordered.indexOf(c) + 1, k, topE, picked && c === picked)).join("") + "</div>" +
            (ordered.length > TOP
              ? '<label class="fp-all"><input type="checkbox" id="fp-all"' + (state.showAllSpots ? " checked" : "") + "> Show all " + ordered.length + " problem spots on the map</label>"
              : "")
          : '<p class="empty">No problem spots to forecast.</p>') +
        (watchTop.length
          ? '<details class="fp-fold"><summary>Other places to keep an eye on (' + watchTop.length + ')</summary><div class="fv-list">' + watchTop.map((w) => watchDetails(w, k)).join("") + "</div></details>"
          : "") +
        (sr.moving.length
          ? '<details class="fp-fold" id="mv-fold"' + (state.layers.moving ? " open" : "") + "><summary>A pattern that is moving (" + sr.moving.length + ')</summary>' + sr.moving.map(movingDetails).join("") + "</details>"
          : "") +
        FV.notYetHtml() +
        '<div class="row"><button class="btn btn-lamp" id="go-plan">Plan patrols using this</button></div>';
      U.$$("[data-h]", body).forEach((b) =>
        b.addEventListener("click", () => {
          state.horizon = Number(b.dataset.h);
          setShade(String(state.horizon));
          syncBadge();
          renderPanel();
          drawAll();
        })
      );
      U.$("#go-now", body).addEventListener("click", () => setMode(false));
      const how = U.$("#fp-how", body);
      if (how) how.addEventListener("toggle", () => (state.howOpen = how.open));
      const all = U.$("#fp-all", body);
      if (all) all.addEventListener("change", () => { state.showAllSpots = all.checked; drawAll(); });
      const mv = U.$("#mv-fold", body);
      if (mv) mv.addEventListener("toggle", () => { if (state.layers.moving !== mv.open) { state.layers.moving = mv.open; drawAll(); } });
      bindSpots();
    }

    // ---------- Reports: simply taken in ----------
    function renderReports() {
      const fromFile = S.getUseImports();
      const recs = mdl.records
        .filter((r) => (fromFile || r.source === "app") && r.status !== "withdrawn")
        .sort((a, b) => b.ts - a.ts);
      const shown = recs.slice(0, 30);
      const n24 = recs.filter((r) => r.ts >= mdl.now - DAY).length;
      const near = (r) =>
        recs.filter((o) => o !== r && Math.abs(o.ts - r.ts) <= 7 * DAY && U.distM(o.lat, o.lng, r.lat, r.lng) <= 300).length;
      body.innerHTML =
        '<div class="tn-head"><h2>' + (fromFile ? "Reports in your file" : "Reports from the public") + "</h2><p>" + (fromFile ? "The latest reports from the file you brought in. When more reports come in at the same place, that place moves up the list." : "Every report is taken in as it arrives. Nobody has to confirm it. When more reports come in at the same place, that place moves up the list.") + "</p></div>" +
        '<div class="tn-tiles three">' + tile(n24, "Last 24 hours", "") + tile(recs.filter((r) => r.ts >= mdl.now - 7 * DAY).length, "Last 7 days", "") + tile(shown.filter((r) => near(r) > 0).length, "Seen again nearby", "among the latest " + shown.length) + "</div>" +
        (shown.length
          ? '<ul class="q-list">' +
            shown
              .map((r) => {
                const t = C.TYPES[r.kind];
                const n = near(r);
                return (
                  '<li class="q-item' + (n ? " is-repeat" : "") + '">' +
                  '<div class="q-head"><span class="q-type">' + U.esc(t ? t.label : "Report") + (state.fresh.has(r.id) ? ' <span class="new-tag">New</span>' : "") + (n ? ' <span class="rep-tag">Seen again</span>' : "") + (fromFile ? ' <span class="q-meta">' + U.esc(C.SOURCES[r.source] || "") + "</span>" : "") + '</span><span class="q-meta">' + U.fmtAgo(r.ts) + "</span></div>" +
                  '<div class="q-meta">' + U.esc(SR.whereLabel([r.lat, r.lng])) + ". " + (n ? n + " other report" + (n > 1 ? "s" : "") + " within 300 m that week." : "No other reports nearby yet.") + "</div>" +
                  '<div class="row q-actions"><button class="link" data-show="' + r.lat + "," + r.lng + '">Show on map</button></div></li>'
                );
              })
              .join("") +
            "</ul>"
          : '<p class="empty">No reports yet.</p>');
      bindSpots();
    }

    // ---------- Patrol plan ----------
    function renderPlan() {
      const d = state.deploy;
      const pl = currentPlan();
      const shiftName = mdl.shift.label.replace(/ \(.*\)$/, "").toLowerCase();
      const cr = pl.crews;
      const num = (id, label, v, max) =>
        '<label class="dep-field"><span>' + label + '</span><input type="number" class="input" id="' + id + '" min="0" max="' + max + '" step="1" value="' + v + '"></label>';
      const groupsOf = [["foot", "Foot pairs"], ["bike", "Two-wheelers"], ["car", "Patrol vehicles"]];
      const stopsText = (u) => {
        const names = [];
        u.stops.forEach((st) => { if (names.indexOf(st.where) < 0) names.push(st.where); });
        return u.stops.length + " stop" + (u.stops.length > 1 ? "s" : "") + ": " + names.join("; ");
      };
      body.innerHTML =
        '<div class="tn-head"><h2>Patrol plan for the ' + U.esc(shiftName) + " shift</h2><p>Enter who is on duty. Rida suggests where to send each unit" +
        (state.predict ? ", and includes the moving pattern if there is one." : ".") + " Change the shift at the top.</p></div>" +
        '<form id="dep-form" class="dep-form" novalidate>' +
        num("dep-off", "Officers available for patrol", d.officers, 2000) +
        num("dep-women", "Women officers among them", d.women, 2000) +
        num("dep-bikes", "Two-wheelers", d.bikes, 500) +
        num("dep-cars", "Patrol vehicles", d.cars, 500) +
        "</form>" +
        '<div class="dep-summary"><div class="dep-big"><span class="dep-v">' + U.pct(pl.reachShare) + '</span><span class="dep-l">of the places where incidents usually happen on this shift are within reach of a unit, covering ' + U.pct(pl.areaShare) + ' of the city</span></div>' +
        '<div class="dep-big dep-alt"><span class="dep-v">' + U.pct(pl.even.share) + '</span><span class="dep-l">if the same units were spread evenly instead</span></div></div>' +
        '<p class="muted">' + U.fmtInt(cr.cars) + " vehicles (" + cr.cars * 3 + " officers), " + cr.bikes + " two-wheelers (" + cr.bikes * 2 + "), " + cr.foot + " foot pairs (" + cr.foot * 2 + "), " + cr.footWithWoman + " of them with a woman officer." +
        (pl.seriesAdded.length ? " Includes the moving pattern " + pl.seriesAdded.map((x) => x.id).join(", ") + "." : "") + (cr.notes.length ? " " + U.esc(cr.notes.join(" ")) : "") + "</p>" +
        groupsOf
          .map(([type, title]) => {
            const us = pl.units.filter((u) => u.type === type);
            if (!us.length) return "";
            return (
              '<h3 class="section-title">' + title + "</h3>" +
              '<ul class="unit-list">' +
              us
                .map(
                  (u) =>
                    '<li><span class="unit-tag unit-' + u.type + (u.withWoman ? " has-woman" : "") + '">' + u.id + "</span>" +
                    "<span><strong>" + U.esc(u.where) + "</strong>" + (u.withWoman ? ' <span class="w-tag">woman officer</span>' : "") +
                    '<span class="q-meta">Busiest ' + U.hourLabel(u.window[0]) + "–" + U.hourLabel(u.window[1]) + ". " + U.esc(stopsText(u)) + ".</span></span>" +
                    '<button class="link" data-show="' + u.center[0] + "," + u.center[1] + '">Map</button></li>'
                )
                .join("") +
              "</ul>"
            );
          })
          .join("") +
        '<div class="row"><button class="btn btn-small" id="dep-csv">Download the plan (CSV)</button></div>';
      const form = U.$("#dep-form", body);
      const read = () => {
        const n = (id) => Math.max(0, Math.floor(Number(U.$("#" + id, form).value) || 0));
        state.deploy = { officers: n("dep-off"), women: n("dep-women"), bikes: n("dep-bikes"), cars: n("dep-cars") };
        saveDeploy(state.deploy);
      };
      let t = null;
      form.addEventListener("input", () => {
        clearTimeout(t);
        t = setTimeout(() => {
          read();
          const st = body.scrollTop;
          renderPlan();
          drawAll();
          body.scrollTop = st;
        }, 350);
      });
      form.addEventListener("submit", (e) => e.preventDefault());
      U.$("#dep-csv", body).addEventListener("click", () => {
        const rows = [["Unit", "Type", "Crew", "Woman officer", "Post", "Latitude", "Longitude", "Busiest window", "Stops"]];
        pl.units.forEach((u) =>
          rows.push([u.id, u.label, u.crew, u.withWoman ? "yes" : "no", u.where, u.center[0].toFixed(5), u.center[1].toFixed(5), U.hourLabel(u.window[0]) + "-" + U.hourLabel(u.window[1]),
            u.stops.map((st) => st.center[0].toFixed(5) + " " + st.center[1].toFixed(5)).join(" | ")])
        );
        U.download("rida-patrol-plan-" + mdl.shift.id + ".csv", U.csv(rows), "text/csv");
      });
      bindSpots();
    }

    // ---------- Ride alerts ----------
    function renderAlerts() {
      const alerts = S.getAlerts().slice().sort((a, b) => (b.ts || b.createdAt) - (a.ts || a.createdAt));
      body.innerHTML =
        '<h2 class="section-title">Ride alerts</h2>' +
        '<p class="muted">When a rider in a ride-hailing cab leaves the planned route toward a high-risk area, Rida asks "Are you OK?". No answer, or a request for help, shows up here. In this test, alerts come from the ride-check demo in the women\'s and men\'s apps.</p>' +
        (alerts.length
          ? '<ul class="q-list">' +
            alerts
              .map((a) => {
                const esc = a.outcome === "escalated";
                const prof = RT && RT.PROFILES[a.profile] ? RT.PROFILES[a.profile].label.toLowerCase() : "";
                return (
                  '<li class="q-item' + (esc ? " is-alert" : "") + '">' +
                  '<div class="q-head"><span class="q-type">' + (esc ? '<span class="p-alert-flag">Escalated</span>: no answer, or help requested' : "Rider answered the check: safe") +
                  (state.fresh.has(a.id) ? ' <span class="new-tag">New</span>' : "") +
                  '</span><span class="q-meta">' + U.fmtAgo(a.ts || a.createdAt) + "</span></div>" +
                  '<div class="q-meta">' + U.esc((a.role === "man" ? "Man" : "Woman") + (prof ? ", " + prof + " trip" : "") + ". Left the planned route by " + (a.deviationM || 0) + " m, into a " + M.LEVEL_NAMES[a.level || 0].toLowerCase() + "-risk cell.") + "</div>" +
                  '<div class="q-meta">' + U.fmtDateTime(a.ts || a.createdAt) + ", at " + Number(a.lat).toFixed(4) + ", " + Number(a.lng).toFixed(4) + ".</div>" +
                  '<div class="row q-actions"><button class="link" data-show="' + a.lat + "," + a.lng + '">Show on map</button></div></li>'
                );
              })
              .join("") +
            "</ul>"
          : '<p class="empty">No ride alerts yet. To make one, open the women\'s dashboard in another tab, plan a route, then press Start ride check and let the countdown run out.</p>');
      U.$$("[data-show]", body).forEach((b) =>
        b.addEventListener("click", () => {
          const ll = b.dataset.show.split(",").map(Number);
          showPoint(ll[0], ll[1]);
        })
      );
    }

    // ---------- controls ----------
    U.$("#shift", root).addEventListener("change", (e) => {
      state.shift = e.target.value;
      mdl = App.getModel(state.shift);
      drawAll();
      renderPanel();
      prewarm();
    });
    U.$$("[data-mode]", root).forEach((b) => b.addEventListener("click", () => setMode(b.dataset.mode === "next")));
    U.$$(".simple-nav .tab", root).forEach((t) => t.addEventListener("click", () => goTab(t.dataset.stab)));
    U.$$("[data-sl]", root).forEach((b) =>
      b.addEventListener("click", () => {
        const k = b.dataset.sl;
        state.layers[k] = !state.layers[k];
        b.setAttribute("aria-pressed", String(!!state.layers[k]));
        drawAll();
      })
    );
    U.$("#brief", root).addEventListener("click", () => App.go("#/police/report?shift=" + state.shift));
    U.$("#firdesk", root).addEventListener("click", () => App.go("#/police/fir"));
    U.$("#switch", root).addEventListener("click", () => {
      S.clearSession();
      App.go("#/");
    });

    U.$("#import", root).addEventListener("click", () => window.RidaImport.open({ onChange: () => afterImport() }));

    // What the data chip and the console name say.
    function renderDataChip() {
      const chip = U.$("#data-chip", root);
      const meta = S.getImportMeta();
      if (S.getUseImports() && meta) {
        chip.className = "chip import-flag";
        chip.textContent = "Your file: " + (meta.name || "uploaded reports");
        chip.title = S.getImports().length + " reports, " + U.fmtDate(meta.oldest) + " to " + U.fmtDate(meta.newest) + (meta.shiftedDays ? ". Dates moved forward " + meta.shiftedDays + " days." : "");
      } else {
        chip.className = "chip synthetic-flag";
        chip.textContent = "Synthetic test data";
        chip.title = "";
      }
      U.$("#console-name", root).textContent = "Police console, " + C.CITY.name + (name ? " (" + name + ")" : "");
    }
    function areaKey() {
      const meta = S.getImportMeta();
      return S.getUseImports() && meta ? "file:" + meta.stamp : "sample";
    }
    let shownArea = areaKey();
    function fitToData() {
      const pts = mdl.clusters.length ? mdl.clusters.map((c) => c.center) : mdl.incidents.map((e) => [e.lat, e.lng]);
      map.invalidateSize();
      if (pts.length) map.fitBounds(L.latLngBounds(pts).pad(0.12), { maxZoom: 14 });
    }
    function afterImport() {
      App.invalidate();
      mdl = App.getModel(state.shift);
      state.selected = null;
      state.deploy = loadDeploy();
      state.plan = null;
      state.planFor = null;
      shownArea = areaKey();
      renderDataChip();
      drawAll();
      goTab("overview");
      fitToData();
      prewarm();
    }

    // The header line that says the data is live.
    function renderLive(pulse) {
      const el = U.$("#live", root);
      el.innerHTML = '<span class="live-dot" aria-hidden="true"></span>Live';
      el.title = (S.mode === "api" ? "Live from the Rida server" : "Live in this browser") + ", updated " + new Date().toLocaleTimeString("en-IN", { hour: "2-digit", minute: "2-digit", second: "2-digit" });
      if (pulse) {
        el.classList.remove("pulse");
        void el.offsetWidth;
        el.classList.add("pulse");
      }
    }

    // ---------- live updates ----------
    function detectNew() {
      const reps = S.getUserReports();
      const alerts = S.getAlerts();
      const tests = S.getIncludeTests() ? S.getTestRecords() : [];
      const syn = S.getSynthetic();
      const ids = new Set(reps.map((r) => r.id).concat(alerts.map((a) => a.id), tests.map((t) => t.id), syn.map((r) => r.id)));
      if (state.known) {
        const newReps = reps.filter((r) => !state.known.has(r.id));
        const newAlerts = alerts.filter((a) => !state.known.has(a.id));
        const newTests = tests.filter((t) => !state.known.has(t.id));
        const newSyn = syn.filter((r) => !state.known.has(r.id));
        newReps.forEach((r) => state.fresh.add(r.id));
        newAlerts.forEach((a) => state.fresh.add(a.id));
        newTests.forEach((t) => state.fresh.add(t.id));
        // A whole new day of synthetic data at midnight is not "new arrivals".
        if (newSyn.length <= 40) newSyn.forEach((r) => state.fresh.add(r.id));
        if (newTests.length === 1) {
          const t = newTests[0];
          const v = M.riskAt(mdl, t.lat, t.lng);
          const lm = I.nearestLandmark(t.lat, t.lng);
          U.toast(
            "New test " + (t.source === "fir" ? "FIR" : "Dial 112 call") + ": " + C.TYPES[t.kind].label.toLowerCase() + (lm ? " near " + lm.name : "") + ". Its area is now " + M.LEVEL_NAMES[v.level].toLowerCase() + " risk for this shift.",
            "ok"
          );
        } else if (newTests.length > 1) U.toast(newTests.length + " new test records are on the map.", "ok");
        if (newReps.length === 1) {
          const t = C.TYPES[newReps[0].kind];
          U.toast("New Rida report: " + (t ? t.label.toLowerCase() : "incident") + ". It's on the map.", "ok");
        } else if (newReps.length > 1) U.toast(newReps.length + " new Rida reports are on the map.", "ok");
        newAlerts.forEach((a) =>
          U.toast(a.outcome === "escalated" ? "Ride alert: a rider didn't confirm they were safe." : "Ride check: a rider confirmed they were safe.", a.outcome === "escalated" ? "warn" : "ok")
        );
      }
      state.known = ids;
    }

    // Work out the patrol plan in idle time, so opening Deploy is instant.
    let alive = true;
    let idleId = null;
    function prewarm() {
      const run = () => {
        idleId = null;
        if (!alive) return;
        try {
          currentPlan();
        } catch (e) {
          console.error(e);
        }
      };
      if (idleId != null) return;
      idleId = window.requestIdleCallback ? window.requestIdleCallback(run, { timeout: 2000 }) : setTimeout(run, 400);
    }

    detectNew();
    renderDataChip();
    renderLive(false);
    syncBadge();
    drawAll();
    renderPanel();
    prewarm();
    setTimeout(() => {
      map.invalidateSize();
      if (mdl.clusters.length) map.fitBounds(L.latLngBounds(mdl.clusters.map((c) => c.center)).pad(0.12), { maxZoom: 13 });
    }, 50);

    return {
      refresh() {
        mdl = App.getModel(state.shift);
        renderDataChip();
        if (areaKey() !== shownArea) {
          shownArea = areaKey();
          state.selected = null;
          state.plan = null;
          state.planFor = null;
          setTimeout(fitToData, 30);
        }
        detectNew();
        renderLive(true);
        drawAll();
        prewarm();
        const st = body.scrollTop;
        renderPanel();
        body.scrollTop = st;
      },
      destroy() {
        alive = false;
        RM.removeMap(map);
      }
    };
  }

  window.RidaPolice = { mount };
})();
