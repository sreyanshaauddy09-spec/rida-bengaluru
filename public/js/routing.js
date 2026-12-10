/*
 * Rida: fallback routes from the public OSRM servers.
 *
 * Used only when the street data for safe routing (roadgraph.js and
 * router.js) can't be loaded. Candidates are the direct route, its
 * alternatives, two sideways detours, and a detour through waypoints found
 * by searching the ~200 m risk cells for a path that never enters a High or
 * Very high cell. Each candidate is measured on the drawn line and the
 * routes with the least high-risk distance are offered. If the servers
 * can't be reached either, approximate routes are drawn so the demo works.
 */
(function () {
  "use strict";
  const U = window.RidaUtil;
  const M = window.RidaModel;

  const PROFILES = {
    walk: { server: "foot", speed: 1.3, label: "Walk" },
    cycle: { server: "bike", speed: 4.2, label: "Cycle" },
    twowheeler: { server: "car", speed: 6.5, label: "Two-wheeler" },
    car: { server: "car", speed: 6.0, label: "Car" }
  };

  async function fetchJSON(url, timeoutMs) {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), timeoutMs);
    try {
      const res = await fetch(url, { signal: ctrl.signal });
      if (!res.ok) throw new Error("HTTP " + res.status);
      return await res.json();
    } finally {
      clearTimeout(timer);
    }
  }

  async function osrm(profileKey, points, alternatives) {
    const cfg = window.RIDA_CONFIG.routing;
    const base = cfg[PROFILES[profileKey].server];
    const coords = points.map((p) => p[1].toFixed(6) + "," + p[0].toFixed(6)).join(";");
    const url = base + coords + "?overview=full&geometries=geojson&steps=false" + (alternatives ? "&alternatives=3" : "&alternatives=false");
    const data = await fetchJSON(url, cfg.timeoutMs);
    if (!data || data.code !== "Ok" || !data.routes) throw new Error("No route");
    const speedAdj = profileKey === "twowheeler" ? 0.85 : 1; // two-wheelers a little quicker than cars in traffic
    return data.routes.map((r) => ({
      coords: r.geometry.coordinates.map((c) => [c[1], c[0]]),
      durationS: r.duration * speedAdj,
      distanceM: r.distance,
      approx: false
    }));
  }

  // A path over the ~200 m risk cells from start to destination that never
  // enters a High or Very high cell (except the cells the trip starts or
  // ends in), keeping clear of Elevated ones where it can. Returns waypoints
  // about every 1.4 km along it, or [] if there is no such path.
  function hexWaypoints(from, to, model) {
    const res = M.RES;
    const s = h3.latLngToCell(from[0], from[1], res);
    const t = h3.latLngToCell(to[0], to[1], res);
    if (s === t) return [];
    const lv = (c) => {
      const v = model.cells.get(c);
      return v ? v.level : 0;
    };
    const tc = h3.cellToLatLng(t);
    const h = (c) => {
      const p = h3.cellToLatLng(c);
      return U.distM(p[0], p[1], tc[0], tc[1]) / 348;
    };
    const g = new Map([[s, 0]]);
    const prev = new Map();
    const open = [[h(s), s]];
    const done = new Set();
    let found = false;
    let guard = 0;
    while (open.length && guard++ < 40000) {
      let bi = 0;
      for (let i = 1; i < open.length; i++) if (open[i][0] < open[bi][0]) bi = i;
      const cur = open[bi][1];
      open.splice(bi, 1);
      if (done.has(cur)) continue;
      done.add(cur);
      if (cur === t) {
        found = true;
        break;
      }
      h3.gridDisk(cur, 1).forEach((nb) => {
        if (nb === cur || done.has(nb)) return;
        const l = lv(nb);
        if (l >= 2 && nb !== t) return;
        const step = l === 1 ? 3.5 : 1;
        const ng = g.get(cur) + step;
        if (ng < (g.has(nb) ? g.get(nb) : Infinity)) {
          g.set(nb, ng);
          prev.set(nb, cur);
          open.push([ng + h(nb), nb]);
        }
      });
    }
    if (!found) return [];
    const path = [t];
    let c = t;
    while (prev.has(c)) {
      c = prev.get(c);
      path.unshift(c);
    }
    const out = [];
    for (let i = 4; i < path.length - 2; i += 4) out.push(h3.cellToLatLng(path[i]));
    return out.slice(0, 8);
  }

  // Two sideways detours around the midpoint.
  function sidePoints(from, to) {
    const L = U.distM(from[0], from[1], to[0], to[1]);
    const mid = [(from[0] + to[0]) / 2, (from[1] + to[1]) / 2];
    const a = U.project(from[0], from[1], mid[0]);
    const b = U.project(to[0], to[1], mid[0]);
    let px = -(b[1] - a[1]), py = b[0] - a[0];
    const pl = Math.hypot(px, py) || 1;
    px /= pl;
    py /= pl;
    const off = Math.max(400, Math.min(2500, 0.35 * L));
    return [U.offsetM(mid[0], mid[1], py * off, px * off), U.offsetM(mid[0], mid[1], -py * off, -px * off)];
  }

  function approxRoutes(from, to, profileKey) {
    const sp = PROFILES[profileKey].speed;
    const L = U.distM(from[0], from[1], to[0], to[1]);
    const mid = [(from[0] + to[0]) / 2, (from[1] + to[1]) / 2];
    const a = U.project(from[0], from[1], mid[0]);
    const b = U.project(to[0], to[1], mid[0]);
    let px = -(b[1] - a[1]), py = b[0] - a[0];
    const pl = Math.hypot(px, py) || 1;
    px /= pl;
    py /= pl;
    const curve = (k) => {
      const ctrl = U.offsetM(mid[0], mid[1], py * k * L, px * k * L);
      const pts = [];
      for (let i = 0; i <= 24; i++) {
        const t = i / 24;
        pts.push([
          (1 - t) * (1 - t) * from[0] + 2 * (1 - t) * t * ctrl[0] + t * t * to[0],
          (1 - t) * (1 - t) * from[1] + 2 * (1 - t) * t * ctrl[1] + t * t * to[1]
        ]);
      }
      return pts;
    };
    const shapes = [[from, to], curve(0.35), curve(-0.35), [from, [from[0], to[1]], to], [from, [to[0], from[1]], to]];
    return shapes.map((coords) => {
      const d = U.polylineLengthM(coords) * 1.2;
      return { coords, durationS: d / sp, distanceM: d, approx: true };
    });
  }

  function similar(r1, r2) {
    if (Math.abs(r1.distanceM - r2.distanceM) / Math.max(r1.distanceM, r2.distanceM) > 0.04) return false;
    const n = 20;
    let close = 0;
    for (let i = 1; i < n; i++) {
      const p = U.pointAlong(r1.coords, i / n);
      if (U.distToPolylineM(p[0], p[1], r2.coords) < 60) close++;
    }
    return close >= n - 3;
  }

  async function candidates(from, to, profileKey, model) {
    const tasks = [osrm(profileKey, [from, to], true)];
    sidePoints(from, to).forEach((v) => tasks.push(osrm(profileKey, [from, v, to], false)));
    if (model) {
      const wps = hexWaypoints(from, to, model);
      if (wps.length) tasks.push(osrm(profileKey, [from].concat(wps, [to]), false));
    }
    const settled = await Promise.allSettled(tasks);
    let routes = [];
    settled.forEach((s) => {
      if (s.status === "fulfilled") routes = routes.concat(s.value);
    });
    let approx = false;
    if (!routes.length) {
      routes = approxRoutes(from, to, profileKey);
      approx = true;
    }
    // Drop near-duplicates and silly detours (> 2.5x the quickest).
    const minDur = Math.min.apply(null, routes.map((r) => r.durationS));
    const unique = [];
    routes
      .filter((r) => r.durationS <= minDur * 2.5)
      .sort((a, b) => a.durationS - b.durationS)
      .forEach((r) => {
        if (!unique.some((u) => similar(u, r))) unique.push(r);
      });
    return { routes: unique.slice(0, 7), approx };
  }

  // Ranks measured candidates the same way the street router weighs risk.
  function rank(scored, safety) {
    const K = window.RidaRouter.K;
    const cost = (r) => {
      const L = Math.max(1, r.lengthM);
      return r.durationS * (1 + safety * (K.elevated * (r.elevatedM / L) + K.high * (r.highM / L) + K.veryHigh * (r.veryHighM / L)));
    };
    const hard = safety >= window.RidaRouter.HARD_FROM;
    const list = scored.slice().sort((a, b) => {
      if (hard) {
        const ra = Math.round(a.redM / 50);
        const rb = Math.round(b.redM / 50);
        if (ra !== rb) return ra - rb;
      }
      return cost(a) - cost(b);
    });
    list.forEach((r) => (r.cost = cost(r)));
    return list;
  }

  window.RidaRouting = { PROFILES, candidates, rank, hexWaypoints };
})();
