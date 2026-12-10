/*
 * Rida: travelling series. Where is a linked series of incidents moving?
 *
 * This tracks PLACES, never people. It does not identify, name or profile
 * anyone; it links incidents that share a recorded method and asks whether
 * the place where they happen is moving.
 *
 * 1. Link. Incidents of the same crime group and method tag (for example
 *    "two people on a two-wheeler") from the last 28 days are joined when
 *    they are within 2 km and 3 days of each other (single linkage).
 * 2. Fit. For each linked series of 5 or more, position is fitted against
 *    time by weighted least squares (weights = trust q): a straight-line
 *    track with a speed and direction, and the scatter around it.
 * 3. Test. A series counts as moving only if its net movement is at least
 *    800 m and the speed is at least 2.5 standard errors from zero, so a
 *    hotspot that just scatters is not mistaken for a moving one.
 * 4. Project. The track is carried forward 72 hours. The likely area for
 *    the next incident at each time is a circle of 2 standard deviations
 *    (in theory about 86% of incidents fall inside; the check in step 6
 *    shows how many really did), combining the usual scatter with the
 *    uncertainty of the speed.
 * 5. Next areas. Cells near the projected track are scored by how close
 *    they are to it and by how often this kind of crime happens there, then
 *    grouped into ~0.7 km² areas with a share of the likelihood each.
 * 6. Check. The same method is run without the last 3 days and its
 *    projection compared with where the series really went.
 * A projection is a trend, not a certainty: it is weakest when a series
 * changes direction, so it should be re-checked every day.
 */
(function () {
  "use strict";
  const U = window.RidaUtil;
  const C = window.RidaCatalog;
  const DAY = 86400000;
  const HOUR = 3600000;

  const LINK_M = 2000;
  const LINK_DAYS = 3;
  const MIN_N = 5;
  const MIN_SPAN_DAYS = 4;
  const MIN_MOVE_M = 800;
  const MIN_Z = 2.5;
  const MAX_RMS_M = 1500;
  const STEPS_H = [12, 24, 36, 48, 60, 72];

  // Local flat coordinates in metres around a reference point.
  function toXY(lat, lng, ref) {
    return [(lng - ref[1]) * 111320 * Math.cos((ref[0] * Math.PI) / 180), (lat - ref[0]) * 110540];
  }
  function toLL(x, y, ref) {
    return [ref[0] + y / 110540, ref[1] + x / (111320 * Math.cos((ref[0] * Math.PI) / 180))];
  }

  // Weighted least squares of x and y against t (days).
  function fit(members, ref) {
    let W = 0, tm = 0, xm = 0, ym = 0;
    const pts = members.map((r) => {
      const xy = toXY(r.lat, r.lng, ref);
      const w = Math.max(0.05, r.q);
      return { t: r.ts / DAY, x: xy[0], y: xy[1], w };
    });
    pts.forEach((p) => {
      W += p.w;
      tm += p.w * p.t;
      xm += p.w * p.x;
      ym += p.w * p.y;
    });
    tm /= W;
    xm /= W;
    ym /= W;
    let stt = 0, stx = 0, sty = 0;
    pts.forEach((p) => {
      stt += p.w * (p.t - tm) * (p.t - tm);
      stx += p.w * (p.t - tm) * (p.x - xm);
      sty += p.w * (p.t - tm) * (p.y - ym);
    });
    const vx = stt > 0 ? stx / stt : 0;
    const vy = stt > 0 ? sty / stt : 0;
    let ss = 0;
    pts.forEach((p) => {
      const rx = p.x - (xm + vx * (p.t - tm));
      const ry = p.y - (ym + vy * (p.t - tm));
      ss += p.w * (rx * rx + ry * ry);
    });
    const n = pts.length;
    // Scatter per axis, with the usual correction for the two fitted terms.
    const s2 = n > 2 ? (ss / W / 2) * (n / (n - 2)) : Infinity;
    // Standard error of the speed: the weights are rescaled to sum to n.
    const se = stt > 0 ? Math.sqrt(s2 / (stt * (n / W))) : Infinity;
    const speed = Math.hypot(vx, vy);
    return { tm, xm, ym, vx, vy, speed, se, s: Math.sqrt(s2), rms: Math.sqrt(ss / W), n, z: se > 0 ? speed / se : 0 };
  }

  function posAt(f, tDays, ref) {
    return toLL(f.xm + f.vx * (tDays - f.tm), f.ym + f.vy * (tDays - f.tm), ref);
  }

  // Radius (m) of the likely area for an incident at time tDays: 2
  // standard deviations, which holds about 86% of a 2-D normal scatter.
  const K_RADIUS = 2;
  function radiusAt(f, tDays) {
    const dt = tDays - f.tm;
    return Math.min(2500, Math.max(300, K_RADIUS * Math.sqrt(f.s * f.s + f.se * f.se * dt * dt)));
  }

  const DIRS = ["north", "north-east", "east", "south-east", "south", "south-west", "west", "north-west"];
  function compass(vx, vy) {
    const deg = ((Math.atan2(vx, vy) * 180) / Math.PI + 360) % 360;
    return { deg, dir: DIRS[Math.round(deg / 45) % 8] };
  }

  // Single-linkage chains of incidents with the same group and method.
  function link(pool) {
    const out = [];
    const byKey = new Map();
    pool.forEach((r) => {
      const k = r.group + "|" + r.mo;
      if (!byKey.has(k)) byKey.set(k, []);
      byKey.get(k).push(r);
    });
    byKey.forEach((list) => {
      list.sort((a, b) => a.ts - b.ts);
      const n = list.length;
      const parent = list.map((_, i) => i);
      const find = (i) => {
        while (parent[i] !== i) {
          parent[i] = parent[parent[i]];
          i = parent[i];
        }
        return i;
      };
      for (let i = 0; i < n; i++) {
        for (let j = i + 1; j < n; j++) {
          if (list[j].ts - list[i].ts > LINK_DAYS * DAY) break;
          if (U.distM(list[i].lat, list[i].lng, list[j].lat, list[j].lng) <= LINK_M) parent[find(j)] = find(i);
        }
      }
      const groups = new Map();
      for (let i = 0; i < n; i++) {
        const r = find(i);
        if (!groups.has(r)) groups.set(r, []);
        groups.get(r).push(list[i]);
      }
      groups.forEach((g) => out.push(g));
    });
    return out;
  }

  function analyse(members, mdl, nowMs) {
    const ref = [members[0].lat, members[0].lng];
    const f = fit(members, ref);
    const spanDays = (members[members.length - 1].ts - members[0].ts) / DAY;
    const moveM = f.speed * spanDays;
    const moving = members.length >= MIN_N && spanDays >= MIN_SPAN_DAYS && moveM >= MIN_MOVE_M && f.z >= MIN_Z && f.rms <= MAX_RMS_M;
    const dir = compass(f.vx, f.vy);
    const nowD = nowMs / DAY;
    const first = posAt(f, members[0].ts / DAY, ref);
    const last = posAt(f, members[members.length - 1].ts / DAY, ref);
    const current = posAt(f, nowD, ref);
    const steps = [0].concat(STEPS_H).map((h) => ({ h, center: posAt(f, nowD + h / 24, ref), r: radiusAt(f, nowD + h / 24) }));
    const recent = members.filter((r) => r.ts >= nowMs - 7 * DAY).length;
    const rate = Math.max(recent / 7, members.length / Math.max(7, spanDays));
    return { f, ref, spanDays, moveM, moving, dir, first, last, current, steps, ratePerDay: rate, expected72: rate * 3 };
  }

  // Score the cells near the projected track and group them into areas.
  function nextAreas(a, group, mdl) {
    const cells = new Map();
    const reach = Math.max(...a.steps.map((s) => s.r)) * 1.6;
    const centre = a.steps[Math.floor(a.steps.length / 2)].center;
    const k = Math.min(12, Math.ceil((reach + U.distM(a.steps[0].center[0], a.steps[0].center[1], a.steps[a.steps.length - 1].center[0], a.steps[a.steps.length - 1].center[1])) / 348));
    const ring = window.RidaModel.disk(h3.latLngToCell(centre[0], centre[1], 9), k);
    // How often this kind of crime happens in a cell, relative to the city.
    let muMean = 0;
    let nMu = 0;
    mdl.cells.forEach((v) => {
      muMean += v.mu[group] || 0;
      nMu++;
    });
    muMean = nMu ? muMean / nMu : 1e-9;
    const study = window.RidaModel.getStudySet();
    let total = 0;
    ring.forEach((c) => {
      if (!study.has(c)) return;
      const p = window.RidaModel.cellLatLng(c);
      let s = 0;
      a.steps.slice(1).forEach((st) => {
        const d = U.distM(p[0], p[1], st.center[0], st.center[1]);
        s += Math.exp(-(d * d) / (2 * st.r * st.r)) / (st.r * st.r);
      });
      if (s <= 0) return;
      const v = mdl.cells.get(c);
      const suit = Math.sqrt(((v ? v.mu[group] || 0 : 0) + 0.2 * muMean) / muMean);
      const score = s * suit;
      cells.set(c, score);
      total += score;
    });
    const areas = new Map();
    cells.forEach((sc, c) => {
      const par = h3.cellToParent(c, 8);
      areas.set(par, (areas.get(par) || 0) + sc / total);
    });
    const list = Array.from(areas.entries())
      .map(([cell, share]) => ({ cell, share, center: window.RidaModel.cellLatLng(cell) }))
      .sort((x, y) => y.share - x.share);
    list.forEach((x) => {
      x.landmark = window.RidaInsights.nearestLandmark(x.center[0], x.center[1]);
      x.where = whereLabel(x.center);
    });
    return { areas: list, cells };
  }

  // Run the method without the last `days` days and see whether the series'
  // incidents in those days fell inside the projected areas.
  function check(members, mdl, nowMs, days) {
    const cut = nowMs - days * DAY;
    const before = members.filter((r) => r.ts <= cut);
    const after = members.filter((r) => r.ts > cut);
    if (before.length < MIN_N || !after.length) return null;
    const a = analyse(before, mdl, cut);
    if (!a.moving) return { held: after.length, inside: null, note: "Without the last " + days + " days the series did not yet count as moving." };
    let inside = 0;
    let errSum = 0;
    let stillSum = 0;
    after.forEach((r) => {
      const t = r.ts / DAY;
      const p = posAt(a.f, t, a.ref);
      const d = U.distM(r.lat, r.lng, p[0], p[1]);
      errSum += d;
      // Compare with assuming it stays where it last was.
      stillSum += U.distM(r.lat, r.lng, a.last[0], a.last[1]);
      if (d <= radiusAt(a.f, t)) inside++;
    });
    return { held: after.length, inside, meanErrM: errSum / after.length, stillErrM: stillSum / after.length, days };
  }

  function detect(mdl, opts) {
    opts = opts || {};
    const now = mdl.now;
    const from = now - (opts.days || 28) * DAY;
    const pool = mdl.incidents.filter((r) => r.ts >= from && r.q >= 0.5 && r.mo && r.group !== "violent");
    const chains = link(pool).filter((g) => g.length >= MIN_N);
    const out = [];
    chains.forEach((members) => {
      members.sort((x, y) => x.ts - y.ts);
      const a = analyse(members, mdl, now);
      const typeCounts = {};
      members.forEach((r) => (typeCounts[r.kind] = (typeCounts[r.kind] || 0) + 1));
      const topType = Object.keys(typeCounts).sort((x, y) => typeCounts[y] - typeCounts[x])[0];
      const hourHist = new Array(24).fill(0);
      members.forEach((r) => hourHist[new Date(r.ts).getHours()]++);
      const s = {
        members,
        group: members[0].group,
        mo: members[0].mo,
        topType,
        n: members.length,
        hourHist,
        police: members.filter((r) => r.sources.some((x) => x !== "app")).length,
        since: members[0].ts,
        latest: members[members.length - 1].ts
      };
      Object.assign(s, a);
      if (a.moving) {
        Object.assign(s, nextAreas(a, s.group, mdl));
        s.check = check(members, mdl, now, 3);
      }
      out.push(s);
    });
    const moving = out.filter((s) => s.moving).sort((x, y) => y.n - x.n);
    moving.forEach((s, i) => {
      s.id = "S" + (i + 1);
      s.fromLandmark = window.RidaInsights.nearestLandmark(s.first[0], s.first[1]);
      s.nowLandmark = window.RidaInsights.nearestLandmark(s.current[0], s.current[1]);
    });
    return { moving, stationary: out.filter((s) => !s.moving), linked: out.length };
  }

  // "600 m south-west of Koramangala", or just "Koramangala" when close.
  function whereLabel(p) {
    let best = null;
    let bd = Infinity;
    C.LANDMARKS.forEach((l) => {
      const d = U.distM(p[0], p[1], l.lat, l.lng);
      if (d < bd) {
        bd = d;
        best = l;
      }
    });
    if (!best) return "";
    if (bd < 350) return best.name;
    const dx = (p[1] - best.lng) * 111320 * Math.cos((best.lat * Math.PI) / 180);
    const dy = (p[0] - best.lat) * 110540;
    return (bd < 950 ? Math.round(bd / 100) * 100 + " m " : (bd / 1000).toFixed(1) + " km ") + compass(dx, dy).dir + " of " + best.name;
  }

  function label(s) {
    const t = C.TYPES[s.topType];
    return (t ? t.label : s.topType) + (s.mo && C.MO[s.mo] ? ", " + C.MO[s.mo].toLowerCase() : "");
  }

  window.RidaSeries = { detect, label, whereLabel, STEPS_H, LINK_M, LINK_DAYS, MIN_MOVE_M, MIN_Z, K_RADIUS };
})();
