/*
 * Rida: risk model and Repeat-Pattern Clusters.
 *
 *  lambda_g(c,h) = mu_g(c) * H_g(h) * env(c)                         background
 *                + sum_j alpha_g * q_j * (ln2/tau) * 2^(-dt/tau) * f(d)   repeat boost
 *  P_g(c, shift) = 1 - exp(-sum_{h in shift} lambda_g(c,h))
 *  Harm(c)       = sum_g severity_g * P_g(c, shift)
 *
 * Records are first linked into incidents: an FIR, a Dial 112 call and a
 * Rida report about the same event count once, with combined trust
 * q = 1 - (1 - q1)(1 - q2)... (see LINK_RULES).
 * mu is the trust-weighted rate of all credible incidents over 90 days, less
 * the share alpha that repeats explain. f is a Gaussian spread normalised
 * over cells, so each incident adds alpha follow-on incidents on average
 * (alpha is the branching ratio of a self-exciting point process, < 1).
 * Cells are H3 resolution 9 (~200 m edge). Clusters use the Getis-Ord Gi*
 * statistic on 28-day trust-weighted counts (an FIR counts 1, a lone Rida
 * report 0.5), are briefed on H3 resolution 7 (~2 km) and are ranked by
 * priority = expected incidents next 7 days x severity x confidence / 100.
 *
 * Forecast for the next H hours (24, 48, 72):
 *  E_g(c, H) = sum over the next H hours of mu_g(c) * H_g(h) * env(c)
 *            + sum_j alpha_g * q_j * f(d) * (1 - 2^(-H/tau))   (repeat boost still to come)
 *  P_g(c, H) = 1 - exp(-E_g(c, H))
 * This is first order: incidents inside the window would add a little more.
 */
(function () {
  "use strict";
  const U = window.RidaUtil;
  const C = window.RidaCatalog;
  const HOUR = 3600000;
  const DAY = 86400000;
  const RES = 9;
  const RES_BRIEF = 7;
  const CELL_SPACING_M = 348; // distance between neighbouring res-9 cell centres
  const GROUP_KEYS = Object.keys(C.GROUPS);

  function defaultParams() {
    const types = {};
    Object.keys(C.TYPES).forEach((k) => (types[k] = { tauDays: C.TYPES[k].tauDays, sigmaM: C.TYPES[k].sigmaM }));
    const groups = {};
    GROUP_KEYS.forEach((g) => (groups[g] = { alpha: C.GROUPS[g].alpha, severity: C.GROUPS[g].severity }));
    return {
      groups,
      types,
      credibility: Object.assign({}, C.CREDIBILITY),
      arrestDamping: 0.3,
      baselineDays: 90,
      // Half-life in days for weighting the background: recent weeks count
      // more than older ones, so a pattern that started recently is not
      // averaged away. 0 = every day of the 90 counts the same.
      baselineHalfLifeDays: 14,
      boostDays: 30,
      smoothing: 0.15,
      giWindowDays: 28,
      giThreshold: 1.96,
      minWeight: 2,
      minClusterIncidents: 5,
      // Trust a record needs to let its cell reach High (see compute).
      supportTrust: 0.7
    };
  }

  function mergeParams(saved) {
    const p = defaultParams();
    if (!saved) return p;
    const take = (target, src, keys, lo, hi) =>
      keys.forEach((k, i) => {
        const v = src && src[k];
        if (typeof v === "number" && Number.isFinite(v)) target[k] = Math.min(hi[i], Math.max(lo[i], v));
      });
    try {
      Object.keys(p.groups).forEach((g) => take(p.groups[g], (saved.groups || {})[g], ["alpha", "severity"], [0, 0], [0.95, 100]));
      Object.keys(p.types).forEach((t) => take(p.types[t], (saved.types || {})[t], ["tauDays", "sigmaM"], [1, 50], [365, 2000]));
      Object.keys(p.credibility).forEach((k) => take(p.credibility, saved.credibility, [k], [0], [1]));
      take(p, saved, ["arrestDamping", "giThreshold", "baselineHalfLifeDays", "smoothing"], [0, 1, 0, 0], [1, 5, 365, 1]);
    } catch (e) {
      /* fall back to defaults */
    }
    return p;
  }

  // ---------- cell geometry, worked out once and kept ----------
  // H3 lookups are the most repeated work in the model and on the map, and
  // a cell's centre, neighbours and outline never change.
  const geoLL = new Map();
  const geoDisk = new Map();
  const geoBoundary = new Map();
  const geoCell = new Map();
  function cellLatLng(c) {
    let v = geoLL.get(c);
    if (!v) {
      v = h3.cellToLatLng(c);
      geoLL.set(c, v);
    }
    return v;
  }
  function disk(c, k) {
    const key = k === 1 ? c : c + "|" + k;
    let v = geoDisk.get(key);
    if (!v) {
      v = h3.gridDisk(c, k);
      geoDisk.set(key, v);
    }
    return v;
  }
  function cellBoundary(c) {
    let v = geoBoundary.get(c);
    if (!v) {
      v = h3.cellToBoundary(c);
      geoBoundary.set(c, v);
    }
    return v;
  }
  function cellOf(lat, lng) {
    const key = lat + "," + lng;
    let v = geoCell.get(key);
    if (!v) {
      v = h3.latLngToCell(lat, lng, RES);
      if (geoCell.size > 50000) geoCell.clear();
      geoCell.set(key, v);
    }
    return v;
  }

  // ---------- environment (SYNTHETIC in the test build) ----------
  const envCache = new Map();
  function envOf(cell) {
    let v = envCache.get(cell);
    if (v) return v;
    const h1 = U.hashString(cell);
    const h2 = U.hashString(cell + "#env");
    const r = (h, shift) => ((h >>> shift) & 0xff) / 255;
    const x = {
      dark: Math.pow(r(h1, 0), 1.5),
      liquor: r(h1, 8) < 0.12 ? 1 : 0,
      transit: r(h1, 16) < 0.15 ? 1 : 0,
      cctv: r(h2, 0) < 0.3 ? 1 : 0,
      policePost: r(h2, 8) < 0.06 ? 1 : 0
    };
    let s = 0;
    Object.keys(C.ENV_BETA).forEach((k) => (s += C.ENV_BETA[k] * x[k]));
    v = { x, mult: Math.exp(s) };
    envCache.set(cell, v);
    return v;
  }

  // ---------- study area ----------
  let studyCells = null;
  function getStudyCells() {
    if (!studyCells) studyCells = h3.polygonToCells(C.STUDY_OUTLINE, RES);
    return studyCells;
  }
  let studySet = null;
  function getStudySet() {
    if (!studySet) studySet = new Set(getStudyCells());
    return studySet;
  }
  const HORIZONS = [24, 48, 72, 168];

  // City-wide mean of the environment multiplier, so env() reshapes risk
  // between places without changing the city total.
  let envMeans = null;
  function getEnvMeans() {
    if (!envMeans) {
      let a = 0;
      let b = 0;
      const st = getStudyCells();
      st.forEach((c) => {
        const m = envOf(c).mult;
        a += m;
        b += Math.sqrt(m);
      });
      envMeans = { mult: a / st.length, sqrt: b / st.length };
    }
    return envMeans;
  }

  // ---------- linking records about the same incident ----------
  // One incident often reaches the police three ways: a Dial 112 call, an
  // FIR and a Rida report. Counting each would triple the risk, so records
  // of the same crime group close in place and time are joined into one
  // incident first. Two FIRs are never joined: each is a registered case.
  const LINK_RULES = [
    { key: "sameReporter", label: "Two Rida reports from the same person", m: 200, h: 2 },
    { key: "appApp", label: "Two Rida reports from different people", m: 150, h: 1 },
    { key: "policeApp", label: "A police record and a Rida report", m: 300, h: 3 },
    { key: "firCall", label: "An FIR and a Dial 112 call", m: 300, h: 3 },
    { key: "callCall", label: "Two Dial 112 calls", m: 200, h: 0.5 }
  ];
  const RULE = {};
  LINK_RULES.forEach((r) => (RULE[r.key] = r));
  const MAX_LINK_H = 3;

  function linkRule(a, b) {
    const pa = a.source !== "app";
    const pb = b.source !== "app";
    if (!pa && !pb) return a.uid && a.uid === b.uid ? RULE.sameReporter : RULE.appApp;
    if (pa !== pb) return RULE.policeApp;
    if (a.source === "fir" && b.source === "fir") return null;
    if (a.source === b.source && (a.source === "call112" || a.source === "import")) return RULE.callCall;
    return RULE.firCall;
  }

  // Lead record of an incident: the most official one.
  function leadRank(r) {
    if (r.source === "fir") return 0;
    if (r.source === "call112" || r.source === "import") return 1;
    return 2;
  }

  // records: valid records with group set. Returns groups of records.
  function linkRecords(records) {
    const n = records.length;
    const parent = new Int32Array(n);
    const firs = new Int32Array(n);
    // Each group stays compact: all within 3 hours, its first records no
    // more than 400 m apart, and at most 6 records. Without this, a chain of
    // close pairs in a busy street could swallow separate incidents.
    const size = new Int32Array(n);
    const t0 = new Float64Array(n);
    const t1 = new Float64Array(n);
    for (let i = 0; i < n; i++) {
      parent[i] = i;
      firs[i] = records[i].source === "fir" ? 1 : 0;
      size[i] = 1;
      t0[i] = t1[i] = records[i].ts;
    }
    const find = (i) => {
      while (parent[i] !== i) {
        parent[i] = parent[parent[i]];
        i = parent[i];
      }
      return i;
    };
    const order = [];
    for (let i = 0; i < n; i++) if (!isOut(records[i])) order.push(i);
    order.sort((x, y) => records[x].ts - records[y].ts);
    for (let a = 0; a < order.length; a++) {
      const i = order[a];
      const ri = records[i];
      for (let b = a + 1; b < order.length; b++) {
        const j = order[b];
        const rj = records[j];
        const dtH = (rj.ts - ri.ts) / HOUR;
        if (dtH > MAX_LINK_H) break;
        if (ri.group !== rj.group) continue;
        const rule = linkRule(ri, rj);
        if (!rule || dtH > rule.h) continue;
        if (U.distM(ri.lat, ri.lng, rj.lat, rj.lng) > rule.m) continue;
        const x = find(i);
        const y = find(j);
        if (x === y) continue;
        if (firs[x] && firs[y]) continue;
        if (size[x] + size[y] > 6) continue;
        if (Math.max(t1[x], t1[y]) - Math.min(t0[x], t0[y]) > MAX_LINK_H * HOUR) continue;
        if (U.distM(records[x].lat, records[x].lng, records[y].lat, records[y].lng) > 400) continue;
        parent[y] = x;
        firs[x] += firs[y];
        size[x] += size[y];
        t0[x] = Math.min(t0[x], t0[y]);
        t1[x] = Math.max(t1[x], t1[y]);
      }
    }
    const groups = new Map();
    for (let i = 0; i < n; i++) {
      const root = find(i);
      if (!groups.has(root)) groups.set(root, []);
      groups.get(root).push(records[i]);
    }
    return Array.from(groups.values());
  }

  function isOut(r) {
    return r.status === "withdrawn";
  }

  // ---------- credibility ----------
  // A lone Rida report gains trust when other people report the same kind of
  // thing nearby within 3 days (separate incidents, not copies of this one).
  function corroborationCounts(records, eventOf) {
    const apps = records.filter((r) => r.source === "app" && !isOut(r));
    const counts = new Map();
    for (let i = 0; i < apps.length; i++) {
      const a = apps[i];
      let n = 0;
      const seen = new Set([a.uid || a.id]);
      for (let j = 0; j < apps.length; j++) {
        if (i === j) continue;
        const b = apps[j];
        if (b.group !== a.group) continue;
        if (eventOf.get(b.id) === eventOf.get(a.id)) continue;
        if (Math.abs(a.ts - b.ts) > 72 * HOUR) continue;
        const who = b.uid || b.id;
        if (seen.has(who)) continue;
        if (U.distM(a.lat, a.lng, b.lat, b.lng) <= 300) {
          n++;
          seen.add(who);
        }
      }
      counts.set(a.id, n);
    }
    return counts;
  }

  function credibilityOf(r, cred, corro) {
    if (isOut(r)) return cred.withdrawn;
    if (r.source === "fir") return cred.fir;
    if (r.source === "call112") return cred.call112;
    if (r.source === "import") return cred.import != null ? cred.import : 0.8;
    if ((corro.get(r.id) || 0) >= 2) return cred.app_corroborated;
    return cred.app_single;
  }

  // Turn a group of linked records into one incident.
  function makeEvent(members) {
    const sorted = members.slice().sort((a, b) => leadRank(a) - leadRank(b) || a.ts - b.ts);
    const lead = sorted[0];
    let keep = 1;
    members.forEach((r) => (keep *= 1 - Math.max(0, Math.min(1, r.q))));
    const sources = [];
    ["fir", "call112", "import", "app"].forEach((s) => {
      if (members.some((r) => r.source === s && r.q > 0)) sources.push(s);
    });
    const ev = {
      id: lead.id,
      kind: lead.kind,
      group: lead.group,
      lat: lead.lat,
      lng: lead.lng,
      cell: lead.cell,
      ts: Math.min.apply(null, members.map((r) => r.ts)),
      createdAt: Math.min.apply(null, members.map((r) => r.createdAt || r.ts)),
      q: 1 - keep,
      source: lead.source,
      sources: sources.length ? sources : [lead.source],
      members,
      linked: members.length > 1,
      mo: lead.mo || (members.find((r) => r.mo) || {}).mo || null,
      arrest: members.some((r) => r.arrest),
      status: lead.status,
      reporterRole: lead.reporterRole,
      synthetic: members.every((r) => r.synthetic),
      imported: members.every((r) => r.imported),
      test: members.some((r) => r.test),
      corroborations: lead.corroborations || 0
    };
    // Not enumerable, so records can still be copied or turned into JSON.
    members.forEach((r) => Object.defineProperty(r, "event", { value: ev, enumerable: false, configurable: true, writable: true }));
    return ev;
  }

  // ---------- hour profiles ----------
  function hourProfiles(incidents) {
    const prof = {};
    GROUP_KEYS.forEach((g) => (prof[g] = new Array(24).fill(1)));
    incidents.forEach((r) => {
      const t = C.TYPES[r.kind];
      if (!t || r.q <= 0) return;
      prof[t.group][new Date(r.ts).getHours()] += 1;
    });
    GROUP_KEYS.forEach((g) => {
      const raw = prof[g];
      const sm = raw.map((v, h) => 0.25 * raw[(h + 23) % 24] + 0.5 * v + 0.25 * raw[(h + 1) % 24]);
      const mean = sm.reduce((a, b) => a + b, 0) / 24;
      prof[g] = sm.map((v) => v / mean);
    });
    return prof;
  }

  // ---------- main computation ----------
  function compute(allIncidents, opts) {
    const t0 = performance.now();
    const params = mergeParams(opts && opts.params);
    const now = (opts && opts.now) || Date.now();
    const shift = C.SHIFTS.find((s) => s.id === ((opts && opts.shiftId) || "evening")) || C.SHIFTS[3];
    const cred = params.credibility;

    // Records with their group and cell, then linked into incidents.
    // asOf: only records already on file at "now" (used for backtests, so a
    // past forecast never sees a record filed after it was made).
    const asOf = !!(opts && opts.asOf);
    const records = allIncidents
      .filter((r) => C.TYPES[r.kind] && typeof r.lat === "number" && typeof r.lng === "number" && typeof r.ts === "number" && r.ts <= now + HOUR)
      .filter((r) => !asOf || (r.ts <= now && (r.createdAt || r.ts) <= now))
      .map((r) =>
        Object.assign({}, r, {
          group: C.TYPES[r.kind].group,
          cell: cellOf(r.lat, r.lng)
        })
      );
    const groups = linkRecords(records);
    const eventOf = new Map();
    groups.forEach((g, i) => g.forEach((r) => eventOf.set(r.id, i)));
    const corro = corroborationCounts(records, eventOf);
    records.forEach((r) => {
      r.corroborations = corro.get(r.id) || 0;
      r.q = credibilityOf(r, cred, corro);
    });
    // Everything below counts incidents, so a crime reported three ways is
    // counted once (with the combined trust of its records).
    const incidents = groups.map(makeEvent);
    incidents.sort((a, b) => a.ts - b.ts);

    const profiles = hourProfiles(incidents);
    const study = getStudyCells();
    const nStudy = study.length;

    // Background from all credible records of the last 90 days, weighted by
    // trust q (a withdrawn report has q = 0 and adds nothing).
    const baseFrom = now - params.baselineDays * DAY;
    const baseCounts = {};
    GROUP_KEYS.forEach((g) => (baseCounts[g] = new Map()));
    const groupTotals = {};
    GROUP_KEYS.forEach((g) => (groupTotals[g] = 0));
    const active = new Set();
    const hl = params.baselineHalfLifeDays;
    incidents.forEach((r) => {
      if (r.ts < baseFrom) return;
      disk(r.cell, 2).forEach((c) => active.add(c));
      if (r.q <= 0) return;
      const wAge = hl > 0 ? Math.pow(2, -Math.max(0, now - r.ts) / DAY / hl) : 1;
      const m = baseCounts[r.group];
      m.set(r.cell, (m.get(r.cell) || 0) + r.q * wAge);
      groupTotals[r.group] += r.q * wAge;
    });

    // Effective length of the window in hours (shorter when recent days
    // weigh more), so counts divided by it are rates per hour.
    const hoursInBase = hl > 0 ? ((hl * (1 - Math.pow(2, -params.baselineDays / hl))) / Math.LN2) * 24 : params.baselineDays * 24;
    const norm = 1 + params.smoothing * 6;
    const floorMu = {};
    GROUP_KEYS.forEach((g) => (floorMu[g] = (groupTotals[g] / hoursInBase / nStudy) * 0.5));

    // Repeat boost from recent incidents (all sources, weighted by trust q).
    // amp is in follow-on incidents per hour for all cells together; the
    // spread f sums to 1 over cells.
    const boost = {};
    GROUP_KEYS.forEach((g) => (boost[g] = new Map()));
    // The same boost added up over the next 24, 48 and 72 hours, as it fades.
    const boostH = {};
    GROUP_KEYS.forEach((g) => (boostH[g] = HORIZONS.map(() => new Map())));
    const boostFrom = now - params.boostDays * DAY;
    incidents.forEach((r) => {
      if (r.ts < boostFrom || r.q <= 0) return;
      const tp = params.types[r.kind];
      const gp = params.groups[r.group];
      const tauH = tp.tauDays * 24;
      const dtH = Math.max(0, (now - r.ts) / HOUR);
      const decay = Math.pow(2, -dtH / tauH);
      const damp = r.arrest ? 1 - params.arrestDamping : 1;
      const amp = gp.alpha * r.q * (Math.LN2 / tauH) * decay * damp;
      if (amp < 1e-9) return;
      const k = Math.max(1, Math.ceil((3 * tp.sigmaM) / CELL_SPACING_M));
      const ring = disk(r.cell, k);
      const w = new Array(ring.length);
      let z = 0;
      ring.forEach((c, i) => {
        const p = cellLatLng(c);
        const d = U.fastDistM(r.lat, r.lng, p[0], p[1]);
        w[i] = Math.exp(-(d * d) / (2 * tp.sigmaM * tp.sigmaM));
        z += w[i];
      });
      const m = boost[r.group];
      const ints = HORIZONS.map((H) => (amp * tauH * (1 - Math.pow(2, -H / tauH))) / Math.LN2);
      ring.forEach((c, i) => {
        const f = w[i] / z;
        if (f < 0.002) return;
        m.set(c, (m.get(c) || 0) + amp * f);
        HORIZONS.forEach((H, k) => {
          const mk = boostH[r.group][k];
          mk.set(c, (mk.get(c) || 0) + ints[k] * f);
        });
        active.add(c);
      });
    });
    const envMean = getEnvMeans();

    // Hour-of-day profile summed over the next 24, 48 and 72 hours.
    const hour0 = new Date(now).getHours();
    const profAhead = {};
    GROUP_KEYS.forEach((g) => {
      profAhead[g] = HORIZONS.map((H) => {
        let s = 0;
        for (let k = 0; k < H; k++) s += profiles[g][(hour0 + k) % 24];
        return s;
      });
    });

    // Per-cell risk for the selected shift.
    const cells = new Map();
    const harmValues = [];
    active.forEach((c) => {
      const env = envOf(c);
      const mu = {};
      const P = {};
      const lamDay = {};
      const parts = {};
      const fcE = HORIZONS.map(() => ({ all: 0, harm: 0 }));
      let harm = 0;
      const nb = params.smoothing > 0 ? disk(c, 1) : null;
      GROUP_KEYS.forEach((g) => {
        const m = baseCounts[g];
        const own = m.get(c) || 0;
        let s = own;
        if (nb) {
          for (let i = 0; i < nb.length; i++) if (nb[i] !== c) s += params.smoothing * (m.get(nb[i]) || 0);
        }
        const base = (1 - params.groups[g].alpha) * Math.max(floorMu[g], s / norm / hoursInBase);
        const envMult = g === "violent" ? Math.sqrt(env.mult) / envMean.sqrt : env.mult / envMean.mult;
        const b = boost[g].get(c) || 0;
        mu[g] = base;
        let lamShift = 0;
        let profSum = 0;
        shift.hours.forEach((h) => {
          lamShift += base * profiles[g][h] * envMult + b;
          profSum += profiles[g][h];
        });
        let day = 0;
        for (let h = 0; h < 24; h++) day += base * profiles[g][h] * envMult + b;
        lamDay[g] = day;
        HORIZONS.forEach((H, k) => {
          const e = base * envMult * profAhead[g][k] + (boostH[g][k].get(c) || 0);
          fcE[k][g] = e;
          fcE[k].all += e;
          fcE[k].harm += params.groups[g].severity * (1 - Math.exp(-e));
        });
        P[g] = 1 - Math.exp(-lamShift);
        harm += params.groups[g].severity * P[g];
        parts[g] = { own, smoothed: s, base, envMult, profSum, boost: b, lamShift, floor: s / norm / hoursInBase < floorMu[g] };
      });
      cells.set(c, { cell: c, harm, P, mu, lamDay, env, parts, fc: fcE, boost: { harassment: boost.harassment.get(c) || 0, street: boost.street.get(c) || 0, violent: boost.violent.get(c) || 0 } });
      harmValues.push(harm);
    });

    // Floor harm for cells with no data at all.
    let floorHarm = 0;
    GROUP_KEYS.forEach((g) => {
      let lam = 0;
      shift.hours.forEach((h) => (lam += (1 - params.groups[g].alpha) * floorMu[g] * profiles[g][h]));
      floorHarm += params.groups[g].severity * (1 - Math.exp(-lam));
    });

    // Forecast for cells with no data, and city totals for each horizon.
    const inStudy = getStudySet();
    let activeInStudy = 0;
    cells.forEach((v, c) => {
      if (inStudy.has(c)) activeInStudy++;
    });
    const forecast = HORIZONS.map((H, k) => {
      const floorE = {};
      let floorAll = 0;
      let floorHarmH = 0;
      GROUP_KEYS.forEach((g) => {
        floorE[g] = (1 - params.groups[g].alpha) * floorMu[g] * profAhead[g][k];
        floorAll += floorE[g];
        floorHarmH += params.groups[g].severity * (1 - Math.exp(-floorE[g]));
      });
      const total = { all: 0 };
      GROUP_KEYS.forEach((g) => (total[g] = 0));
      const harms = [];
      cells.forEach((v, c) => {
        if (!inStudy.has(c)) return;
        const e = v.fc[k];
        GROUP_KEYS.forEach((g) => (total[g] += e[g]));
        total.all += e.all;
        harms.push(e.harm);
      });
      const empty = Math.max(0, nStudy - activeInStudy);
      GROUP_KEYS.forEach((g) => (total[g] += empty * floorE[g]));
      total.all += empty * floorAll;
      harms.sort((a, b) => a - b);
      return {
        hours: H,
        floorE,
        floorAll,
        floorHarm: floorHarmH,
        total,
        thresholds: { elevated: U.quantile(harms, 0.8), high: U.quantile(harms, 0.93), veryHigh: U.quantile(harms, 0.98) }
      };
    });
    cells.forEach((v) => {
      v.fcLevel = HORIZONS.map((H, k) => levelFor(v.fc[k].harm, forecast[k].thresholds));
    });

    harmValues.sort((a, b) => a - b);
    const thresholds = {
      elevated: U.quantile(harmValues, 0.8),
      high: U.quantile(harmValues, 0.93),
      veryHigh: U.quantile(harmValues, 0.98)
    };
    // A cell can be High or Very high only when something more than one lone
    // Rida report of the same kind of crime backs it within ~350 m in the
    // last 90 days: an FIR, a Dial 112 call, or Rida reports from two or more
    // different people. Otherwise it stops at Elevated, so one person can't
    // turn a street red and push routes off it. More reports at the same
    // place are what move it up.
    const backed = {};
    GROUP_KEYS.forEach((g) => (backed[g] = new Set()));
    incidents.forEach((r) => {
      if (r.ts < baseFrom || r.q < params.supportTrust) return;
      disk(r.cell, 1).forEach((c) => backed[r.group].add(c));
    });
    cells.forEach((v, c) => {
      v.level = levelFor(v.harm, thresholds);
      let top = GROUP_KEYS[0];
      GROUP_KEYS.forEach((g) => {
        if (params.groups[g].severity * (v.P[g] || 0) > params.groups[top].severity * (v.P[top] || 0)) top = g;
      });
      v.topGroup = top;
      v.backed = backed[top].has(c);
      if (!v.backed) {
        v.capped = v.level > 1;
        v.level = Math.min(v.level, 1);
        v.fcLevel = v.fcLevel.map((l) => Math.min(l, 1));
      }
    });

    const result = {
      now,
      shift,
      params,
      records,
      incidents,
      cells,
      thresholds,
      floorHarm,
      floorMu,
      profiles,
      envMean,
      forecast,
      horizons: HORIZONS,
      // Sum of the hour-of-day profile over each coming horizon (24, 48, 72, 168 h):
      // lets the forecast view split a forecast into its factors exactly.
      profAhead,
      nStudy,
      ms: 0
    };
    result.clusters = opts && opts.skipClusters ? [] : findClusters(result);
    result.ms = Math.round(performance.now() - t0);
    return result;
  }

  function levelFor(h, t) {
    if (h >= t.veryHigh) return 3;
    if (h >= t.high) return 2;
    if (h >= t.elevated) return 1;
    return 0;
  }

  const LEVEL_NAMES = ["Low", "Elevated", "High", "Very high"];

  function riskAt(result, lat, lng) {
    const c = cellOf(lat, lng);
    const v = result.cells.get(c);
    if (v) return v;
    return { cell: c, harm: result.floorHarm, level: 0, P: {}, missing: true };
  }

  // ---------- Repeat-Pattern Clusters ----------
  function bestWindow(hist, width) {
    let best = 0, bestStart = 0;
    for (let s = 0; s < 24; s++) {
      let sum = 0;
      for (let k = 0; k < width; k++) sum += hist[(s + k) % 24];
      if (sum > best) {
        best = sum;
        bestStart = s;
      }
    }
    return [bestStart, (bestStart + width) % 24];
  }

  function suggestAction(group, topType, win) {
    const w = U.hourLabel(win[0]) + "–" + U.hourLabel(win[1]);
    if (group === "harassment")
      return "Foot patrol with women officers " + w + "; lighting check of dark stretches; CCTV check at transit exits.";
    if (group === "violent") return "Priority review by the district crime team; strengthen night patrol " + w + ".";
    if (topType === "vehicle_theft" || topType === "theft")
      return "Checks at parking areas and markets " + w + "; review nearby CCTV footage.";
    return "Two-wheeler patrol " + w + " along main roads; pickets at exits; alert nearby shops.";
  }

  function findClusters(res) {
    const p = res.params;
    const now = res.now;
    const study = getStudyCells();
    const n = study.length;
    const from = now - p.giWindowDays * DAY;

    // Trust-weighted counts: an FIR adds 1, a Dial 112 call 0.8, a Rida report
    // that others have repeated nearby 0.7, a lone one 0.5, a withdrawn one
    // nothing.
    const x = new Map();
    res.incidents.forEach((r) => {
      if (r.ts < from || r.q <= 0) return;
      x.set(r.cell, (x.get(r.cell) || 0) + r.q);
    });
    let sum = 0, sumSq = 0;
    x.forEach((v) => {
      sum += v;
      sumSq += v * v;
    });
    const mean = sum / n;
    const S = Math.sqrt(Math.max(1e-9, sumSq / n - mean * mean));
    const W = 7;
    const denom = S * Math.sqrt((n * W - W * W) / (n - 1));

    const z = new Map();
    const hot = new Set();
    x.forEach((count, cell) => {
      let local = 0;
      disk(cell, 1).forEach((c) => (local += x.get(c) || 0));
      const g = (local - mean * W) / denom;
      z.set(cell, g);
      if (g >= p.giThreshold && local >= p.minWeight && count > 0) hot.add(cell);
    });

    // Connected components of hot cells.
    const seen = new Set();
    const comps = [];
    hot.forEach((start) => {
      if (seen.has(start)) return;
      const comp = [];
      const stack = [start];
      seen.add(start);
      while (stack.length) {
        const c = stack.pop();
        comp.push(c);
        disk(c, 1).forEach((nb) => {
          if (hot.has(nb) && !seen.has(nb)) {
            seen.add(nb);
            stack.push(nb);
          }
        });
      }
      comps.push(comp);
    });

    // Index incidents by cell for membership.
    const byCell = new Map();
    res.incidents.forEach((r) => {
      if (!byCell.has(r.cell)) byCell.set(r.cell, []);
      byCell.get(r.cell).push(r);
    });

    const clusters = [];
    comps.forEach((cellsArr) => {
      const members = [];
      cellsArr.forEach((c) => (byCell.get(c) || []).forEach((r) => members.push(r)));
      const credible = members.filter((r) => r.q >= 0.5);
      const recent = credible.filter((r) => r.ts >= from);
      if (recent.length < p.minClusterIncidents) return;

      const weeks = new Array(8).fill(0);
      const weeksW = new Array(8).fill(0);
      credible.forEach((r) => {
        const w = Math.floor((now - r.ts) / (7 * DAY));
        if (w >= 0 && w < 8) {
          weeks[w]++;
          weeksW[w] += r.q;
        }
      });
      const weeksActive = weeks.filter((v) => v > 0).length;
      const recentRate = (weeks[0] + weeks[1]) / 2;
      const prevRate = (weeks[2] + weeks[3] + weeks[4] + weeks[5] + weeks[6] + weeks[7]) / 6;
      const ratio = (recentRate + 0.5) / (prevRate + 0.5);
      const older = weeks.slice(2).reduce((a, b) => a + b, 0);
      const recentTotal = weeks[0] + weeks[1];
      let status;
      if (older <= Math.max(1, 0.1 * recentTotal) || weeksActive < 3) status = "Emerging";
      else if (ratio >= 1.5) status = "Escalating";
      else status = "Persistent";

      const typeCounts = {};
      const groupCounts = {};
      recent.forEach((r) => {
        typeCounts[r.kind] = (typeCounts[r.kind] || 0) + 1;
        groupCounts[r.group] = (groupCounts[r.group] || 0) + 1;
      });
      const topType = Object.keys(typeCounts).sort((a, b) => typeCounts[b] - typeCounts[a])[0];
      const topGroup = Object.keys(groupCounts).sort((a, b) => groupCounts[b] - groupCounts[a])[0];

      const hourHist = new Array(24).fill(0);
      credible.forEach((r) => hourHist[new Date(r.ts).getHours()]++);
      const win = bestWindow(hourHist, 3);

      // Incidents backed by each record type (a linked incident counts for
      // every type among its records).
      const sources = {};
      recent.forEach((r) => (r.sources || [r.source]).forEach((s) => (sources[s] = (sources[s] || 0) + 1)));
      const nSources = Math.min(3, Object.keys(sources).length);
      const linkedCount = recent.filter((r) => r.linked).length;

      const moCounts = {};
      credible.forEach((r) => {
        if (r.mo) moCounts[r.mo] = (moCounts[r.mo] || 0) + 1;
      });
      const topMo = Object.keys(moCounts).sort((a, b) => moCounts[b] - moCounts[a])[0] || null;
      const linkage = topMo ? moCounts[topMo] / credible.length : 0;
      const series = topMo && moCounts[topMo] >= 3 ? credible.filter((r) => r.mo === topMo).sort((a, b) => a.ts - b.ts).slice(-25) : [];

      let zMax = -Infinity;
      cellsArr.forEach((c) => (zMax = Math.max(zMax, z.get(c) || 0)));
      // Next 7 days, from the recent weekly rate (weights 0.5, 0.3, 0.2 on
      // the last three weeks), counting each incident by its trust so that
      // lone reports count for less. E7model is the risk model's own
      // estimate.
      const E7 = 0.5 * weeksW[0] + 0.3 * weeksW[1] + 0.2 * weeksW[2];
      const P7 = 1 - Math.exp(-E7);
      let E7model = 0;
      cellsArr.forEach((c) => {
        const v = res.cells.get(c);
        if (v) GROUP_KEYS.forEach((g) => (E7model += 7 * v.lamDay[g]));
      });
      // Forecast for the next 24, 48, 72 hours and 7 days. Backtests showed
      // the cell model spreads a hotspot's risk onto its neighbours, so it
      // under-counts inside clusters, while the recent weekly rate (E7) is
      // close. So the level comes from E7 and the shape over the coming days
      // (the repeat effect fading) from the model.
      const modelE = HORIZONS.map((H, k) => {
        const byGroup = {};
        GROUP_KEYS.forEach((g) => (byGroup[g] = 0));
        cellsArr.forEach((c) => {
          const v = res.cells.get(c);
          if (v) GROUP_KEYS.forEach((g) => (byGroup[g] += v.fc[k][g]));
        });
        let E = 0;
        GROUP_KEYS.forEach((g) => (E += byGroup[g]));
        return { E, byGroup };
      });
      const week = modelE[HORIZONS.indexOf(168)].E;
      const fc = HORIZONS.map((H, k) => {
        const share = week > 0 ? modelE[k].E / week : H / 168;
        const E = E7 * share;
        const byGroup = {};
        GROUP_KEYS.forEach((g) => (byGroup[g] = modelE[k].E > 0 ? (E * modelE[k].byGroup[g]) / modelE[k].E : 0));
        return { hours: H, E, P: 1 - Math.exp(-E), byGroup, Emodel: modelE[k].E };
      });
      // Share of the cluster's credible weight from police records.
      let wPolice = 0;
      let wAll = 0;
      recent.forEach((r) => {
        wAll += r.q;
        if (r.sources.some((s) => s !== "app")) wPolice += r.q;
      });

      const confidence = Math.round(
        Math.min(1, Math.max(0, Math.log10(Math.max(zMax, p.giThreshold) / p.giThreshold) / 1.5)) * 35 +
          (nSources / 3) * 25 +
          (weeksActive / 8) * 25 +
          Math.min(1, linkage / 0.8) * 15
      );
      // Priority: expected incidents next week, weighted by how serious the
      // main crime is and discounted by how sure we are.
      const severity = p.groups[topGroup] ? p.groups[topGroup].severity : 1;
      const priority = E7 * severity * (confidence / 100);

      let la = 0, ln = 0;
      cellsArr.forEach((c) => {
        const [a, b] = cellLatLng(c);
        la += a;
        ln += b;
      });
      la /= cellsArr.length;
      ln /= cellsArr.length;
      const topCell = cellsArr.slice().sort((a, b) => (z.get(b) || 0) - (z.get(a) || 0))[0];
      const briefCell = h3.cellToParent(topCell, RES_BRIEF);
      const briefCells = Array.from(new Set(cellsArr.map((c) => h3.cellToParent(c, RES_BRIEF))));

      clusters.push({
        // Short, stable name from the patrol-box cell.
        id: "RPC-" + (U.hashString(h3.cellToParent(topCell, 8)) % 46656).toString(36).toUpperCase().padStart(3, "0"),
        briefCell,
        briefCells,
        cells: cellsArr,
        center: [la, ln],
        status,
        weeks,
        weeksActive,
        trendRatio: ratio,
        recentCount: recent.length,
        totalCount: credible.length,
        typeCounts,
        topType,
        topGroup,
        hourHist,
        peakWindow: win,
        sources,
        nSources,
        topMo,
        linkage,
        series,
        zMax,
        E7,
        P7,
        E7model,
        fc,
        policeShare: wAll ? wPolice / wAll : 0,
        weeksW,
        confidence,
        severity,
        priority,
        linkedCount,
        action: suggestAction(topGroup, topType, win)
      });
    });

    clusters.sort((a, b) => b.priority - a.priority || b.confidence - a.confidence || b.recentCount - a.recentCount);
    const usedIds = {};
    clusters.forEach((c, i) => {
      c.rank = i + 1;
      usedIds[c.id] = (usedIds[c.id] || 0) + 1;
      if (usedIds[c.id] > 1) c.id = c.id + "-" + usedIds[c.id];
    });
    return clusters;
  }

  window.RidaModel = {
    RES,
    RES_BRIEF,
    LEVEL_NAMES,
    LINK_RULES,
    defaultParams,
    mergeParams,
    compute,
    riskAt,
    levelFor,
    envOf,
    getStudyCells,
    getStudySet,
    cellLatLng,
    cellBoundary,
    disk,
    HORIZONS,
    linkRecords,
    leadRank
  };
})();
