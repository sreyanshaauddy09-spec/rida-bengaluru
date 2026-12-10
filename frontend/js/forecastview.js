/*
 * Rida: the "What may happen next" view for the police console.
 *
 * It does not change the forecast. It takes the numbers the risk model
 * already produces and explains them in plain words:
 *
 *   - which prediction is the most likely, and how likely
 *   - the other predictions, ranked
 *   - for each one, every factor that moves it up or down, in expected
 *     incidents, so the factors add up to the forecast shown
 *   - the factors the forecast does NOT know about yet
 *
 * How a forecast is split into factors (per ~200 m cell, per crime group g,
 * over the next H hours; all values are expected incidents):
 *
 *   usual pattern   = base(g) x H
 *   time of day     = base(g) x (profAhead(g) - H)
 *   surroundings    = base(g) x profAhead(g) x (envMult(g) - 1)
 *   recent nearby   = what is left of the model's number (the repeat effect)
 *   --------------------------------------------------------------------
 *   model estimate  = sum of the four, equal to the model's own figure
 *
 * For a problem spot, the shown forecast is the model's estimate scaled to
 * the spot's own recent weekly rate (model.js explains why). The scaling is
 * shown as its own line, "pace of the last 3 weeks", so the lines still add
 * up to the final number.
 */
(function () {
  "use strict";
  const U = window.RidaUtil;
  const C = window.RidaCatalog;
  const I = window.RidaInsights;
  const GROUP_KEYS = Object.keys(C.GROUPS);
  const GROUP_LABELS = { harassment: "Harassment", street: "Street crime", violent: "Violent crime" };
  const ENV_LABEL = {
    dark: "Poorly lit streets",
    liquor: "A bar or liquor shop close by",
    transit: "A bus stop or station close by",
    cctv: "CCTV cover",
    policePost: "A police post close by"
  };
  const MINUS = "−";

  const fmtE = (x) => (Math.abs(x) >= 10 ? String(Math.round(x)) : Math.abs(x) >= 1 ? x.toFixed(1) : x.toFixed(2));
  const fmtSigned = (x) => (Math.abs(x) < 0.005 ? "0.00" : (x < 0 ? MINUS : "+") + fmtE(Math.abs(x)));
  const esc = U.esc;
  const chance = (e) => 1 - Math.exp(-Math.max(0, e));

  // ---------- numbers ----------
  function splitCells(mdl, cellIds, k) {
    const H = mdl.horizons[k];
    const out = { H, usual: 0, tod: 0, env: 0, recent: 0, model: 0, n: 0, envEffect: {}, byGroup: {} };
    const envKeys = Object.keys(C.ENV_BETA);
    envKeys.forEach((key) => (out.envEffect[key] = 0));
    GROUP_KEYS.forEach((g) => (out.byGroup[g] = 0));
    cellIds.forEach((c) => {
      const v = mdl.cells.get(c);
      if (!v) return;
      out.n++;
      envKeys.forEach((key) => (out.envEffect[key] += Math.exp(C.ENV_BETA[key] * v.env.x[key]) - 1));
      GROUP_KEYS.forEach((g) => {
        const p = v.parts[g];
        const pa = mdl.profAhead[g][k];
        const e = v.fc[k][g];
        out.usual += p.base * H;
        out.tod += p.base * (pa - H);
        out.env += p.base * pa * (p.envMult - 1);
        out.recent += e - p.base * p.envMult * pa;
        out.model += e;
        out.byGroup[g] += e;
      });
    });
    envKeys.forEach((key) => (out.envEffect[key] = out.n ? out.envEffect[key] / out.n : 0));
    return out;
  }

  // The likely kinds of crime for a spot, from its recent mix of reports.
  function crimeMix(cl, k) {
    const rows = [];
    GROUP_KEYS.forEach((g) => {
      const Eg = (cl.fc[k].byGroup || {})[g] || 0;
      if (Eg <= 0) return;
      const kinds = Object.keys(cl.typeCounts || {}).filter((t) => C.TYPES[t] && C.TYPES[t].group === g);
      const tot = kinds.reduce((a, t) => a + cl.typeCounts[t], 0);
      if (tot) kinds.forEach((t) => rows.push({ label: C.TYPES[t].label, E: (Eg * cl.typeCounts[t]) / tot }));
      else rows.push({ label: "Other " + GROUP_LABELS[g].toLowerCase(), E: Eg });
    });
    rows.forEach((r) => (r.P = chance(r.E)));
    rows.sort((a, b) => b.P - a.P);
    return rows.filter((r) => r.P >= 0.01).slice(0, 4);
  }

  // ---------- explain a problem spot ----------
  function explainSpot(mdl, cl, k) {
    const f = cl.fc[k];
    const s = splitCells(mdl, cl.cells, k);
    // The pace line is the gap between the model's own estimate and the
    // forecast shown, so the five lines add up to the forecast exactly.
    const pace = f.E - s.model;
    return {
      kind: "spot",
      H: s.H,
      E: f.E,
      P: f.P,
      split: s,
      lines: [
        { key: "usual", value: s.usual },
        { key: "tod", value: s.tod },
        { key: "env", value: s.env },
        { key: "recent", value: s.recent },
        { key: "pace", value: pace }
      ],
      model: s.model,
      mix: crimeMix(cl, k),
      cl
    };
  }

  // ---------- explain a single watch cell ----------
  function explainCell(mdl, v, k) {
    const s = splitCells(mdl, [v.cell], k);
    const E = v.fc[k].all;
    let topG = GROUP_KEYS[0];
    GROUP_KEYS.forEach((g) => {
      if (v.fc[k][g] > v.fc[k][topG]) topG = g;
    });
    return {
      kind: "cell",
      H: s.H,
      E,
      P: chance(E),
      split: s,
      lines: [
        { key: "usual", value: s.usual },
        { key: "tod", value: s.tod },
        { key: "env", value: s.env },
        { key: "recent", value: s.recent }
      ],
      mix: [{ label: GROUP_LABELS[topG], E: v.fc[k][topG], P: chance(v.fc[k][topG]) }],
      topGroup: topG,
      cell: v
    };
  }

  // ---------- words for each factor ----------
  function lineText(ex, line) {
    const s = ex.split;
    const H = ex.H;
    const cl = ex.cl;
    const tiny = (x, ref) => Math.abs(x) < Math.max(0.02, 0.04 * Math.abs(ref));
    switch (line.key) {
      case "usual":
        return {
          title: "Usual pattern here",
          why: cl
            ? "What past reports say this place normally sees over " + H + " hours (" + cl.totalCount + " reports counted over the last 3 months)."
            : "What past reports say this area normally sees over " + H + " hours."
        };
      case "tod": {
        const t = "Time of day";
        if (tiny(line.value, s.usual)) return { title: t, why: "Busy and quiet hours roughly balance out over the next " + H + " hours." };
        return line.value > 0
          ? { title: t, why: "The next " + H + " hours include more of the hours when this kind of crime usually happens" + (cl ? " (mostly " + I.peakLabel(cl) + ")" : "") + "." }
          : { title: t, why: "Much of the next " + H + " hours falls in hours that are usually quieter for this kind of crime." };
      }
      case "env": {
        const t = "Surroundings";
        const drivers = Object.keys(s.envEffect)
          .map((k) => ({ k, e: s.envEffect[k] }))
          .filter((d) => Math.abs(d.e) >= 0.02)
          .sort((a, b) => Math.abs(b.e) - Math.abs(a.e));
        const why = tiny(line.value, s.usual)
          ? "Lighting, bars, transit stops, CCTV and police posts around here are about average."
          : line.value > 0
          ? "The area around is riskier than average."
          : "The area around is safer than average.";
        return { title: t, why, drivers };
      }
      case "recent":
        return {
          title: "Recent reports nearby",
          why: tiny(line.value, s.usual)
            ? "No recent reports close by are pushing it up right now."
            : "Reports from the last few days raise the short-term risk. This fades over days, so it counts for less in a longer forecast."
        };
      case "pace": {
        const t = "Pace of the last 3 weeks";
        if (tiny(line.value, s.usual)) return { title: t, why: "The spot's own report rate over the last 3 weeks matches what the model expects, so no adjustment." };
        return line.value > 0
          ? { title: t, why: "The forecast is set to this spot's own report rate over the last 3 weeks, which is higher than the model's wider-area estimate on its own." }
          : { title: t, why: "The forecast is set to this spot's own report rate over the last 3 weeks, which is lower than the model's wider-area estimate on its own." };
      }
    }
    return { title: line.key, why: "" };
  }

  // ---------- markup ----------
  function bars(ex) {
    const max = Math.max.apply(null, ex.lines.map((l) => Math.abs(l.value))) || 1;
    return ex.lines
      .map((line) => {
        const t = lineText(ex, line);
        const w = Math.max(2, Math.round((Math.abs(line.value) / max) * 100));
        const base = line.key === "usual";
        const cls = base ? "base" : Math.abs(line.value) < 0.005 ? "flat" : line.value >= 0 ? "up" : "down";
        let drivers = "";
        if (t.drivers && t.drivers.length) {
          drivers =
            '<ul class="fv-drivers">' +
            t.drivers
              .map((d) => '<li class="' + (d.e >= 0 ? "up" : "down") + '"><span>' + esc(ENV_LABEL[d.k]) + "</span><span>" + (d.e >= 0 ? "+" : MINUS) + Math.round(Math.abs(d.e) * 100) + "%</span></li>")
              .join("") +
            "</ul>";
        }
        return (
          '<li class="fv-line ' + cls + '">' +
          '<div class="fv-line-top"><span class="fv-line-title">' + esc(t.title) + '</span><span class="fv-line-val">' + (base ? fmtE(line.value) : fmtSigned(line.value)) + "</span></div>" +
          '<div class="fv-bar"><span style="width:' + w + '%"></span></div>' +
          '<p class="fv-line-why">' + esc(t.why) + "</p>" + drivers + "</li>"
        );
      })
      .join("");
  }

  function mixHtml(ex) {
    if (!ex.mix.length) return "";
    const top = ex.mix[0].P || 1;
    return (
      '<h4 class="fv-h">Likeliest kinds of crime</h4><ul class="fv-mix">' +
      ex.mix
        .map(
          (m) =>
            '<li><span class="fv-mix-name">' + esc(m.label) + '</span><span class="fv-mix-bar"><span style="width:' + Math.max(3, Math.round((m.P / top) * 100)) + '%"></span></span><span class="fv-mix-p">' +
            I.chanceLabel(m.P) + "</span></li>"
        )
        .join("") +
      "</ul>"
    );
  }

  function sureHtml(ex) {
    const cl = ex.cl;
    if (!cl) return "";
    const lvl = cl.confidence >= 66 ? "high" : cl.confidence >= 40 ? "medium" : "low";
    const bits = [
      cl.nSources + " kind" + (cl.nSources === 1 ? "" : "s") + " of record",
      "active in " + cl.weeksActive + " of the last 8 weeks",
      Math.round(cl.policeShare * 100) + "% backed by police records"
    ];
    if (cl.topMo && cl.linkage >= 0.3) bits.push("same method in " + Math.round(cl.linkage * 100) + "% of reports");
    return (
      '<h4 class="fv-h">How sure is it</h4><p class="fv-sure"><strong class="' + lvl + '">' + (lvl === "high" ? "Fairly sure" : lvl === "medium" ? "Moderately sure" : "Not very sure") + "</strong> (" + cl.confidence + " out of 100). " +
      esc(bits.join(", ")) + ".</p>"
    );
  }

  // The "what affects it" block, shared by the hero and the list.
  function factorsHtml(ex) {
    return (
      '<h4 class="fv-h">What affects this forecast</h4>' +
      '<p class="fv-note">Expected number of incidents in the next ' + ex.H + " hours. Each line pushes the total up or down; together they make the forecast.</p>" +
      '<ul class="fv-lines">' + bars(ex) + "</ul>" +
      '<div class="fv-total"><span>Forecast: about <strong>' + fmtE(ex.E) + "</strong> incident" + (Math.abs(ex.E - 1) < 0.05 ? "" : "s") + "</span><span>Chance of at least one: <strong>" + I.chanceLabel(ex.P) + "</strong></span></div>" +
      '<p class="fv-fine">Surroundings use made-up test values in this build (real lighting, CCTV and bar data are not loaded).</p>'
    );
  }

  // The few biggest reasons, as short chips for the top card.
  function topReasons(ex) {
    const ls = ex.lines.filter((l) => l.key !== "usual");
    const out = [];
    const pushIf = (cond, txt) => cond && out.push(txt);
    const by = {};
    ls.forEach((l) => (by[l.key] = l.value));
    const ref = ex.lines[0].value || 1;
    const big = (x) => Math.abs(x) >= Math.max(0.03, 0.08 * ref);
    pushIf(true, "Usual pattern here");
    pushIf(by.tod != null && big(by.tod), by.tod > 0 ? "Busy hours are coming up" : "Quieter hours ahead");
    pushIf(by.recent != null && big(by.recent), "Recent reports nearby");
    pushIf(by.env != null && big(by.env), by.env > 0 ? "Risky surroundings" : "Safer surroundings");
    pushIf(by.pace != null && big(by.pace), by.pace > 0 ? "Busier than usual lately" : "Quieter than usual lately");
    return out.slice(0, 4);
  }

  const NOT_YET = [
    ["Events and festivals", "Matches, concerts, processions and market days that bring crowds."],
    ["Weather", "Rain, fog and heat change how many people are out and when."],
    ["Police presence", "Where patrols, pickets and checkpoints are today, which can move crime elsewhere."],
    ["Live feeds", "Live 112 calls and traffic or crowd data. Only filed reports are used."],
    ["Real surroundings data", "Street lights, CCTV, bars and bus stops are made-up test values for now."],
    ["Reports not yet filed", "A lot of crime is never reported, so quiet places can still be unsafe."]
  ];
  function notYetHtml() {
    return (
      '<details class="fv-not"><summary>What the forecast does not know yet</summary><ul>' +
      NOT_YET.map((r) => "<li><strong>" + esc(r[0]) + ".</strong> " + esc(r[1]) + "</li>").join("") +
      "</ul></details>"
    );
  }

  window.RidaForecastView = {
    explainSpot,
    explainCell,
    factorsHtml,
    mixHtml,
    sureHtml,
    topReasons,
    notYetHtml,
    fmtE,
    GROUP_LABELS
  };
})();
