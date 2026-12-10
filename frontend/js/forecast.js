/*
 * Rida: how good is the forecast? A backtest on the data in this build.
 *
 * For each of the last N days, the model is run as it would have been at
 * that moment (only records already on file then), and its forecast for the
 * next 48 hours is compared with what was actually recorded afterwards.
 *
 *  Hit rate  share of the incidents that happened in the top 1% or 5% of
 *            cells the forecast ranked highest (cells are ~200 m across).
 *  PAI       hit rate / share of the city's area. 1 = no better than chance.
 *  Calibration  incidents the forecast expected / incidents recorded.
 *
 * It is compared with the usual hotspot map: ranking cells by how many
 * incidents they had in the 28 days before. Incidents count when their trust
 * is 0.5 or more (FIRs, Dial 112 calls, Rida reports).
 * On the synthetic data in this build the numbers only show that the method
 * works end to end; real accuracy has to be measured on real records.
 */
(function () {
  "use strict";
  const M = window.RidaModel;
  const U = window.RidaUtil;
  const DAY = 86400000;
  const HOUR = 3600000;

  function rankHits(scoreOf, study, outcomeByCell, shares, tieOf) {
    const order = study.slice().sort((a, b) => scoreOf(b) - scoreOf(a) || tieOf(b) - tieOf(a));
    const out = {};
    shares.forEach((sh) => {
      const n = Math.max(1, Math.round(sh * study.length));
      let hits = 0;
      for (let i = 0; i < n; i++) hits += outcomeByCell.get(order[i]) || 0;
      out[sh] = hits;
    });
    return out;
  }

  // all: records as getAllIncidents() returns them. Runs one model per day,
  // so it is slow (a few seconds); onStep(i, n) reports progress.
  async function backtest(all, params, opts) {
    opts = opts || {};
    const now = opts.now || Date.now();
    const H = opts.hours || 48;
    const k = M.HORIZONS.indexOf(H);
    if (k < 0) throw new Error("Unknown horizon " + H);
    const days = opts.days || 10;
    const shares = opts.shares || [0.01, 0.05];
    const study = M.getStudyCells();
    const inStudy = M.getStudySet();
    // What really happened: incidents as linked with everything on file now.
    const truth = M.compute(all, { now, params, skipClusters: true }).incidents.filter((e) => e.q >= 0.5 && inStudy.has(e.cell));
    const tie = new Map(study.map((c) => [c, U.hashString(c) / 4294967296]));
    const tieOf = (c) => tie.get(c);
    const rows = [];
    for (let d = 0; d < days; d++) {
      // Cut-offs at the same clock time on earlier days, far enough back
      // that the whole 48 hours after each one is known.
      const t0 = now - Math.ceil(H / 24) * DAY - d * DAY;
      const m0 = M.compute(all, { now: t0, params, asOf: true, skipClusters: true });
      const outcome = new Map();
      let nOut = 0;
      let wOut = 0;
      truth.forEach((e) => {
        if (e.ts <= t0 || e.ts > t0 + H * HOUR) return;
        outcome.set(e.cell, (outcome.get(e.cell) || 0) + 1);
        nOut++;
        wOut += e.q;
      });
      const fc = m0.forecast[k];
      const score = (c) => {
        const v = m0.cells.get(c);
        return v ? v.fc[k].all : fc.floorAll;
      };
      // Baseline hotspot map: credible incidents in the 28 days before.
      const past = new Map();
      const past90 = new Map();
      m0.incidents.forEach((e) => {
        if (e.q < 0.5) return;
        if (e.ts > t0 - 90 * DAY) past90.set(e.cell, (past90.get(e.cell) || 0) + 1);
        if (e.ts > t0 - 28 * DAY) past.set(e.cell, (past.get(e.cell) || 0) + 1);
      });
      const base = (c) => (past.get(c) || 0) + (past90.get(c) || 0) / 1000;
      rows.push({
        t0,
        n: nOut,
        weight: wOut,
        expected: fc.total.all,
        model: rankHits(score, study, outcome, shares, tieOf),
        baseline: rankHits(base, study, outcome, shares, tieOf)
      });
      if (opts.onStep) await opts.onStep(d + 1, days);
    }
    const sum = (f) => rows.reduce((a, r) => a + f(r), 0);
    const n = sum((r) => r.n);
    const result = { hours: H, days, shares, rows, n, expected: sum((r) => r.expected), recorded: sum((r) => r.weight), cells: study.length, model: {}, baseline: {} };
    shares.forEach((sh) => {
      const hm = n ? sum((r) => r.model[sh]) / n : 0;
      const hb = n ? sum((r) => r.baseline[sh]) / n : 0;
      result.model[sh] = { hit: hm, pai: hm / sh };
      result.baseline[sh] = { hit: hb, pai: hb / sh };
    });
    result.calibration = result.recorded ? result.expected / result.recorded : null;
    return result;
  }

  window.RidaForecast = { backtest };
})();
