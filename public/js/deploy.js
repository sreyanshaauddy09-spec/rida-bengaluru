/*
 * Rida: patrol placement for a shift, from the officers on duty.
 *
 * Input: officers available for patrol, how many of them are women, and
 * how many two-wheelers and patrol vehicles there are. Crews: a vehicle
 * takes 3 officers, a two-wheeler 2, and everyone else walks in pairs.
 * Women officers go one per foot pair first, so harassment-heavy places
 * can get a pair with a woman officer.
 *
 * Value of a ~200 m cell for the shift = expected incidents in it during
 * the shift, weighted by severity (street crime 5, harassment 3, violent 10).
 * Optionally, a moving series adds its expected incidents for the shift
 * along its projected path (see series.js), at half weight because a
 * projection is less certain than a place's own record.
 *
 * Each unit "reaches" the cells within its radius (foot 300 m, two-wheeler
 * 800 m, vehicle 1.5 km) with a planning weight (0.5, 0.35, 0.2) that says
 * how much of that area one unit can watch. Overlapping units add with
 * diminishing returns: 1 - (1 - e1)(1 - e2)... Units are placed one at a
 * time where they add the most (greedy maximum coverage, which is within
 * 63% of the best possible plan for this kind of objective): vehicles
 * first, then two-wheelers, then foot pairs, pairs with a woman officer
 * first on harassment-heavy places. Two units of the same kind are kept at
 * least one reach apart (foot pairs 400 m), so they don't stack on one
 * corner.
 *
 * Each unit gets up to 3 stops inside its reach and the 2-hour window of
 * the shift when its area is busiest. Hot-spot patrol studies (the "Koper
 * curve") suggest stops of 10 to 15 minutes, moving between stops in an
 * unpredictable order.
 *
 * Reported: expected incidents within reach of a unit, as a share of the
 * whole city's expected incidents for the shift, compared with the same
 * units spread evenly across the city. The radii and weights are planning
 * assumptions, not measured effects; they can be changed below.
 */
(function () {
  "use strict";
  const U = window.RidaUtil;
  const C = window.RidaCatalog;
  const M = window.RidaModel;

  const TYPES = {
    foot: { label: "Foot pair", crew: 2, radiusM: 300, weight: 0.5, short: "F" },
    bike: { label: "Two-wheeler", crew: 2, radiusM: 800, weight: 0.35, short: "B" },
    car: { label: "Patrol vehicle", crew: 3, radiusM: 1500, weight: 0.2, short: "V" }
  };
  const DEFAULTS = { officers: 60, women: 12, bikes: 10, cars: 6 };
  const SPACING = 348; // metres between neighbouring res-9 cell centres
  const SERIES_WEIGHT = 0.5;
  const MIN_GAP_ANY_M = 250;

  // Crews from the officers on duty. Vehicles and two-wheelers are crewed
  // first (as many as there are officers for), the rest walk in pairs.
  function crews(input) {
    const officers = Math.max(0, Math.floor(input.officers || 0));
    let left = officers;
    const cars = Math.min(Math.max(0, Math.floor(input.cars || 0)), Math.floor(left / TYPES.car.crew));
    left -= cars * TYPES.car.crew;
    const bikes = Math.min(Math.max(0, Math.floor(input.bikes || 0)), Math.floor(left / TYPES.bike.crew));
    left -= bikes * TYPES.bike.crew;
    const foot = Math.floor(left / TYPES.foot.crew);
    left -= foot * TYPES.foot.crew;
    const women = Math.min(Math.max(0, Math.floor(input.women || 0)), officers);
    const footWithWoman = Math.min(foot, women);
    const notes = [];
    if (cars < (input.cars || 0)) notes.push("Only " + cars + " of " + input.cars + " vehicles can be crewed with " + officers + " officers.");
    if (bikes < (input.bikes || 0)) notes.push("Only " + bikes + " of " + input.bikes + " two-wheelers can be crewed.");
    if (left) notes.push(left + " officer" + (left > 1 ? "s are" : " is") + " left over (pairs need two).");
    return { officers, cars, bikes, foot, women, footWithWoman, spare: left, notes };
  }

  // Severity-weighted expected incidents per cell for the shift, and the
  // harassment part of it.
  function cellValues(mdl) {
    const study = M.getStudySet();
    const sev = {};
    Object.keys(mdl.params.groups).forEach((g) => (sev[g] = mdl.params.groups[g].severity));
    const list = [];
    let total = 0;
    let totalE = 0;
    mdl.cells.forEach((v, c) => {
      if (!study.has(c)) return;
      let val = 0;
      let e = 0;
      Object.keys(sev).forEach((g) => {
        const lam = v.parts[g] ? v.parts[g].lamShift : 0;
        val += sev[g] * lam;
        e += lam;
      });
      const har = sev.harassment * (v.parts.harassment ? v.parts.harassment.lamShift : 0);
      const p = M.cellLatLng(c);
      list.push({ cell: c, lat: p[0], lng: p[1], val, e, har, v });
      total += val;
      totalE += e;
    });
    // Cells with no data at all still carry the city's floor rate.
    const empty = Math.max(0, mdl.nStudy - list.length);
    let floorVal = 0;
    let floorE = 0;
    Object.keys(sev).forEach((g) => {
      let lam = 0;
      mdl.shift.hours.forEach((h) => (lam += (1 - mdl.params.groups[g].alpha) * mdl.floorMu[g] * mdl.profiles[g][h]));
      floorVal += sev[g] * lam;
      floorE += lam;
    });
    return { list, total: total + empty * floorVal, totalE: totalE + empty * floorE };
  }

  // Cells within radius of each candidate cell, by index into list.
  function neighbourIndex(list, radiusM, candidates) {
    const pos = new Map(list.map((x, i) => [x.cell, i]));
    const k = Math.max(1, Math.ceil(radiusM / SPACING));
    const out = new Map();
    candidates.forEach((i) => out.set(i, cellsNear(list, list[i], radiusM, k, pos)));
    return out;
  }

  function cellsNear(list, x, radiusM, k, pos) {
    {
      const out = [];
      M.disk(x.cell, k).forEach((c) => {
        const j = pos.get(c);
        if (j == null) return;
        if (U.fastDistM(x.lat, x.lng, list[j].lat, list[j].lng) <= radiusM) out.push(j);
      });
      return out;
    }
  }

  function plan(mdl, input, opts) {
    opts = opts || {};
    const types = opts.types || TYPES;
    const cr = crews(Object.assign({}, DEFAULTS, input));
    const cv = cellValues(mdl);
    const list = cv.list;
    // Moving series: their expected incidents this shift, spread over the
    // cells of their projected path in proportion to the projection.
    const added = [];
    if (opts.series && opts.series.moving) {
      const idx = new Map(list.map((x, i) => [x.cell, i]));
      opts.series.moving.forEach((sr) => {
        if (!sr.cells) return;
        let inShift = 0;
        mdl.shift.hours.forEach((h) => (inShift += sr.hourHist[h]));
        const eShift = (SERIES_WEIGHT * sr.ratePerDay * inShift) / Math.max(1, sr.n);
        let tot = 0;
        sr.cells.forEach((sc) => (tot += sc));
        if (!tot || !eShift) return;
        const sev = mdl.params.groups[sr.group].severity;
        sr.cells.forEach((sc, c) => {
          const i = idx.get(c);
          if (i == null) return;
          const e = (eShift * sc) / tot;
          list[i].e += e;
          list[i].val += sev * e;
          if (sr.group === "harassment") list[i].har += sev * e;
        });
        cv.total += sev * eShift;
        cv.totalE += eShift;
        added.push({ id: sr.id, e: eShift });
      });
    }
    const n = list.length;
    const keep = new Float64Array(n).fill(1); // share of each cell not yet watched
    // Candidate places: the busiest cells (where a unit could stand). Every
    // cell still counts towards what a unit reaches.
    const candidates = list
      .map((x, i) => i)
      .sort((a, b) => list[b].val - list[a].val)
      .slice(0, Math.min(n, opts.candidates || 900));
    const near = {};
    Object.keys(types).forEach((t) => (near[t] = neighbourIndex(list, types[t].radiusM, candidates)));
    const units = [];
    const gapM = { foot: 400 };
    // Candidate places too close to a unit already placed: any unit within
    // MIN_GAP_ANY_M, or a unit of the same kind within its gap.
    const blockedAll = new Uint8Array(n);
    const blockedType = {};
    Object.keys(types).forEach((t) => (blockedType[t] = new Uint8Array(n)));

    function place(type, count, valueOf, withWoman) {
      const t = types[type];
      const gap = gapM[type] || t.radiusM;
      const vals = new Float64Array(n);
      for (let i = 0; i < n; i++) vals[i] = valueOf(list[i]);
      const blocked = blockedType[type];
      for (let u = 0; u < count; u++) {
        let best = -1;
        let bestGain = 0;
        for (let c = 0; c < candidates.length; c++) {
          const i = candidates[c];
          if (blockedAll[i] || blocked[i]) continue;
          let gain = 0;
          const nb = near[type].get(i);
          for (let k = 0; k < nb.length; k++) gain += vals[nb[k]] * keep[nb[k]];
          gain *= t.weight;
          if (gain > bestGain) {
            bestGain = gain;
            best = i;
          }
        }
        if (best < 0) break;
        near[type].get(best).forEach((j) => (keep[j] *= 1 - t.weight));
        units.push({ type, best, withWoman: !!withWoman });
        const b = list[best];
        for (let c = 0; c < candidates.length; c++) {
          const i = candidates[c];
          const d = U.fastDistM(b.lat, b.lng, list[i].lat, list[i].lng);
          if (d < MIN_GAP_ANY_M) blockedAll[i] = 1;
          if (d < gap) blocked[i] = 1;
        }
      }
    }

    // Vehicles first (they cover the most ground), then two-wheelers, then
    // foot pairs on the hottest corners, pairs with a woman officer first
    // on harassment-heavy places. Extra officers then only ever add reach.
    place("car", cr.cars, (x) => x.val, false);
    place("bike", cr.bikes, (x) => x.val, false);
    place("foot", cr.footWithWoman, (x) => x.val + x.har, true);
    place("foot", cr.foot - cr.footWithWoman, (x) => x.val, false);

    // Describe each unit: stops, busiest window, what it covers.
    const counters = { foot: 0, bike: 0, car: 0 };
    const out = units.map((u) => {
      const t = types[u.type];
      const x = list[u.best];
      const nb = near[u.type].get(u.best);
      counters[u.type]++;
      // Stops: the best cell and up to two more in reach, at least 250 m
      // from each other.
      const ranked = nb
        .filter((j) => U.fastDistM(x.lat, x.lng, list[j].lat, list[j].lng) <= Math.max(300, 0.6 * t.radiusM))
        .sort((a, b) => list[b].val - list[a].val);
      const stops = [];
      for (const j of ranked) {
        if (stops.length >= 3) break;
        if (list[j].val <= 0) break;
        if (stops.every((s) => U.fastDistM(s.lat, s.lng, list[j].lat, list[j].lng) >= 250)) stops.push(list[j]);
      }
      if (!stops.length) stops.push(x);
      // Busiest 2 hours of the shift for the cells it reaches.
      const hrs = mdl.shift.hours;
      const byHour = hrs.map((h) => {
        let s = 0;
        nb.forEach((j) => {
          const v = list[j].v;
          Object.keys(mdl.params.groups).forEach((g) => {
            const p = v.parts[g];
            if (!p) return;
            s += mdl.params.groups[g].severity * (p.base * mdl.profiles[g][h] * p.envMult + p.boost);
          });
        });
        return s;
      });
      let w = 0;
      for (let i = 1; i < hrs.length - 1; i++) if (byHour[i] + byHour[i + 1] > byHour[w] + byHour[w + 1]) w = i;
      let e = 0;
      let har = 0;
      let val = 0;
      nb.forEach((j) => {
        e += list[j].e;
        har += list[j].har;
        val += list[j].val;
      });
      const lm = window.RidaInsights.nearestLandmark(x.lat, x.lng);
      return {
        id: t.short + counters[u.type],
        type: u.type,
        label: t.label,
        crew: t.crew,
        withWoman: u.withWoman,
        cell: x.cell,
        center: [x.lat, x.lng],
        radiusM: t.radiusM,
        stops: stops.map((s) => ({ cell: s.cell, center: [s.lat, s.lng], where: window.RidaSeries ? window.RidaSeries.whereLabel([s.lat, s.lng]) : "" })),
        where: window.RidaSeries ? window.RidaSeries.whereLabel([x.lat, x.lng]) : "",
        window: [hrs[w], (hrs[w] + 2) % 24],
        expected: e,
        harassmentShare: val > 0 ? har / val : 0,
        landmark: lm
      };
    });

    // Reach: cells within the radius of at least one unit.
    const reached = new Uint8Array(n);
    units.forEach((u) => near[u.type].get(u.best).forEach((j) => (reached[j] = 1)));
    let reachE = 0;
    let reachVal = 0;
    let reachCells = 0;
    for (let i = 0; i < n; i++)
      if (reached[i]) {
        reachE += list[i].e;
        reachVal += list[i].val;
        reachCells++;
      }

    // The same units spread evenly: points as far apart as possible across
    // the city (farthest-point sampling over the study area), vehicles first.
    const even = evenSpread(units.map((u) => u.type), types);
    let evenE = 0;
    let evenVal = 0;
    const evenSet = new Uint8Array(n);
    const pos = new Map(list.map((x, i) => [x.cell, i]));
    even.forEach((p) => {
      const t = types[p.type];
      const k = Math.max(1, Math.ceil(t.radiusM / SPACING));
      M.disk(p.cell, k).forEach((c) => {
        const j = pos.get(c);
        if (j == null || evenSet[j]) return;
        if (U.fastDistM(p.lat, p.lng, list[j].lat, list[j].lng) > t.radiusM) return;
        evenSet[j] = 1;
        evenE += list[j].e;
        evenVal += list[j].val;
      });
    });

    // Clusters with a unit inside their cells or within reach.
    const reachedCells = new Set();
    for (let i = 0; i < n; i++) if (reached[i]) reachedCells.add(list[i].cell);
    const clusters = mdl.clusters.map((cl) => ({ id: cl.id, rank: cl.rank, covered: cl.cells.some((c) => reachedCells.has(c)) }));

    const cellArea = 0.105; // km², average res-9 cell
    return {
      crews: cr,
      units: out,
      totalE: cv.totalE,
      totalVal: cv.total,
      reachE,
      reachShare: cv.totalE ? reachE / cv.totalE : 0,
      reachValShare: cv.total ? reachVal / cv.total : 0,
      areaKm2: reachCells * cellArea,
      areaShare: reachCells / mdl.nStudy,
      even: { e: evenE, share: cv.totalE ? evenE / cv.totalE : 0, valShare: cv.total ? evenVal / cv.total : 0 },
      clustersCovered: clusters.filter((c) => c.covered).length,
      seriesAdded: added,
      clusters,
      shift: mdl.shift,
      types
    };
  }

  // Deterministic farthest-point sampling over the study cells.
  const evenCache = new Map();
  let evenPoints = null;
  function evenSpread(typesInOrder, types) {
    const order = { car: 0, bike: 1, foot: 2 };
    const sorted = typesInOrder.slice().sort((a, b) => order[a] - order[b]);
    const key = sorted.join(",");
    if (evenCache.has(key)) return evenCache.get(key);
    // Res-8 centres keep this quick (about 1/7 as many points).
    if (!evenPoints)
      evenPoints = Array.from(new Set(M.getStudyCells().map((c) => h3.cellToParent(c, 8)))).map((c) => {
        const centre = h3.cellToCenterChild(c, 9);
        const p = h3.cellToLatLng(centre);
        return { cell: centre, lat: p[0], lng: p[1] };
      });
    const pts = evenPoints;
    const out = [];
    const dmin = new Float64Array(pts.length).fill(Infinity);
    let lat0 = 0;
    let lng0 = 0;
    pts.forEach((p) => {
      lat0 += p.lat;
      lng0 += p.lng;
    });
    lat0 /= pts.length;
    lng0 /= pts.length;
    // Start nearest the middle of the city.
    let cur = 0;
    let bd = Infinity;
    pts.forEach((p, i) => {
      const d = U.fastDistM(p.lat, p.lng, lat0, lng0);
      if (d < bd) {
        bd = d;
        cur = i;
      }
    });
    sorted.forEach((type) => {
      const p = pts[cur];
      out.push({ type, cell: p.cell, lat: p.lat, lng: p.lng });
      let far = 0;
      let fd = -1;
      for (let i = 0; i < pts.length; i++) {
        const d = U.fastDistM(p.lat, p.lng, pts[i].lat, pts[i].lng);
        if (d < dmin[i]) dmin[i] = d;
        if (dmin[i] > fd) {
          fd = dmin[i];
          far = i;
        }
      }
      cur = far;
    });
    evenCache.set(key, out);
    return out;
  }

  window.RidaDeploy = { plan, crews, TYPES, DEFAULTS, SERIES_WEIGHT };
})();
