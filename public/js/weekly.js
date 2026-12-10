/*
 * Rida: weekly summary for the police console (test build).
 *
 * One plain page that can be printed or saved as PDF:
 *   1. The week in four numbers.
 *   2. The places that need attention, each with what to do.
 *   3. What kinds of incidents, and at what time of day.
 * Nothing predictive is on the page unless "Include predictions" is ticked.
 * Reports are counted as they arrive. Nobody confirms them.
 */
(function () {
  "use strict";
  const U = window.RidaUtil;
  const S = window.RidaStore;
  const C = window.RidaCatalog;
  const M = window.RidaModel;
  const I = window.RidaInsights;
  const SR = window.RidaSeries;

  const DAY = 86400000;
  const TOP = 5;
  const PLAIN_STATUS = { Escalating: "Getting worse", Persistent: "Keeps happening", Emerging: "New and growing" };
  const GROUP_WORD = { harassment: "Harassment", street: "Street crime", violent: "Violent crime" };

  const CSS = [
    '.weekly{max-width:820px;margin:0 auto;background:#fff;color:#1d2433;padding:40px 48px;box-shadow:0 10px 40px rgba(20,33,61,.12);font-family:"Mukta",system-ui,-apple-system,"Segoe UI",Roboto,sans-serif;font-size:15px}',
    ".weekly h1{font-size:28px;line-height:1.2;margin:2px 0 0;color:#14213d}",
    ".weekly h2{font-size:18px;margin:30px 0 10px;padding-bottom:6px;border-bottom:2px solid #14213d;color:#14213d}",
    ".weekly p{margin:6px 0;line-height:1.55}",
    ".weekly .kicker{color:#5b6478;font-weight:600;margin:0}",
    ".weekly .meta{color:#5b6478}",
    ".weekly .stamp{display:inline-block;border:2px solid #c2413b;color:#c2413b;font-weight:800;padding:3px 10px;border-radius:4px;margin:12px 8px 0 0;font-size:13px}",
    ".weekly .stamp.test{border-color:#14213d;color:#14213d}",
    ".weekly .tiles{display:grid;grid-template-columns:repeat(4,1fr);gap:10px;margin:10px 0}",
    ".weekly .tiles>div{border:1px solid #d7dce6;border-top:3px solid #14213d;padding:10px 12px}",
    ".weekly .tiles .n{display:block;font-size:30px;font-weight:700;color:#14213d;line-height:1.15}",
    ".weekly .tiles .l{display:block;font-size:13.5px;font-weight:700;margin-top:2px}",
    ".weekly .tiles .s{display:block;font-size:12.5px;color:#5b6478;margin-top:2px;line-height:1.35}",
    ".weekly .place{border:1px solid #d7dce6;margin:10px 0;padding:10px 14px;break-inside:avoid;page-break-inside:avoid}",
    ".weekly .place h3{margin:0 0 4px;font-size:16px;color:#14213d;display:flex;gap:10px;align-items:baseline;flex-wrap:wrap}",
    ".weekly .place .rk{display:inline-grid;place-items:center;width:24px;height:24px;border-radius:50%;background:#14213d;color:#fff;font-size:13px;font-weight:800}",
    ".weekly .tag{font-size:12px;font-weight:700;padding:0 8px;border-radius:999px;border:1px solid currentColor}",
    ".weekly .tag.escalating{color:#c2413b}.weekly .tag.persistent{color:#8a5a10}.weekly .tag.emerging{color:#2f5597}",
    ".weekly .do{background:#f5f7fb;border-left:4px solid #c77f12;padding:6px 10px;margin-top:8px}",
    ".weekly .bars{display:grid;gap:6px;margin:8px 0}",
    ".weekly .bar{display:grid;grid-template-columns:170px 1fr 48px;gap:10px;align-items:center;font-size:14px}",
    ".weekly .bar .track{height:14px;background:#e9edf4;border-radius:7px;overflow:hidden}",
    ".weekly .bar .track i{display:block;height:100%;background:#14213d}",
    ".weekly .bar .v{text-align:right;font-variant-numeric:tabular-nums;font-weight:700}",
    ".weekly .predict{border:2px dashed #6a3fb5;padding:4px 16px 12px;margin-top:26px;border-radius:6px}",
    ".weekly .predict h2{border-bottom-color:#6a3fb5;color:#4b2a8a;margin-top:12px}",
    ".weekly .predict .flag{display:inline-block;background:#6a3fb5;color:#fff;font-size:12px;font-weight:800;padding:2px 10px;border-radius:999px}",
    ".weekly .footer-note{margin-top:28px;font-size:12px;color:#5b6478;border-top:1px solid #d7dce6;padding-top:10px}",
    ".weekly .empty{color:#5b6478}",
    ".weekly-opt{display:inline-flex;align-items:center;gap:8px;font-size:14px;font-weight:600;background:#fff;border:1px solid #d7dce6;border-radius:8px;padding:7px 12px}",
    ".weekly-opt input{width:18px;height:18px}",
    "@media screen and (max-width:720px){.weekly{padding:24px 18px}.weekly .tiles{grid-template-columns:repeat(2,1fr)}.weekly .bar{grid-template-columns:110px 1fr 40px}}",
    "@page{size:A4;margin:12mm 11mm}",
    "@media print{.weekly{box-shadow:none;padding:0;max-width:none;font-size:12px}.weekly h1{font-size:22px}.weekly h2{font-size:15px;margin:16px 0 6px;break-after:avoid}.weekly .tiles .n{font-size:22px}}"
  ].join("\n");

  function ensureCss() {
    if (document.getElementById("rida-weekly-css")) return;
    const st = document.createElement("style");
    st.id = "rida-weekly-css";
    st.textContent = CSS;
    document.head.appendChild(st);
  }

  const dayMonth = (ms) => new Date(ms).toLocaleDateString("en-IN", { day: "numeric", month: "short" });
  const shiftWord = (shift) => shift.label.replace(/ \(.*\)$/, "").toLowerCase();
  const cap1 = (t) => (t ? t.charAt(0).toUpperCase() + t.slice(1) : t);

  function change(now, before) {
    if (!before) return now ? "none the week before" : "same as the week before";
    const d = Math.round(((now - before) / before) * 100);
    if (d === 0) return "same as the week before";
    return (d > 0 ? "up " : "down ") + Math.abs(d) + "% on the week before";
  }

  function tile(n, label, sub) {
    return '<div><span class="n">' + U.fmtInt(n) + '</span><span class="l">' + label + "</span>" + (sub ? '<span class="s">' + sub + "</span>" : "") + "</div>";
  }

  function bars(rows, max) {
    const m = Math.max(1, max || Math.max.apply(null, rows.map((r) => r.v)));
    return (
      '<div class="bars">' +
      rows.map((r) => '<div class="bar"><span>' + U.esc(r.label) + '</span><span class="track"><i style="width:' + Math.round((r.v / m) * 100) + '%"></i></span><span class="v">' + U.fmtInt(r.v) + "</span></div>").join("") +
      "</div>"
    );
  }

  function build(mdl, opts) {
    const alerts = S.getAlerts();
    const sum = I.summary(mdl, alerts);
    const w7 = mdl.now - 7 * DAY;
    const incidents = mdl.incidents.filter((e) => e.q > 0 && e.ts >= w7);
    const byShift = C.SHIFTS.map((s) => ({
      label: s.label,
      v: incidents.filter((e) => s.hours.indexOf(new Date(e.ts).getHours()) >= 0).length
    }));
    const byType = Object.keys(sum.last7.byType)
      .map((k) => ({ label: C.TYPES[k] ? C.TYPES[k].label : k, v: sum.last7.byType[k].total }))
      .sort((a, b) => b.v - a.v)
      .slice(0, 6);
    const byGroup = ["street", "harassment", "violent"].map((g) => ({ label: GROUP_WORD[g], v: sum.last7.byGroup[g] }));
    return { mdl, sum, top: mdl.clusters.slice(0, TOP), byShift, byType, byGroup, generated: Date.now(), from: w7, to: mdl.now, predict: !!opts.predict };
  }

  function placeCard(cl, i, withChance) {
    const k = M.HORIZONS.indexOf(72);
    const chance = withChance && cl.fc && cl.fc[k] ? I.chanceLabel(cl.fc[k].P) : null;
    return (
      '<div class="place"><h3><span class="rk">' + (i + 1) + "</span>" + U.esc(cap1(I.nearLabel(cl) || cl.id)) +
      ' <span class="tag ' + cl.status.toLowerCase() + '">' + U.esc(PLAIN_STATUS[cl.status] || cl.status) + "</span></h3>" +
      "<p>" + cl.recentCount + " reports in the last 4 weeks, mostly " + U.esc(I.mainCrime(cl).toLowerCase()) + ", usually between " + U.esc(I.peakLabel(cl)) + "." +
      (chance ? " Chance of at least one more in the next 72 hours: <strong>" + U.esc(chance) + "</strong>." : "") + "</p>" +
      '<p class="do"><strong>What to do:</strong> ' + U.esc(cl.action) + "</p></div>"
    );
  }

  function docHTML(d) {
    const s = d.sum;
    const mdl = d.mdl;
    const hot = s.clusters.Escalating;
    let html =
      '<p class="kicker">Rida test build, ' + U.esc(C.CITY.area) + "</p>" +
      "<h1>Weekly summary</h1>" +
      '<p class="meta">' + dayMonth(d.from) + " to " + U.fmtDate(d.to) + ". Patrol advice is for the " + U.esc(shiftWord(mdl.shift)) + " shift. Made " + U.fmtDateTime(d.generated) + ".</p>" +
      '<p><span class="stamp">' + (S.getUseImports() ? "Made from an uploaded file. Prototype: check it before any operational use." : "Synthetic test data. Not for operational use.") + "</span>" +
      (s.tests ? '<span class="stamp test">Includes ' + s.tests + " FIR test desk record" + (s.tests > 1 ? "s" : "") + "</span>" : "") + "</p>" +
      "<h2>1. The week in numbers</h2>" +
      '<div class="tiles">' +
      tile(s.last7.incidents, "Incidents", change(s.last7.incidents, s.prev7.incidents)) +
      (S.getUseImports() ? tile(s.last7.import + s.last7.fir + s.last7.call112, "Reports in the file", "last 7 days") : tile(s.last7.app, "Reports from the public", s.repeats7 ? s.repeats7 + " were seen again nearby" : "none seen again nearby yet")) +
      tile(s.clusters.total, "Problem spots", hot ? hot + " getting worse" : "none getting worse") +
      tile(s.alerts7.total, "Ride alerts", s.alerts7.escalated ? s.alerts7.escalated + " not answered" : "none unanswered") +
      "</div>" +
      '<p class="meta">Incidents are counted once even if an FIR, a Dial 112 call and a Rida report all describe the same event. Reports from the public are counted as they arrive; when more reports come in at the same place, that place moves up.</p>' +
      "<h2>2. Where to send patrols</h2>" +
      (d.top.length ? d.top.map((cl, i) => placeCard(cl, i, false)).join("") : '<p class="empty">No place has had repeat reports in the last 4 weeks.</p>') +
      "<h2>3. What happened, and when</h2>" +
      "<p><strong>By kind of incident, last 7 days</strong></p>" + bars(d.byGroup) +
      (d.byType.length ? "<p><strong>Most common</strong></p>" + bars(d.byType) : "") +
      "<p><strong>By time of day, last 7 days</strong></p>" + bars(d.byShift);
    if (d.predict) {
      const k = M.HORIZONS.indexOf(72);
      const f = mdl.forecast[k];
      const ranked = mdl.clusters.slice().sort((a, b) => b.fc[k].P - a.fc[k].P).slice(0, 3);
      const sr = SR.detect(mdl);
      html +=
        '<div class="predict"><h2>4. What may happen next <span class="flag">Estimate</span></h2>' +
        "<p>Worked out from past reports. It can be wrong. Use it to decide where to look, not as a fact.</p>" +
        "<p>In the next 72 hours, about <strong>" + U.fmtInt(f.total.all) + " incidents</strong> may happen across " + U.esc(C.CITY.name) +
        " (street crime " + U.fmtInt(f.total.street) + ", harassment " + U.fmtInt(f.total.harassment) + ").</p>" +
        "<p><strong>Problem spots most likely to see more</strong></p>" +
        ranked.map((cl, i) => placeCard(cl, i, true)).join("") +
        (sr.moving.length
          ? "<p><strong>Patterns that are moving</strong></p>" +
            sr.moving
              .map((m) => {
                const a = (m.areas || [])[0];
                return "<p>" + U.esc(m.id) + " is moving " + U.esc(m.dir.dir) + ", about " + (m.moveM / 1000).toFixed(1) + " km so far, from " + U.esc(SR.whereLabel(m.first)) + " to " + U.esc(SR.whereLabel(m.current)) + "." + (a ? " Most likely next: " + U.esc(a.where) + "." : "") + "</p>";
              })
              .join("")
          : "<p>No moving pattern found.</p>") +
        "</div>";
    }
    html +=
      '<p class="footer-note">Made from ' + (S.getUseImports() ? "the reports in the uploaded file" : "synthetic test data and any test reports in this browser") + ". Reports are taken in as they arrive and are not confirmed one by one. The page describes places and patterns, never people. " +
      (d.predict ? "Section 4 is a forecast. " : "This page has no forecast. ") + "Real accuracy has to be measured on real records during a pilot.</p>";
    return html;
  }

  function placesCSV(d) {
    const rows = [["Rank", "Place", "Status", "Reports in 4 weeks", "Main kind", "Usually between", "What to do"]];
    d.mdl.clusters.forEach((cl) =>
      rows.push([cl.rank, cap1(I.nearLabel(cl) || cl.id), PLAIN_STATUS[cl.status] || cl.status, cl.recentCount, I.mainCrime(cl), I.peakLabel(cl), cl.action])
    );
    return U.csv(rows);
  }

  function mount(root) {
    const App = window.RidaApp;
    ensureCss();
    const q = new URLSearchParams(location.hash.split("?")[1] || "");
    const state = {
      shift: C.SHIFTS.some((s) => s.id === q.get("shift")) ? q.get("shift") : App.shiftForHour(new Date().getHours()).id,
      predict: false
    };
    root.innerHTML =
      '<div class="report-wrap">' +
      '<div class="report-bar">' +
      '<button class="btn btn-quiet" id="w-back">Back to console</button>' +
      '<label class="shift-pick-light">Shift <select id="w-shift" class="input">' +
      C.SHIFTS.map((s) => '<option value="' + s.id + '"' + (s.id === state.shift ? " selected" : "") + ">" + U.esc(s.label) + "</option>").join("") +
      "</select></label>" +
      '<label class="weekly-opt"><input type="checkbox" id="w-predict"> Include predictions</label>' +
      '<span class="spacer"></span>' +
      '<button class="btn btn-quiet" id="w-csv">Download places (.csv)</button>' +
      '<button class="btn btn-lamp" id="w-print">Print or save as PDF</button>' +
      "</div>" +
      '<article class="weekly" id="weekly-doc" aria-label="Weekly summary"></article></div>';
    const doc = U.$("#weekly-doc", root);
    let data = null;
    function render() {
      data = build(App.getModel(state.shift), { predict: state.predict });
      doc.innerHTML = docHTML(data);
    }
    U.$("#w-back", root).addEventListener("click", () => App.go("#/police"));
    U.$("#w-shift", root).addEventListener("change", (e) => {
      state.shift = e.target.value;
      render();
    });
    U.$("#w-predict", root).addEventListener("change", (e) => {
      state.predict = e.target.checked;
      render();
    });
    U.$("#w-print", root).addEventListener("click", () => window.print());
    U.$("#w-csv", root).addEventListener("click", () => U.download("rida-weekly-places-" + state.shift + ".csv", placesCSV(data), "text/csv"));
    render();
    window.scrollTo(0, 0);
    return { refresh: render, destroy() {} };
  }

  window.RidaWeekly = { mount, build, docHTML };
})();
