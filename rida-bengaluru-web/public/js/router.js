/*
 * Rida: safe routes on the street network (see roadgraph.js).
 *
 * Every street segment takes the risk level of the ~200 m cells it passes
 * through for the chosen time of day. A route's cost is its travel time,
 * raised wherever it passes risk, with s = "how much should safety count"
 * (0 to 1):
 *     Elevated cell                 x (1 + kE s), kE from 8 down to 1.6
 *     High cell                     x (1 + 15 s)
 *     Very high cell                x (1 + 40 s)
 *     next to a High or Very high   x (1 + 0.6 s)
 * High and Very high cells are not used at all on the Safest style (any s
 * above 0) and on every style from s = 0.75 up, unless the trip starts or
 * ends inside one or there is no other way.
 *
 * Safest: Elevated cells are avoided as hard as the detour allows. The
 * search runs with kE = 8, then 3.5, then 1.6, and keeps the strongest whose
 * travel time is at most 30% more than with kE = 1.6.
 *
 * Turns: the search follows the street you arrived on (edge-based A*), so
 * each real turn costs a few seconds, more on the Safest style: over 35
 * degrees at a junction, or a sharp corner (over 60 degrees) where a street
 * bends. Routes come out straighter, with fewer changes of street. Gentle
 * bends along one road cost nothing. U-turns are allowed only at dead ends.
 *
 * A route style then raises or lowers the cost by kind of street; Safest
 * prefers main roads (busier and better lit) over lanes and footpaths.
 *
 * Alternatives use the penalty method: after each route is found, its
 * streets cost 1.6 times more and the search runs again. A new route is
 * kept if it shares at most 70% of its length with every route already kept
 * and costs at most 40% more than the best one. The fastest route is always
 * worked out too, so the cost of safety is visible.
 */
(function () {
  "use strict";
  const U = window.RidaUtil;
  const RG = window.RidaRoadGraph;
  const M = window.RidaModel;

  const RAD = Math.PI / 180;
  const HARD_FROM = 0.75;
  const K = { elevated: 1.6, high: 15, veryHigh: 40, near: 0.6 };
  // Safest: Elevated weights tried from strongest down, and the extra
  // travel time allowed for avoiding Elevated cells.
  const YELLOW_TIERS = [8, 3.5, 1.6];
  const CFG = { yellowBudget: 1.3 };
  // Seconds added per real turn, by travel mode: [Safest, other styles].
  const TURN_S = { walk: [36, 5], cycle: [28, 4], car: [44, 8], twowheeler: [40, 7] };
  const TURN_MIN = (35 * Math.PI) / 180;
  const TURN_SHARP = (100 * Math.PI) / 180;
  const TURN_CORNER = (60 * Math.PI) / 180;

  // Red cells are off limits on Safest (any safety above 0), and on every
  // style once safety reaches HARD_FROM.
  function isHard(style, safety) {
    return safety >= HARD_FROM || (style === "safest" && safety > 0);
  }
  const VMAX = { walk: 1.3, cycle: 16 / 3.6, car: 60 / 3.6, twowheeler: 66 / 3.6 };

  // Route styles. `mult(way, green)` scales a street's cost; `floor` is the
  // smallest multiplier the style can give (keeps the A* estimate honest).
  const STYLES = {
    safest: {
      label: "Safest",
      blurb: "Rida's default: never through red areas, around yellow ones where the detour is sensible, on straight, busy roads with few turns.",
      floor: 0.9,
      mult: (w) => {
        if (w.main) return 0.9;
        if (w.cls === "tertiary" || w.cls === "tertiary_link") return 0.95;
        if (w.cls === "service" || w.cls === "track") return 1.15;
        if (w.cls === "footway" || w.cls === "path" || w.cls === "pedestrian" || w.cls === "cycleway" || w.cls === "steps") return 1.2;
        return 1;
      }
    },
    scenic: {
      label: "Scenic",
      blurb: "Prefers streets beside parks, gardens and water; avoids big roads.",
      floor: 0.55,
      mult: (w, g) => {
        let f = 1 - 0.45 * g;
        if (w.cls === "trunk" || w.cls === "trunk_link" || w.cls === "primary" || w.cls === "primary_link" || w.cls === "motorway" || w.cls === "motorway_link") f *= 1.3;
        else if (w.cls === "secondary" || w.cls === "secondary_link") f *= 1.1;
        return f;
      }
    },
    quiet: {
      label: "Quiet streets",
      blurb: "Prefers residential lanes and paths over busy roads.",
      floor: 0.8,
      mult: (w) => {
        if (w.quiet) return 0.8;
        if (w.cls === "secondary" || w.cls === "secondary_link") return 1.35;
        if (w.cls === "primary" || w.cls === "primary_link") return 1.6;
        if (w.cls === "trunk" || w.cls === "trunk_link" || w.cls === "motorway" || w.cls === "motorway_link") return 2;
        return 1;
      }
    },
    main: {
      label: "Main roads",
      blurb: "Prefers busy, well-used roads where more people are around.",
      floor: 0.75,
      mult: (w) => {
        if (w.main) return 0.75;
        if (w.cls === "tertiary" || w.cls === "tertiary_link") return 0.9;
        if (w.cls === "unclassified") return 1.05;
        if (w.cls === "footway" || w.cls === "path" || w.cls === "pedestrian" || w.cls === "cycleway" || w.cls === "track" || w.cls === "steps") return 1.6;
        return 1.3;
      }
    }
  };

  // ---------- risk on each street segment ----------
  // Lengths through Elevated (L1), High (L2) and Very high (L3) cells, and
  // whether the segment touches a cell next to a High or Very high one.
  function annotate(G, mdl) {
    G._ann = G._ann || new WeakMap();
    const hit = G._ann.get(mdl);
    if (hit) return hit;
    const t0 = performance.now();
    const red = new Set();
    mdl.cells.forEach((v) => {
      if (v.level >= 2) red.add(v.cell);
    });
    const near = new Set();
    red.forEach((c) => M.disk(c, 1).forEach((x) => {
      if (!red.has(x)) near.add(x);
    }));
    const m = G.m;
    const L1 = new Float32Array(m);
    const L2 = new Float32Array(m);
    const L3 = new Float32Array(m);
    const nearRed = new Uint8Array(m);
    const maxL = new Uint8Array(m);
    // The cell of every node is the same for every model, so it is worked
    // out once per street network.
    if (!G._ncell) {
      G._ncell = new Array(G.n);
      for (let v = 0; v < G.n; v++) G._ncell[v] = h3.latLngToCell(G.lat[v], G.lng[v], M.RES);
    }
    const ncell = G._ncell;
    const levelOf = (c) => {
      const v = mdl.cells.get(c);
      return v ? v.level : 0;
    };
    for (let s = 0; s < m; s++) {
      const a = G.sa[s];
      const b = G.sb[s];
      const len = G.slen[s];
      // Most segments are short and lie in one cell: no sampling needed.
      if (len <= 60 && ncell[a] === ncell[b]) {
        const c = ncell[a];
        const lv = levelOf(c);
        if (lv === 1) L1[s] = len;
        else if (lv === 2) L2[s] = len;
        else if (lv === 3) L3[s] = len;
        maxL[s] = lv;
        if (near.has(c)) nearRed[s] = 1;
        continue;
      }
      const k = Math.max(1, Math.ceil(len / 25));
      const part = len / k;
      for (let j = 0; j < k; j++) {
        const t = (j + 0.5) / k;
        const c = h3.latLngToCell(G.lat[a] + (G.lat[b] - G.lat[a]) * t, G.lng[a] + (G.lng[b] - G.lng[a]) * t, M.RES);
        const lv = levelOf(c);
        if (lv === 1) L1[s] += part;
        else if (lv === 2) L2[s] += part;
        else if (lv === 3) L3[s] += part;
        if (lv > maxL[s]) maxL[s] = lv;
        if (near.has(c)) nearRed[s] = 1;
      }
    }
    const ann = { L1, L2, L3, nearRed, maxL, red, ms: Math.round(performance.now() - t0) };
    G._ann.set(mdl, ann);
    return ann;
  }

  // ---------- search ----------
  // Cost of crossing segment `s` in direction `fwd`, or -1 if not allowed.
  function costFn(G, ann, o) {
    const mode = o.mode;
    // o.plain: travel time only (the fastest route), no style at all.
    const st = o.plain ? null : STYLES[o.style] || STYLES.safest;
    const sv = o.safety;
    const k1 = (o.kE != null ? o.kE : K.elevated) * sv;
    const k2 = (o.soft ? 30 : K.high) * sv;
    const k3 = (o.soft ? 80 : K.veryHigh) * sv;
    const kn = K.near * sv;
    const hard = o.hard;
    const exempt = o.exempt;
    const pen = o.pen;
    const ways = G.ways;
    return function (s, fwd) {
      const w = ways[G.sway[s]];
      const v = w[mode];
      if (!v) return -1;
      const ow = mode === "walk" ? 0 : mode === "cycle" ? w.bikeOneway : w.oneway;
      if ((ow === 1 && !fwd) || (ow === -1 && fwd)) return -1;
      if (hard && ann.maxL[s] >= 2 && !(exempt && exempt[s])) return -1;
      const len = G.slen[s];
      let c = len / v;
      if (sv > 0) {
        const l1 = ann.L1[s];
        const l2 = ann.L2[s];
        const l3 = ann.L3[s];
        c *= (len + l1 * k1 + l2 * k2 + l3 * k3) / len;
        if (ann.nearRed[s]) c *= 1 + kn;
      }
      if (st) c *= st.mult(w, G.sgreen[s]);
      if (pen) c *= pen[s];
      return c;
    };
  }

  // Binary heap of (priority, node).
  function Heap(cap) {
    this.k = new Float64Array(cap);
    this.v = new Int32Array(cap);
    this.n = 0;
  }
  Heap.prototype.push = function (key, val) {
    if (this.n >= this.k.length) {
      const k = new Float64Array(this.k.length * 2);
      k.set(this.k);
      const v = new Int32Array(this.v.length * 2);
      v.set(this.v);
      this.k = k;
      this.v = v;
    }
    let i = this.n++;
    const K_ = this.k;
    const V = this.v;
    while (i > 0) {
      const p = (i - 1) >> 1;
      if (K_[p] <= key) break;
      K_[i] = K_[p];
      V[i] = V[p];
      i = p;
    }
    K_[i] = key;
    V[i] = val;
  };
  Heap.prototype.pop = function () {
    const K_ = this.k;
    const V = this.v;
    const top = V[0];
    const n = --this.n;
    if (n > 0) {
      const key = K_[n];
      const val = V[n];
      let i = 0;
      for (;;) {
        let c = 2 * i + 1;
        if (c >= n) break;
        if (c + 1 < n && K_[c + 1] < K_[c]) c++;
        if (K_[c] >= key) break;
        K_[i] = K_[c];
        V[i] = V[c];
        i = c;
      }
      K_[i] = key;
      V[i] = val;
    }
    return top;
  };

  function astar(G, src, dst, cost, hPerM) {
    const n = G.n;
    const g = new Float64Array(n).fill(Infinity);
    const via = new Int32Array(n).fill(-1);
    const done = new Uint8Array(n);
    const tl = G.lat[dst];
    const tn = G.lng[dst];
    const kx = Math.cos(tl * RAD) * 111320;
    const h = (v) => {
      const x = (G.lng[v] - tn) * kx;
      const y = (G.lat[v] - tl) * 110540;
      return Math.sqrt(x * x + y * y) * hPerM;
    };
    const heap = new Heap(1024);
    g[src] = 0;
    heap.push(h(src), src);
    let expanded = 0;
    while (heap.n) {
      const v = heap.pop();
      if (done[v]) continue;
      done[v] = 1;
      expanded++;
      if (v === dst) break;
      const gv = g[v];
      for (let e = G.off[v]; e < G.off[v + 1]; e++) {
        const u = G.hTo[e];
        if (done[u]) continue;
        const c = cost(G.hSeg[e], G.hFwd[e] === 1);
        if (c < 0) continue;
        const ng = gv + c;
        if (ng < g[u]) {
          g[u] = ng;
          via[u] = e;
          heap.push(ng + h(u), u);
        }
      }
    }
    if (g[dst] === Infinity) return null;
    const segs = [];
    const fwds = [];
    const nodes = [dst];
    let v = dst;
    while (v !== src) {
      const e = via[v];
      const s = G.hSeg[e];
      const fwd = G.hFwd[e] === 1;
      segs.push(s);
      fwds.push(fwd);
      v = fwd ? G.sa[s] : G.sb[s];
      nodes.push(v);
    }
    segs.reverse();
    fwds.reverse();
    nodes.reverse();
    return { segs, fwds, nodes, cost: g[dst], expanded };
  }

  // Direction of every half-edge (radians, east of north), kept per network.
  function bearings(G) {
    if (G._brg) return G._brg;
    const b = new Float32Array(2 * G.m);
    for (let v = 0; v < G.n; v++) {
      const kx = Math.cos(G.lat[v] * RAD);
      for (let e = G.off[v]; e < G.off[v + 1]; e++) {
        const u = G.hTo[e];
        b[e] = Math.atan2((G.lng[u] - G.lng[v]) * kx, G.lat[u] - G.lat[v]);
      }
    }
    G._brg = b;
    return b;
  }

  // Extra cost of turning from half-edge e onto half-edge f at node u: at
  // a junction any turn over 35 degrees counts; where a street just bends
  // (two segments meet), only a sharp corner over 60 degrees does, so going
  // round a block costs as much as turning at a junction.
  function turnCost(G, brg, e, f, u, turnS) {
    if (!turnS) return 0;
    let a = Math.abs(brg[f] - brg[e]);
    if (a > Math.PI) a = 2 * Math.PI - a;
    const junction = G.off[u + 1] - G.off[u] >= 3;
    if (a <= (junction ? TURN_MIN : TURN_CORNER)) return 0;
    return a >= TURN_SHARP ? turnS * 1.6 : turnS;
  }

  // A* over half-edges, so the cost of a turn depends on the street you
  // arrived on. Returns the same shape as astar().
  function astarTurns(G, src, dst, cost, hPerM, turnS) {
    const H = 2 * G.m;
    const g = new Float64Array(H).fill(Infinity);
    const via = new Int32Array(H).fill(-1);
    const done = new Uint8Array(H);
    const brg = bearings(G);
    const tl = G.lat[dst];
    const tn = G.lng[dst];
    const kx = Math.cos(tl * RAD) * 111320;
    const h = (v) => {
      const x = (G.lng[v] - tn) * kx;
      const y = (G.lat[v] - tl) * 110540;
      return Math.sqrt(x * x + y * y) * hPerM;
    };
    const heap = new Heap(2048);
    for (let f = G.off[src]; f < G.off[src + 1]; f++) {
      const c = cost(G.hSeg[f], G.hFwd[f] === 1);
      if (c < 0) continue;
      if (c < g[f]) {
        g[f] = c;
        via[f] = -2;
        heap.push(c + h(G.hTo[f]), f);
      }
    }
    let goal = -1;
    let expanded = 0;
    while (heap.n) {
      const e = heap.pop();
      if (done[e]) continue;
      done[e] = 1;
      expanded++;
      const u = G.hTo[e];
      if (u === dst) {
        goal = e;
        break;
      }
      const ge = g[e];
      const se = G.hSeg[e];
      const deg = G.off[u + 1] - G.off[u];
      for (let f = G.off[u]; f < G.off[u + 1]; f++) {
        if (done[f]) continue;
        if (G.hSeg[f] === se && deg > 1) continue;
        const c = cost(G.hSeg[f], G.hFwd[f] === 1);
        if (c < 0) continue;
        const ng = ge + c + turnCost(G, brg, e, f, u, turnS);
        if (ng < g[f]) {
          g[f] = ng;
          via[f] = e;
          heap.push(ng + h(G.hTo[f]), f);
        }
      }
    }
    if (goal < 0) return null;
    const segs = [];
    const fwds = [];
    const nodes = [];
    const hops = [];
    for (let e = goal; e >= 0; e = via[e]) {
      segs.push(G.hSeg[e]);
      fwds.push(G.hFwd[e] === 1);
      nodes.push(G.hTo[e]);
      hops.push(e);
    }
    nodes.push(src);
    segs.reverse();
    fwds.reverse();
    nodes.reverse();
    hops.reverse();
    return { segs, fwds, nodes, hops, cost: g[goal], expanded };
  }

  // Cost of a found path under another cost function, turns included.
  function pathCost(path, cost, G, turnS) {
    let c = 0;
    for (let i = 0; i < path.segs.length; i++) c += cost(path.segs[i], path.fwds[i]);
    if (G && turnS && path.hops) {
      const brg = bearings(G);
      for (let i = 1; i < path.hops.length; i++) c += turnCost(G, brg, path.hops[i - 1], path.hops[i], path.nodes[i], turnS);
    }
    return c;
  }

  // Plain travel time of a path, in seconds.
  function pathTime(G, path, mode) {
    let t = 0;
    for (let i = 0; i < path.segs.length; i++) t += G.slen[path.segs[i]] / G.ways[G.sway[path.segs[i]]][mode];
    return t;
  }

  function overlap(G, a, bSet) {
    let shared = 0;
    let total = 0;
    a.segs.forEach((s) => {
      total += G.slen[s];
      if (bSet.has(s)) shared += G.slen[s];
    });
    return total > 0 ? shared / total : 1;
  }

  // ---------- exposure of a finished route ----------
  // Measured on the drawn line (25 m steps) so street routes and fallback
  // routes are compared the same way.
  function exposure(coords, mdl) {
    const samples = U.samplePolyline(coords, 25);
    let len = 0, e1 = 0, e2 = 0, e3 = 0, nearM = 0;
    const red = [];
    const b = { s: 90, w: 180, n: -90, e: -180 };
    coords.forEach((p) => {
      b.s = Math.min(b.s, p[0]);
      b.n = Math.max(b.n, p[0]);
      b.w = Math.min(b.w, p[1]);
      b.e = Math.max(b.e, p[1]);
    });
    const pad = 0.015;
    mdl.cells.forEach((v) => {
      if (v.level < 2) return;
      const c = M.cellLatLng(v.cell);
      if (c[0] < b.s - pad || c[0] > b.n + pad || c[1] < b.w - pad || c[1] > b.e + pad) return;
      red.push(c);
    });
    let minD = Infinity;
    samples.forEach((s, i) => {
      const v = M.riskAt(mdl, s.lat, s.lng);
      len += s.segLen;
      if (v.level === 1) e1 += s.segLen;
      else if (v.level === 2) e2 += s.segLen;
      else if (v.level === 3) e3 += s.segLen;
      if (i % 2 === 0) {
        for (const c of red) {
          const d = RG.fastDist(s.lat, s.lng, c[0], c[1]);
          if (d < minD) minD = d;
        }
      }
      if (v.level < 2) {
        for (const c of red) {
          if (RG.fastDist(s.lat, s.lng, c[0], c[1]) < 360) {
            nearM += s.segLen;
            break;
          }
        }
      }
    });
    const recentFrom = mdl.now - 14 * 86400000;
    let nearReports = 0;
    mdl.incidents.forEach((r) => {
      if (r.ts < recentFrom || r.q < 0.5) return;
      if (r.lat < b.s - 0.002 || r.lat > b.n + 0.002 || r.lng < b.w - 0.002 || r.lng > b.e + 0.002) return;
      if (U.distToPolylineM(r.lat, r.lng, coords) <= 120) nearReports++;
    });
    return {
      lengthM: len,
      elevatedM: e1,
      highM: e2,
      veryHighM: e3,
      redM: e2 + e3,
      nearRedM: nearM,
      // Distance from the route to the edge of the nearest High or Very
      // high cell (cell centres sit about 160 m inside their edge).
      clearanceM: red.length ? Math.max(0, minD - 160) : null,
      nearReports
    };
  }

  // ---------- planning ----------
  function plan(G, o) {
    const t0 = performance.now();
    const mode = o.mode;
    const style = STYLES[o.style] ? o.style : "safest";
    const safety = Math.max(0, Math.min(1, o.safety));
    const mdl = o.mdl;
    const ann = annotate(G, mdl);
    const a = RG.snap(G, mode, o.from[0], o.from[1]);
    const b = RG.snap(G, mode, o.to[0], o.to[1]);
    if (!a || !b) {
      const err = new Error("No street near the " + (!a ? "start" : "destination") + " for this travel mode");
      err.code = "no_snap";
      throw err;
    }
    if (a.node === b.node) {
      const err = new Error("Start and destination are too close together");
      err.code = "same";
      throw err;
    }
    const notes = [];
    if (a.distM > 250 || b.distM > 250) notes.push("The " + (a.distM > b.distM ? "start" : "destination") + " is " + Math.round(Math.max(a.distM, b.distM)) + " m from the nearest street Rida can use for this mode.");

    // Exemptions so a trip can leave or reach a point inside a high-risk cell.
    const startLv = M.riskAt(mdl, o.from[0], o.from[1]).level;
    const endLv = M.riskAt(mdl, o.to[0], o.to[1]).level;
    const hard = isHard(style, safety);
    let exempt = null;
    if (hard) {
      exempt = new Uint8Array(G.m);
      const rs = startLv >= 2 ? 450 : 120;
      const re = endLv >= 2 ? 450 : 120;
      for (let s = 0; s < G.m; s++) {
        if (ann.maxL[s] < 2) continue;
        const la = (G.lat[G.sa[s]] + G.lat[G.sb[s]]) / 2;
        const ln = (G.lng[G.sa[s]] + G.lng[G.sb[s]]) / 2;
        if (RG.fastDist(la, ln, o.from[0], o.from[1]) <= rs || RG.fastDist(la, ln, o.to[0], o.to[1]) <= re) exempt[s] = 1;
      }
      if (startLv >= 2) notes.push("Your start is inside a high-risk cell, so the route leaves it by the quickest safe way.");
      if (endLv >= 2) notes.push("Your destination is inside a high-risk cell, so the last stretch can't avoid it.");
    }

    const st = STYLES[style];
    const hPerM = st.floor / VMAX[mode];
    const turnS = (TURN_S[mode] || TURN_S.walk)[style === "safest" ? 0 : 1];
    const search = (c) => astarTurns(G, a.node, b.node, c, hPerM, turnS);
    const opts = { mode, style, safety, hard, exempt };
    let unavoidable = false;
    let cost = costFn(G, ann, opts);
    let first = search(cost);
    if (!first && hard) {
      // No way round: keep high-risk stretches as short as possible.
      unavoidable = true;
      Object.assign(opts, { hard: false, soft: true });
      cost = costFn(G, ann, opts);
      first = search(cost);
    }
    if (!first) {
      const err = new Error("These two points aren't connected for this travel mode");
      err.code = "unreachable";
      throw err;
    }
    // Safest: steer round Elevated cells as hard as the detour allows.
    let yellowTier = K.elevated;
    // (Not when red can't be avoided: then the priority is the shortest red.)
    if (style === "safest" && safety > 0 && !unavoidable) {
      const budget = pathTime(G, first, mode) * CFG.yellowBudget;
      for (const kE of YELLOW_TIERS) {
        if (kE <= K.elevated) break;
        const c = costFn(G, ann, Object.assign({}, opts, { kE }));
        const p = search(c);
        if (p && pathTime(G, p, mode) <= budget) {
          first = p;
          cost = c;
          opts.kE = kE;
          yellowTier = kE;
          break;
        }
      }
    }

    // Alternatives by the penalty method.
    const want = o.alternatives == null ? 3 : o.alternatives;
    const pen = new Float32Array(G.m).fill(1);
    const kept = [{ path: first, trueCost: first.cost, set: new Set(first.segs) }];
    first.segs.forEach((s) => (pen[s] *= 1.6));
    const penCost = costFn(G, ann, Object.assign({}, opts, { pen }));
    for (let it = 0; it < 8 && kept.length < want; it++) {
      const p = search(penCost);
      if (!p) break;
      p.segs.forEach((s) => (pen[s] *= 1.6));
      const trueCost = pathCost(p, cost, G, turnS);
      if (trueCost > first.cost * 1.4) continue;
      if (kept.some((k) => overlap(G, p, k.set) > 0.7)) continue;
      kept.push({ path: p, trueCost, set: new Set(p.segs) });
    }

    // The fastest route, for comparison.
    const fastCost = costFn(G, ann, { mode, plain: true, safety: 0, hard: false });
    const fast = astar(G, a.node, b.node, fastCost, 1 / VMAX[mode]);

    const build = (path, extra) => routeFrom(G, path, mode, o, a, b, mdl, extra);
    const routes = kept.map((k, i) => build(k.path, { id: "ABC".charAt(i), cost: k.trueCost, unavoidable: unavoidable && true }));
    const fastest = fast ? build(fast, { id: "F", cost: pathCost(fast, cost) }) : null;
    routes.forEach((r) => (r.turns = countTurns(G, r.path)));
    if (fastest) fastest.turns = countTurns(G, fast);
    if (fastest) {
      // The fastest route may coincide with one of the safe ones.
      const fSet = new Set(fast.segs);
      routes.forEach((r) => {
        r.sameAsFastest = overlap(G, r.path, fSet) > 0.97 && Math.abs(r.durationS - fastest.durationS) < 30;
      });
    }
    return {
      routes,
      fastest,
      notes,
      unavoidable,
      hard,
      mode,
      style,
      safety,
      startLevel: startLv,
      endLevel: endLv,
      yellowTier,
      ms: Math.round(performance.now() - t0),
      annMs: ann.ms
    };
  }

  // Real turns along a path (over 35 degrees at a junction).
  function countTurns(G, path) {
    const brg = bearings(G);
    let n = 0;
    let prev = -1;
    for (let i = 0; i < path.segs.length; i++) {
      const v = path.nodes[i];
      let e = -1;
      for (let x = G.off[v]; x < G.off[v + 1]; x++)
        if (G.hSeg[x] === path.segs[i] && (G.hFwd[x] === 1) === path.fwds[i]) {
          e = x;
          break;
        }
      if (prev >= 0 && e >= 0 && turnCost(G, brg, prev, e, v, 1) > 0) n++;
      prev = e;
    }
    return n;
  }

  function routeFrom(G, path, mode, o, a, b, mdl, extra) {
    const coords = [o.from.slice()];
    path.nodes.forEach((v) => coords.push([G.lat[v], G.lng[v]]));
    coords.push(o.to.slice());
    let dist = a.distM + b.distM;
    let time = (a.distM + b.distM) / (mode === "walk" ? 1.3 : mode === "cycle" ? 3.6 : 4.2);
    let green = 0, mainM = 0, quietM = 0, pushM = 0;
    const names = new Map();
    path.segs.forEach((s) => {
      const w = G.ways[G.sway[s]];
      const len = G.slen[s];
      dist += len;
      time += len / w[mode];
      green += len * G.sgreen[s];
      if (w.main) mainM += len;
      if (w.quiet) quietM += len;
      if (mode === "cycle" && w.push) pushM += len;
      if (w.name) names.set(w.name, (names.get(w.name) || 0) + len);
    });
    // Motor traffic is slower at junctions; a small allowance per turn-off.
    if (mode === "car" || mode === "twowheeler") time *= 1.12;
    const ex = exposure(coords, mdl);
    const via = Array.from(names.entries())
      .filter((e) => e[1] >= 150)
      .sort((x, y) => y[1] - x[1])
      .slice(0, 2)
      .map((e) => e[0]);
    return Object.assign(
      {
        coords,
        path,
        distanceM: dist,
        durationS: time,
        greenShare: dist > 0 ? green / dist : 0,
        mainShare: dist > 0 ? mainM / dist : 0,
        quietShare: dist > 0 ? quietM / dist : 0,
        pushM,
        via,
        approx: false
      },
      ex,
      extra || {}
    );
  }

  window.RidaRouter = { STYLES, HARD_FROM, K, YELLOW_TIERS, CFG, TURN_S, isHard, plan, annotate, exposure };
})();
