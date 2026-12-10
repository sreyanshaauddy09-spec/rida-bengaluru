/*
 * Rida: FIR test desk (police, test build only).
 *
 * Lodge a test FIR or Dial 112 call anywhere on the map and see how the
 * system reacts:
 *   - linking: does it join a Rida report or 112 call already on record?
 *   - the chance of an incident in its ~200 m cell, before and after, for
 *     every shift, and whether the cell's risk level changes
 *   - the ripple: nearby cells that now carry more risk
 *   - Repeat-Pattern Clusters that form, grow or move up the priority list
 *   - how its repeat effect fades over the next 30 days
 * Test records are marked TEST everywhere, can be switched off or removed,
 * and never mix with real police data.
 */
(function () {
  "use strict";
  const U = window.RidaUtil;
  const S = window.RidaStore;
  const C = window.RidaCatalog;
  const M = window.RidaModel;
  const RM = window.RidaMap;
  const I = window.RidaInsights;

  const DAY = 86400000;
  const HOUR = 3600000;
  const RECORD_TYPES = {
    fir: { label: "FIR (CCTNS)", source: "fir" },
    call112: { label: "Dial 112 call", source: "call112" }
  };
  const SERIES_MO = { harassment: "auto-follow", street: "bike-pair", violent: "knife-point" };

  function localInput(ms) {
    const d = new Date(ms);
    const p = (n) => String(n).padStart(2, "0");
    return d.getFullYear() + "-" + p(d.getMonth() + 1) + "-" + p(d.getDate()) + "T" + p(d.getHours()) + ":" + p(d.getMinutes());
  }

  function typeLabel(t) {
    return t.source === "fir" ? "FIR" : "Dial 112";
  }

  function mount(root, ctx) {
    const App = window.RidaApp;
    const name = ctx.session && ctx.session.name ? ctx.session.name : "";
    const state = {
      shift: App.shiftForHour(new Date().getHours()).id,
      pos: null,
      selected: null, // ids of the record or series shown in the reaction panel
      reaction: null,
      busy: false,
      changed: [],
      form: { type: "fir", kind: "robbery", when: null, mo: "", arrest: false }
    };

    root.innerHTML =
      '<div class="police firdesk">' +
      '<header class="p-top">' +
      '<span class="wordmark">Rida</span>' +
      '<span class="console-name">FIR test desk' + (name ? ", " + U.esc(name) : "") + "</span>" +
      '<span class="chip synthetic-flag">Test records only</span>' +
      '<span class="spacer"></span>' +
      '<label class="shift-pick"><span>Map shift</span><select id="fd-shift" class="input">' +
      C.SHIFTS.map((s) => '<option value="' + s.id + '"' + (s.id === state.shift ? " selected" : "") + ">" + U.esc(s.label) + "</option>").join("") +
      "</select></label>" +
      '<button class="btn btn-lamp btn-small" id="fd-console">Police console</button>' +
      '<button class="btn btn-quiet btn-small" id="fd-switch">Switch role</button>' +
      "</header>" +
      '<div class="p-main">' +
      '<section class="p-map" aria-label="Map"><div class="map" id="fd-map"></div>' +
      '<div class="fd-legend" id="fd-legend"></div></section>' +
      '<aside class="p-side" aria-label="Lodge a test record"><div class="p-body" id="fd-body"></div></aside>' +
      "</div></div>";

    const body = U.$("#fd-body", root);
    const map = RM.createMap(U.$("#fd-map", root), { theme: "light" });
    const R = map._ridaRenderer;
    const layers = {};
    ["risk", "changed", "reports", "tests", "pin"].forEach((k) => (layers[k] = L.layerGroup().addTo(map)));
    let mdl = App.getModel(state.shift);

    // ---------- map ----------
    function drawMap() {
      Object.keys(layers).forEach((k) => layers[k].clearLayers());
      layers.risk.addLayer(
        RM.hexLayer(map, Array.from(mdl.cells.values()), {
          minLevel: 1,
          fillScale: 0.7,
          tooltip: (v) => "<strong>" + M.LEVEL_NAMES[v.level] + " risk</strong>, " + U.esc(mdl.shift.label) + "<br>street crime " + U.pct(v.P.street || 0, 1) + ", harassment " + U.pct(v.P.harassment || 0, 1)
        })
      );
      state.changed.forEach((c) =>
        layers.changed.addLayer(
          L.polygon(M.cellBoundary(c.cell), { renderer: R, color: "#14213d", weight: c.up ? 2.4 : 1.2, dashArray: c.up ? null : "3 3", fill: false, interactive: false })
        )
      );
      // Recent Rida reports, so a test FIR can be placed to match one.
      const d3 = mdl.now - 3 * DAY;
      mdl.records
        .filter((r) => r.source === "app" && r.status !== "withdrawn" && r.ts >= d3)
        .forEach((r) => {
          const m = L.circleMarker([r.lat, r.lng], { renderer: R, radius: 5, color: "#9c3d86", weight: 2, fillColor: "#ffffff", fillOpacity: 1 });
          m.bindTooltip(U.esc(C.TYPES[r.kind].label) + ", Rida report<br>" + U.fmtDateTime(r.ts) + "<br>Click to place a test record here", { className: "rida-tip" });
          m.on("click", (e) => {
            L.DomEvent.stopPropagation(e);
            matchReport(r);
          });
          layers.reports.addLayer(m);
        });
      S.getTestRecords().forEach((t) => {
        const sel = state.selected && state.selected.includes(t.id);
        layers.tests.addLayer(
          L.marker([t.lat, t.lng], {
            icon: L.divIcon({ className: "rida-test" + (sel ? " is-sel" : ""), html: "<span>" + (t.source === "fir" ? "F" : "112") + "</span>", iconSize: [26, 20], iconAnchor: [13, 10] }),
            title: typeLabel(t) + ": " + C.TYPES[t.kind].label
          }).on("click", () => showReaction(t.series ? S.getTestRecords().filter((x) => x.series === t.series).map((x) => x.id) : [t.id]))
        );
      });
      if (state.pos) layers.pin.addLayer(L.marker(state.pos, { icon: RM.pinIcon("report", "+"), keyboard: false }));
      U.$("#fd-legend", root).innerHTML =
        '<span><i class="lg-test">F</i>Test record</span><span><i class="lg-wait"></i>Rida report from the last 3 days (click to place a record next to it)</span>' +
        (state.changed.length ? '<span><i class="lg-up"></i>Cell moved up a risk level</span><span><i class="lg-more"></i>Cell with more risk, same level</span>' : "");
    }

    map.on("click", (e) => {
      state.pos = [e.latlng.lat, e.latlng.lng];
      updateWhere();
      drawMap();
    });

    function matchReport(r) {
      const a = Math.random() * 2 * Math.PI;
      const p = U.offsetM(r.lat, r.lng, Math.cos(a) * 60, Math.sin(a) * 60);
      state.pos = p;
      const form = U.$("#fd-form", body);
      state.form.kind = r.kind;
      state.form.when = localInput(Math.min(Date.now(), r.ts + 40 * 60000));
      if (r.mo) state.form.mo = r.mo;
      if (form) {
        U.$("#fd-kind", form).value = state.form.kind;
        U.$("#fd-when", form).value = state.form.when;
        U.$("#fd-mo", form).value = state.form.mo || "";
      }
      updateWhere();
      drawMap();
      U.toast("Placed 60 m from the Rida report, 40 minutes after it. Lodge it to see the two linked.", "ok");
    }

    function updateWhere() {
      const el = U.$("#fd-where", body);
      if (!el) return;
      if (!state.pos) {
        el.innerHTML = '<span class="placeholder">Click the map to place it</span>';
        return;
      }
      const lm = I.nearestLandmark(state.pos[0], state.pos[1]);
      el.textContent = state.pos[0].toFixed(5) + ", " + state.pos[1].toFixed(5) + (lm ? " (" + (lm.km < 1.2 ? "near " + lm.name : lm.km.toFixed(1) + " km from " + lm.name) + ")" : "");
    }

    // ---------- the form ----------
    function renderSide() {
      const tests = S.getTestRecords().slice().sort((a, b) => b.createdAt - a.createdAt);
      const on = S.getIncludeTests();
      body.innerHTML =
        '<h2 class="section-title">Lodge a test record</h2>' +
        '<p class="muted">A test FIR or Dial 112 call goes into the same model as police records, so you can watch the system react. Everything lodged here is marked TEST and can be removed.</p>' +
        '<form id="fd-form" class="fd-form" novalidate>' +
        '<fieldset class="choice-list"><legend class="field-label">Record</legend>' +
        Object.keys(RECORD_TYPES)
          .map((k) => '<label><input type="radio" name="fd-type" value="' + k + '"' + (k === state.form.type ? " checked" : "") + "><span>" + RECORD_TYPES[k].label + "</span></label>")
          .join("") +
        "</fieldset>" +
        '<div class="field"><label for="fd-kind">Crime</label><select id="fd-kind" class="input">' +
        Object.keys(C.GROUPS)
          .map(
            (g) =>
              '<optgroup label="' + U.esc(C.GROUPS[g].label) + '">' +
              Object.keys(C.TYPES)
                .filter((k) => C.TYPES[k].group === g)
                .map((k) => '<option value="' + k + '"' + (k === state.form.kind ? " selected" : "") + ">" + U.esc(C.TYPES[k].label) + "</option>")
                .join("") +
              "</optgroup>"
          )
          .join("") +
        "</select></div>" +
        '<div class="field"><span class="field-label">Where</span><div class="fd-where" id="fd-where"></div>' +
        '<p class="hint-light">Click anywhere on the map, or click a purple ring to place it next to a recent Rida report.</p></div>' +
        '<div class="field"><label for="fd-when">When it happened</label><div class="row"><input type="datetime-local" id="fd-when" class="input fd-when" value="' + (state.form.when || localInput(Date.now())) + '"><button type="button" class="link" id="fd-now">Now</button></div></div>' +
        '<div class="field"><label for="fd-mo">Method (optional)</label><select id="fd-mo" class="input"><option value="">Not recorded</option>' +
        Object.keys(C.MO).map((k) => '<option value="' + k + '"' + (k === state.form.mo ? " selected" : "") + ">" + U.esc(C.MO[k]) + "</option>").join("") +
        "</select></div>" +
        '<label class="check"><input type="checkbox" id="fd-arrest"' + (state.form.arrest ? " checked" : "") + "><span>Arrest made (FIR only; it weakens the repeat effect)</span></label>" +
        '<div class="row"><button type="submit" class="btn btn-lamp">Lodge test record</button>' +
        '<button type="button" class="btn btn-quiet" id="fd-series">Lodge a series of 5</button></div>' +
        '<p class="hint-light">A series puts five records of the same kind and method within 150 m over the last 10 days, at about the same hour. That is how a Repeat-Pattern Cluster starts.</p>' +
        "</form>" +
        '<section id="fd-reaction" class="fd-reaction" aria-live="polite"></section>' +
        '<h3 class="section-title">Test records <span class="muted">(' + tests.length + ")</span></h3>" +
        '<label class="check"><input type="checkbox" id="fd-include"' + (on ? " checked" : "") + "><span>Count test records in the model (map, console, routes and briefing)</span></label>" +
        (tests.length
          ? '<ul class="fd-list">' +
            tests
              .map(
                (t) =>
                  "<li><span><strong>" + typeLabel(t) + "</strong> " + U.esc(C.TYPES[t.kind].label.toLowerCase()) + (t.series ? ' <span class="st-tag">series</span>' : "") +
                  '<span class="q-meta">' + U.fmtDateTime(t.ts) + (t.station ? ", " + U.esc(t.station) : "") + (t.firNo ? ", " + U.esc(t.firNo) : "") + "</span></span>" +
                  '<span class="row"><button class="link" data-react="' + U.esc(t.id) + '">Reaction</button><button class="link" data-del="' + U.esc(t.id) + '">Remove</button></span></li>'
              )
              .join("") +
            '</ul><button class="btn btn-small btn-quiet" id="fd-clear">Remove all test records</button>'
          : '<p class="empty">None yet.</p>');

      updateWhere();
      const form = U.$("#fd-form", body);
      const keep = () => {
        state.form = {
          type: form.querySelector('input[name="fd-type"]:checked').value,
          kind: U.$("#fd-kind", form).value,
          when: U.$("#fd-when", form).value,
          mo: U.$("#fd-mo", form).value,
          arrest: U.$("#fd-arrest", form).checked
        };
      };
      form.addEventListener("change", keep);
      form.addEventListener("input", keep);
      U.$("#fd-now", form).addEventListener("click", () => {
        U.$("#fd-when", form).value = localInput(Date.now());
        keep();
      });
      U.$("#fd-form", body).addEventListener("submit", (e) => {
        e.preventDefault();
        lodge(1);
      });
      U.$("#fd-series", body).addEventListener("click", () => lodge(5));
      U.$("#fd-include", body).addEventListener("change", (e) => {
        S.setIncludeTests(e.target.checked);
        U.toast(e.target.checked ? "Test records count in the model again." : "Test records are switched off. The model ignores them until you switch them back on.", "ok");
      });
      U.$$("[data-react]", body).forEach((b) =>
        b.addEventListener("click", () => {
          const t = S.getTestRecords().find((x) => x.id === b.dataset.react);
          if (!t) return;
          showReaction(t.series ? S.getTestRecords().filter((x) => x.series === t.series).map((x) => x.id) : [t.id]);
        })
      );
      U.$$("[data-del]", body).forEach((b) =>
        b.addEventListener("click", async () => {
          await S.removeTestRecord(b.dataset.del);
          if (state.selected && state.selected.includes(b.dataset.del)) clearReaction();
          U.toast("Test record removed. The model no longer counts it.", "ok");
        })
      );
      const clear = U.$("#fd-clear", body);
      if (clear)
        clear.addEventListener("click", async () => {
          await S.clearTestRecords();
          clearReaction();
          U.toast("All your test records were removed.", "ok");
        });
      renderReaction();
    }

    let firSeq = Number(localStorage.getItem("rida.v1.firseq") || 0);
    function nextFirNo() {
      firSeq++;
      try {
        localStorage.setItem("rida.v1.firseq", String(firSeq));
      } catch (e) {
        /* ignore */
      }
      return "TEST/" + new Date().getFullYear() + "/" + String(firSeq).padStart(4, "0");
    }

    async function lodge(n) {
      const form = U.$("#fd-form", body);
      if (!state.pos) return U.toast("Click the map to place the record first.", "warn");
      const typeKey = form.querySelector('input[name="fd-type"]:checked').value;
      const rt = RECORD_TYPES[typeKey];
      const kind = U.$("#fd-kind", form).value;
      const group = C.TYPES[kind].group;
      const when = new Date(U.$("#fd-when", form).value).getTime();
      if (!Number.isFinite(when)) return U.toast("Enter when it happened.", "warn");
      if (when > Date.now() + 5 * 60000) return U.toast("A test record can't be in the future.", "warn");
      if (when < Date.now() - 85 * DAY) return U.toast("Keep it within the last 85 days, the period the model uses.", "warn");
      let mo = U.$("#fd-mo", form).value || null;
      const arrest = rt.source === "fir" && U.$("#fd-arrest", form).checked;
      const lm = I.nearestLandmark(state.pos[0], state.pos[1]);
      const station = lm ? (lm.km < 1.2 ? "near " : "") + lm.name : "";
      const list = [];
      if (n === 1) {
        list.push({ source: rt.source, kind, lat: +state.pos[0].toFixed(6), lng: +state.pos[1].toFixed(6), ts: when, mo, arrest, station, firNo: rt.source === "fir" ? nextFirNo() : null, series: null });
      } else {
        // Five of the same kind and method within 150 m, over the last
        // 10 days, at about the same hour.
        if (!mo) mo = SERIES_MO[group];
        const series = U.uid("series");
        const hour = new Date(when).getHours() + new Date(when).getMinutes() / 60;
        [9, 7, 5, 3, 1].forEach((daysAgo, i) => {
          const a = (i / 5) * 2 * Math.PI + 0.4;
          const d = 40 + 22 * i;
          const p = U.offsetM(state.pos[0], state.pos[1], Math.cos(a) * d, Math.sin(a) * d);
          const day = new Date(Date.now() - daysAgo * DAY);
          day.setHours(0, 0, 0, 0);
          const ts = day.getTime() + (hour + (i % 2 ? 0.5 : -0.4)) * HOUR;
          list.push({ source: rt.source, kind, lat: +p[0].toFixed(6), lng: +p[1].toFixed(6), ts: Math.min(ts, Date.now()), mo, arrest: false, station, firNo: rt.source === "fir" ? nextFirNo() : null, series });
        });
      }
      const btns = U.$$("button", form);
      btns.forEach((b) => (b.disabled = true));
      try {
        if (!S.getIncludeTests()) S.setIncludeTests(true);
        const saved = list.length === 1 ? [await S.addTestRecord(list[0])] : await S.addTestRecords(list);
        U.toast(saved.length === 1 ? "Test " + typeLabel(saved[0]) + " lodged." : "A series of " + saved.length + " test records was lodged.", "ok");
        showReaction(saved.map((x) => x.id));
      } catch (err) {
        console.error(err);
        U.toast("The test record wasn't saved: " + (err.message || err), "warn");
      } finally {
        btns.forEach((b) => (b.disabled = false));
      }
    }

    // ---------- the reaction ----------
    function clearReaction() {
      state.selected = null;
      state.reaction = null;
      state.changed = [];
      renderReaction();
      drawMap();
    }

    let job = 0;
    function showReaction(ids) {
      state.selected = ids;
      state.busy = true;
      state.reaction = null;
      state.changed = [];
      renderReaction();
      drawMap();
      const my = ++job;
      // Let the page paint, then work out before-and-after for each shift.
      setTimeout(() => {
        if (my !== job) return;
        try {
          state.reaction = computeReaction(ids);
          state.changed = state.reaction ? state.reaction.ripple.cells : [];
        } catch (e) {
          console.error(e);
          state.reaction = { error: e.message || String(e) };
        }
        state.busy = false;
        if (state.reaction && state.reaction.recShift && state.reaction.recShift !== state.shift) {
          state.shift = state.reaction.recShift;
          mdl = App.getModel(state.shift);
          const sel = U.$("#fd-shift", root);
          if (sel) sel.value = state.shift;
        }
        renderReaction();
        drawMap();
        const el = U.$("#fd-reaction", body);
        if (el) el.scrollIntoView({ block: "start", behavior: "smooth" });
      }, 30);
    }

    function computeReaction(ids) {
      const t0 = performance.now();
      const tests = S.getTestRecords().filter((t) => ids.includes(t.id));
      if (!tests.length) return null;
      const lead = tests[tests.length - 1];
      const group = C.TYPES[lead.kind].group;
      const params = M.mergeParams(S.getParams());
      const now = Date.now();
      const exclude = new Set(ids);
      const withAll = S.getAllIncidents({ includeTests: true });
      const without = withAll.filter((r) => !exclude.has(r.id));
      const cell = h3.latLngToCell(lead.lat, lead.lng, M.RES);
      const recShift = App.shiftForHour(new Date(lead.ts).getHours()).id;

      const shifts = C.SHIFTS.map((s) => {
        const before = M.compute(without, { shiftId: s.id, params, now });
        const after = M.compute(withAll, { shiftId: s.id, params, now });
        const vb = M.riskAt(before, lead.lat, lead.lng);
        const va = M.riskAt(after, lead.lat, lead.lng);
        return { shift: s, before, after, pb: vb.P[group] || 0, pa: va.P[group] || 0, lb: vb.level, la: va.level };
      });
      const main = shifts.find((x) => x.shift.id === recShift);

      // Linking, from the record's own shift model.
      const recs = main.after.records.filter((r) => exclude.has(r.id));
      const links = [];
      recs.forEach((r) => {
        if (!r.event) return;
        r.event.members.forEach((m) => {
          if (m.id !== r.id && !exclude.has(m.id) && !links.some((x) => x.id === m.id)) links.push(m);
        });
      });

      // Ripple: cells near the new records whose risk went up, judged
      // against the old thresholds so a level change means the cell itself
      // changed. Cells further away move only slightly, because the city's
      // hour-of-day pattern for this crime shifts a little; they are counted
      // separately.
      const reach = Math.max(3 * params.types[lead.kind].sigmaM, 600) + 250;
      const ripple = [];
      let elsewhere = 0;
      main.after.cells.forEach((va, c) => {
        const vb = main.before.cells.get(c);
        const hb = vb ? vb.harm : main.before.floorHarm;
        if (va.harm <= hb * 1.03 + 1e-6) return;
        const p = M.cellLatLng(c);
        if (!tests.some((t) => U.distM(t.lat, t.lng, p[0], p[1]) <= reach)) {
          elsewhere++;
          return;
        }
        const lb = vb ? vb.level : 0;
        const la = M.levelFor(va.harm, main.before.thresholds);
        ripple.push({ cell: c, hb, ha: va.harm, lb, la, up: la > lb });
      });
      ripple.sort((a, b) => b.ha - b.hb - (a.ha - a.hb));
      const farthest = ripple.reduce((m, x) => {
        const p = M.cellLatLng(x.cell);
        return Math.max(m, U.distM(lead.lat, lead.lng, p[0], p[1]));
      }, 0);

      // Clusters: new, changed or gone.
      const bmap = new Map(main.before.clusters.map((c) => [c.id, c]));
      const amap = new Map(main.after.clusters.map((c) => [c.id, c]));
      const touched = new Set();
      main.after.clusters.forEach((c) => {
        if (c.cells.includes(cell) || tests.some((t) => c.cells.includes(h3.latLngToCell(t.lat, t.lng, M.RES)))) touched.add(c.id);
      });
      const clusterChanges = [];
      main.after.clusters.forEach((c) => {
        const b = bmap.get(c.id);
        if (!b) {
          if (touched.has(c.id)) clusterChanges.push({ kind: "new", a: c });
          return;
        }
        if (touched.has(c.id) || b.recentCount !== c.recentCount || b.rank !== c.rank)
          if (touched.has(c.id) || Math.abs(b.rank - c.rank) >= 1) clusterChanges.push({ kind: "changed", a: c, b });
      });
      main.before.clusters.forEach((b) => {
        if (!amap.has(b.id)) clusterChanges.push({ kind: "gone", b });
      });

      // How the repeat effect of one record fades at its own cell.
      const tp = params.types[lead.kind];
      const gp = params.groups[group];
      const tauH = tp.tauDays * 24;
      const k = Math.max(1, Math.ceil((3 * tp.sigmaM) / 348));
      const ring = M.disk(cell, k);
      let z = 0;
      let wOwn = 0;
      ring.forEach((c) => {
        const p = M.cellLatLng(c);
        const d = U.distM(lead.lat, lead.lng, p[0], p[1]);
        const w = Math.exp(-(d * d) / (2 * tp.sigmaM * tp.sigmaM));
        z += w;
        if (c === cell) wOwn = w;
      });
      const rec = recs.find((r) => r.id === lead.id) || recs[0];
      const q = rec ? rec.q : 1;
      const damp = lead.arrest ? 1 - params.arrestDamping : 1;
      const decay = [];
      for (let d = 0; d <= 30; d++) {
        const dtH = Math.max(0, (now - lead.ts) / HOUR) + d * 24;
        const perHour = gp.alpha * q * (Math.LN2 / tauH) * Math.pow(2, -dtH / tauH) * damp * (wOwn / z);
        decay.push({ day: d, extra: 1 - Math.exp(-6 * perHour) });
      }

      return {
        tests,
        lead,
        group,
        cell,
        recShift,
        shifts,
        links,
        event: rec ? rec.event : null,
        q,
        ripple: { cells: ripple, up: ripple.filter((x) => x.up), farthest, elsewhere },
        clusterChanges,
        decay,
        tauDays: tp.tauDays,
        ms: Math.round(performance.now() - t0)
      };
    }

    function pctChange(a, b) {
      return U.pct(a, 1) + " → " + U.pct(b, 1);
    }

    function decaySVG(points, tau) {
      const w = 380;
      const h = 130;
      const padL = 40;
      const padB = 24;
      const padT = 12;
      const max = Math.max(1e-6, ...points.map((p) => p.extra));
      const X = (d) => padL + (d / 30) * (w - padL - 12);
      const Y = (v) => padT + (1 - v / max) * (h - padT - padB);
      const line = points.map((p, i) => (i ? "L" : "M") + X(p.day).toFixed(1) + " " + Y(p.extra).toFixed(1)).join("");
      const area = line + "L" + X(30).toFixed(1) + " " + Y(0).toFixed(1) + "L" + X(0).toFixed(1) + " " + Y(0).toFixed(1) + "Z";
      let s = '<svg class="mini-chart" viewBox="0 0 ' + w + " " + h + '" role="img" aria-label="Extra chance per shift from this record over the next 30 days" font-family="Mukta, system-ui, sans-serif">';
      [0, 0.5, 1].forEach((f) => {
        const y = Y(max * f);
        s += '<line x1="' + padL + '" x2="' + (w - 12) + '" y1="' + y.toFixed(1) + '" y2="' + y.toFixed(1) + '" stroke="#e3e7ef"/>';
        s += '<text x="' + (padL - 6) + '" y="' + (y + 4).toFixed(1) + '" text-anchor="end" font-size="11" fill="#5b6478">' + U.pct(max * f, max < 0.01 ? 2 : 1) + "</text>";
      });
      s += '<path d="' + area + '" fill="#e8a33d" fill-opacity="0.18"/><path d="' + line + '" fill="none" stroke="#c77f12" stroke-width="2.2"/>';
      [0, 7, 14, 21, 28].forEach((d) => {
        s += '<text x="' + X(d).toFixed(1) + '" y="' + (h - 6) + '" text-anchor="middle" font-size="11" fill="#5b6478">' + (d ? "day " + d : "today") + "</text>";
      });
      if (tau <= 30) {
        s += '<line x1="' + X(tau).toFixed(1) + '" x2="' + X(tau).toFixed(1) + '" y1="' + padT + '" y2="' + (h - padB) + '" stroke="#14213d" stroke-dasharray="3 3"/>';
        s += '<text x="' + (X(tau) + 4).toFixed(1) + '" y="' + (padT + 10) + '" font-size="11" fill="#14213d">half-life ' + tau + " days</text>";
      }
      return s + "</svg>";
    }

    function renderReaction() {
      const el = U.$("#fd-reaction", body);
      if (!el) return;
      if (state.busy) {
        el.innerHTML = '<div class="notice-light"><span class="spinner dark" aria-hidden="true"></span>Working out the model before and after, for all four shifts…</div>';
        return;
      }
      const rx = state.reaction;
      if (!rx) {
        el.innerHTML = "";
        return;
      }
      if (rx.error) {
        el.innerHTML = '<div class="notice-light">Couldn\'t work out the reaction: ' + U.esc(rx.error) + "</div>";
        return;
      }
      const t = rx.lead;
      const tl = C.TYPES[t.kind].label;
      const n = rx.tests.length;
      const groupWord = rx.group === "harassment" ? "harassment" : rx.group === "street" ? "street crime" : "violent crime";
      const main = rx.shifts.find((x) => x.shift.id === rx.recShift);
      let html = '<h3 class="section-title">How the system reacted</h3>';
      html +=
        '<p class="lede-small">' + (n > 1 ? "A series of " + n + " test " + typeLabel(t) + " records" : "Test " + typeLabel(t)) + ": " + U.esc(tl.toLowerCase()) + ", " + U.esc(t.station || "") +
        ", " + U.fmtDateTime(t.ts) + ".</p>";

      // 1. Linking
      html += '<div class="rx-step"><span class="rx-n">1</span><div><strong>Linking.</strong> ';
      if (rx.links.length) {
        const apps = rx.links.filter((r) => r.source === "app");
        const pol = rx.links.filter((r) => r.source !== "app");
        html +=
          "Joined " + rx.links.length + " record" + (rx.links.length > 1 ? "s" : "") + " already on file (" +
          [apps.length ? apps.length + " Rida report" + (apps.length > 1 ? "s" : "") : "", pol.length ? pol.length + " police record" + (pol.length > 1 ? "s" : "") : ""].filter(Boolean).join(", ") +
          ") into one incident, so it counts once, with trust " + (rx.event ? rx.event.q.toFixed(2) : "1.00") + ".";
        if (apps.length) html += " The Rida report is now <strong>linked automatically</strong> to the police record, so the two count as one incident.";
      } else html += "No Rida report or call fits the linking rules (same crime group, close in place and time), so it stands as a new incident.";
      html += "</div></div>";

      // 2. The cell, by shift
      html +=
        '<div class="rx-step"><span class="rx-n">2</span><div><strong>Its ~200 m cell.</strong> Chance of at least one ' + groupWord + " incident during each shift, before and after:" +
        '<table class="param-table rx-table"><thead><tr><th>Shift</th><th class="num">Chance</th><th>Risk level</th></tr></thead><tbody>' +
        rx.shifts
          .map(
            (x) =>
              "<tr" + (x.shift.id === rx.recShift ? ' class="is-own"' : "") + "><td>" + U.esc(x.shift.label.replace(/ \(.*\)$/, "")) + (x.shift.id === rx.recShift ? " (when it happened)" : "") +
              '</td><td class="num">' + pctChange(x.pb, x.pa) + "</td><td>" +
              (x.la !== x.lb ? "<strong>" + M.LEVEL_NAMES[x.lb] + " → " + M.LEVEL_NAMES[x.la] + "</strong>" : M.LEVEL_NAMES[x.la] + ", unchanged") + "</td></tr>"
          )
          .join("") +
        "</tbody></table>" +
        (rx.shifts.some((x) => x.la >= 2)
          ? '<p class="muted">Safest-route settings now steer walkers, cyclists and drivers around this cell in the shifts where it is High or Very high.</p>'
          : '<p class="muted">The cell is still below High, so routes may pass through it. A single record rarely moves a busy cell much; a series does.</p>') +
        '<p class="muted">Levels compare cells across the city for that shift (High is the top 7%, Very high the top 2%), so in a quiet shift a small chance can still rank High. One lone Rida report can only raise a cell to Elevated; more reports at the same place raise it further.</p>' +
        "</div></div>";

      // 3. Ripple
      const up = rx.ripple.up;
      const ups = {};
      up.forEach((x) => (ups[x.la] = (ups[x.la] || 0) + 1));
      html +=
        '<div class="rx-step"><span class="rx-n">3</span><div><strong>The ripple.</strong> ' +
        (rx.ripple.cells.length
          ? rx.ripple.cells.length + " cells now carry more risk in the " + U.esc(main.shift.label.replace(/ \(.*\)$/, "").toLowerCase()) + " shift, up to " + U.fmtInt(Math.round(rx.ripple.farthest / 50) * 50) + " m away (the repeat effect spreads with a width of " + main.after.params.types[t.kind].sigmaM + " m). " +
            (up.length
              ? up.length + " moved up a level: " + Object.keys(ups).sort().reverse().map((lv) => ups[lv] + " to " + M.LEVEL_NAMES[lv]).join(", ") + ". They are outlined on the map."
              : "None moved up a level, judged against the thresholds before the record.")
          : "No cell nearby changed noticeably.") +
        (rx.ripple.elsewhere
          ? ' <span class="muted">' + rx.ripple.elsewhere + " cells elsewhere rose slightly, because the city-wide time-of-day pattern for " + U.esc(groupWord) + " shifted a little.</span>"
          : "") +
        "</div></div>";

      // 4. Clusters
      html += '<div class="rx-step"><span class="rx-n">4</span><div><strong>Repeat-Pattern Clusters.</strong> ';
      const cc = rx.clusterChanges.filter((c) => c.kind !== "changed" || c.a.recentCount !== c.b.recentCount || c.a.rank !== c.b.rank || c.a.status !== c.b.status);
      if (cc.length) {
        html +=
          "<ul class=\"rx-list\">" +
          cc
            .slice(0, 6)
            .map((c) => {
              if (c.kind === "new")
                return "<li><strong>New: " + c.a.id + "</strong>, " + U.esc(I.mainCrime(c.a).toLowerCase()) + ", " + c.a.recentCount + " incidents in 28 days, " + c.a.status.toLowerCase() + ", ranked " + c.a.rank + " of " + main.after.clusters.length + ".</li>";
              if (c.kind === "gone") return "<li>" + c.b.id + " no longer meets the cluster rules.</li>";
              const bits = [];
              if (c.a.recentCount !== c.b.recentCount) bits.push("incidents " + c.b.recentCount + " → " + c.a.recentCount);
              if (c.a.confidence !== c.b.confidence) bits.push("confidence " + c.b.confidence + " → " + c.a.confidence);
              if (c.a.status !== c.b.status) bits.push(c.b.status.toLowerCase() + " → " + c.a.status.toLowerCase());
              if (c.a.rank !== c.b.rank) bits.push("priority rank " + c.b.rank + " → " + c.a.rank);
              return "<li><strong>" + c.a.id + "</strong> (" + U.esc(I.mainCrime(c.a).toLowerCase()) + "): " + U.esc(bits.join(", ") || "updated") + ".</li>";
            })
            .join("") +
          "</ul>";
      } else
        html +=
          "No cluster formed or changed. A cluster needs at least " + main.after.params.minClusterIncidents + " credible incidents in 28 days in a statistically unusual concentration" +
          (n === 1 ? ": try “Lodge a series of 5”." : ".");
      html += "</div></div>";

      // 5. Decay
      const first = rx.decay[0].extra;
      html +=
        '<div class="rx-step"><span class="rx-n">5</span><div><strong>How long it lasts.</strong> The repeat effect of ' + (n > 1 ? "the latest record" : "this record") + " adds " + U.pct(first, 2) +
        " to its cell's chance per shift today and halves every " + rx.tauDays + " days. The 90-day background keeps a smaller, steadier share." + decaySVG(rx.decay, rx.tauDays) + "</div></div>";

      html +=
        '<div class="row"><button class="btn btn-small" id="rx-console">See it in the police console</button><button class="btn btn-small btn-quiet" id="rx-brief">Open the weekly briefing</button></div>' +
        '<p class="muted">Worked out in ' + rx.ms + " ms from 8 model runs (4 shifts, before and after).</p>";
      el.innerHTML = html;
      U.$("#rx-console", el).addEventListener("click", () => App.go("#/police"));
      U.$("#rx-brief", el).addEventListener("click", () => App.go("#/police/report?shift=" + rx.recShift));
    }

    // ---------- controls ----------
    U.$("#fd-shift", root).addEventListener("change", (e) => {
      state.shift = e.target.value;
      mdl = App.getModel(state.shift);
      drawMap();
    });
    U.$("#fd-console", root).addEventListener("click", () => App.go("#/police"));
    U.$("#fd-switch", root).addEventListener("click", () => {
      S.clearSession();
      App.go("#/");
    });

    renderSide();
    drawMap();
    setTimeout(() => {
      map.invalidateSize();
      map.setView(window.RIDA_CONFIG.center, 13);
    }, 50);

    return {
      refresh() {
        mdl = App.getModel(state.shift);
        const st = body.scrollTop;
        renderSide();
        drawMap();
        body.scrollTop = st;
      },
      destroy() {
        RM.removeMap(map);
      }
    };
  }

  window.RidaFirDesk = { mount };
})();
