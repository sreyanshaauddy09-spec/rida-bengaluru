/*
 * Rida: the street network used for safe routing.
 *
 * For each trip Rida downloads the OpenStreetMap streets in a corridor
 * around the straight line from start to destination (Overpass API), then
 * builds a graph in the browser:
 *   - trips up to 6 km: every street, lane and footpath in the corridor
 *   - longer trips (up to 20 km): main roads along the corridor plus every
 *     street within 1.5 km of the start and the destination
 * Parks, gardens, water and woods come in the same request and mark which
 * streets count as scenic.
 *
 * Three public Overpass servers are used: the main one first, the backups
 * as well if it hasn't answered within a few seconds. The download starts
 * as soon as both points are chosen, and is kept in this browser
 * (IndexedDB) for 7 days, so the same trip is quick the second time and
 * survives a server being down. If no street data can be loaded, the
 * route planner falls back to the public OSRM routing server.
 */
(function () {
  "use strict";
  const U = window.RidaUtil;

  const RAD = Math.PI / 180;
  const MAX_TRIP_M = 20000;
  const FULL_TRIP_M = 6000;
  const GREEN_RES = 10; // ~75 m cells for parks and water
  const GRID_DEG = 0.001; // ~100 m buckets for snapping to the nearest street

  const DEFAULT_ENDPOINTS = [
    "https://overpass-api.de/api/interpreter",
    "https://overpass.private.coffee/api/interpreter",
    "https://overpass.kumi.systems/api/interpreter"
  ];

  // Ways never used for routing.
  const EXCLUDE_HW =
    "construction|proposed|abandoned|platform|raceway|bus_guideway|busway|bus_stop|elevator|corridor|bridleway|rest_area|services|escape|razed|disused|planned|emergency_bay|traffic_island";
  const MAIN_HW = "motorway|motorway_link|trunk|trunk_link|primary|primary_link|secondary|secondary_link|tertiary|tertiary_link|unclassified";
  // Sidewalks and crossings drawn as separate lines duplicate the street
  // itself; underground levels are metro concourses.
  const WAY_FILTER =
    '["highway"!~"^(' + EXCLUDE_HW + ')$"]["area"!="yes"]["access"!~"^(private|no)$"]' +
    '["footway"!~"^(sidewalk|crossing|access_aisle)$"]["service"!~"^(parking_aisle|drive-through|driveway|emergency_access)$"]' +
    '["level"!~"^-"]["indoor"!="yes"]';

  // ---------- travel modes ----------
  // Bits used in per-node and per-way access masks.
  const MODE_BIT = { walk: 1, cycle: 2, car: 4, twowheeler: 8 };

  const CAR_KMH = {
    motorway: 60, motorway_link: 35, trunk: 40, trunk_link: 30, primary: 30, primary_link: 25, secondary: 26, secondary_link: 22,
    tertiary: 22, tertiary_link: 20, unclassified: 18, residential: 15, living_street: 8, service: 10, road: 15, track: 8
  };
  const BIKE_KMH = {
    cycleway: 16, residential: 15, living_street: 12, service: 13, unclassified: 15, tertiary: 15, tertiary_link: 14, secondary: 14,
    secondary_link: 13, primary: 13, primary_link: 12, trunk: 12, trunk_link: 11, track: 10, path: 11, road: 13
  };
  const WALK_MS = 1.3;

  // Road classes for route styles.
  const MAIN_CLASSES = new Set(["trunk", "trunk_link", "primary", "primary_link", "secondary", "secondary_link", "motorway", "motorway_link"]);
  const QUIET_CLASSES = new Set(["residential", "living_street", "service", "pedestrian", "footway", "path", "cycleway", "track", "steps"]);

  const yes = (v) => v === "yes" || v === "designated" || v === "permissive" || v === "official" || v === "true" || v === "1";
  const no = (v) => v === "no" || v === "private" || v === "dismount" || v === "use_sidepath";

  function onewayOf(t, implied) {
    const o = t.oneway;
    if (o === "yes" || o === "true" || o === "1") return 1;
    if (o === "-1" || o === "reverse") return -1;
    if (o === "no" || o === "false" || o === "0" || o === "alternating" || o === "reversible") return 0;
    if (t.junction === "roundabout" || t.junction === "circular") return 1;
    return implied ? 1 : 0;
  }

  // Per-way access and speeds for every travel mode.
  function wayProfile(t) {
    const cls = t.highway;
    const p = { cls, name: t.name || t.ref || "", walk: 0, cycle: 0, car: 0, twowheeler: 0, oneway: 0, bikeOneway: 0, push: false, mask: 0 };
    const motorroad = t.motorroad === "yes";
    const motorway = cls === "motorway" || cls === "motorway_link";

    // Walking
    let walk = !motorway && !motorroad && !(no(t.foot) && t.foot !== "use_sidepath");
    if (yes(t.foot)) walk = true;
    if (walk) p.walk = cls === "steps" ? 0.55 : cls === "path" || cls === "track" ? 1.2 : WALK_MS;

    // Cycling: on footways and pedestrian streets the bike is pushed.
    let bike = !motorway && !motorroad && cls !== "steps" && !no(t.bicycle);
    if (yes(t.bicycle)) bike = !motorway;
    if (bike) {
      if ((cls === "footway" || cls === "pedestrian") && !yes(t.bicycle)) {
        p.cycle = 1.25;
        p.push = true;
      } else {
        p.cycle = (BIKE_KMH[cls] || 13) / 3.6;
      }
    }

    // Motor vehicles
    const roadOk = CAR_KMH[cls] != null;
    const mvNo = no(t.motor_vehicle) || no(t.vehicle);
    if (roadOk && !mvNo && !no(t.motorcar)) p.car = CAR_KMH[cls] / 3.6;
    if (roadOk && !mvNo && !no(t.motorcycle)) p.twowheeler = Math.min(65, CAR_KMH[cls] * 1.1) / 3.6;

    p.oneway = onewayOf(t, cls === "motorway");
    p.bikeOneway = p.oneway;
    const cw = [t.cycleway, t["cycleway:left"], t["cycleway:right"], t["cycleway:both"]].join(" ");
    if (t["oneway:bicycle"] === "no" || /opposite/.test(cw)) p.bikeOneway = 0;
    if (p.push) p.bikeOneway = 0;

    p.main = MAIN_CLASSES.has(cls);
    p.quiet = QUIET_CLASSES.has(cls);
    p.mask = (p.walk ? 1 : 0) | (p.cycle ? 2 : 0) | (p.car ? 4 : 0) | (p.twowheeler ? 8 : 0);
    return p;
  }

  // ---------- geometry ----------
  function fastDist(lat1, lng1, lat2, lng2) {
    const x = (lng2 - lng1) * Math.cos(((lat1 + lat2) / 2) * RAD) * 111320;
    const y = (lat2 - lat1) * 110540;
    return Math.sqrt(x * x + y * y);
  }

  // A capsule around the straight line from `from` to `to`, `bufM` wide on
  // each side. Returns [[lat, lng], ...].
  function corridor(from, to, bufM) {
    const lat0 = (from[0] + to[0]) / 2;
    const kx = 111320 * Math.cos(lat0 * RAD);
    const ky = 110540;
    const a = [from[1] * kx, from[0] * ky];
    const b = [to[1] * kx, to[0] * ky];
    let dx = b[0] - a[0];
    let dy = b[1] - a[1];
    const L = Math.hypot(dx, dy) || 1;
    dx /= L;
    dy /= L;
    const base = Math.atan2(dy, dx);
    const pts = [];
    for (let i = 0; i <= 8; i++) {
      const t = base - Math.PI / 2 + (Math.PI * i) / 8;
      pts.push([(b[1] + bufM * Math.sin(t)) / ky, (b[0] + bufM * Math.cos(t)) / kx]);
    }
    for (let i = 0; i <= 8; i++) {
      const t = base + Math.PI / 2 + (Math.PI * i) / 8;
      pts.push([(a[1] + bufM * Math.sin(t)) / ky, (a[0] + bufM * Math.cos(t)) / kx]);
    }
    return pts;
  }

  function bboxOf(poly) {
    const b = { s: 90, w: 180, n: -90, e: -180 };
    poly.forEach((p) => {
      b.s = Math.min(b.s, p[0]);
      b.n = Math.max(b.n, p[0]);
      b.w = Math.min(b.w, p[1]);
      b.e = Math.max(b.e, p[1]);
    });
    return b;
  }

  // ---------- the Overpass request ----------
  // opts.wide: a corridor 1.5 km wider on each side, for when every way
  // round a high-risk area lies outside the normal one.
  function plan(from, to, opts) {
    const D = U.distM(from[0], from[1], to[0], to[1]);
    const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
    const full = D <= FULL_TRIP_M;
    const wide = !!(opts && opts.wide);
    let buf = full ? clamp(0.25 * D + 800, 1000, 2500) : clamp(0.12 * D + 800, 1500, 3000);
    if (wide) buf += 1500;
    const poly = corridor(from, to, buf);
    const ps = poly.map((p) => p[0].toFixed(5) + " " + p[1].toFixed(5)).join(" ");
    const bb = bboxOf(poly);
    const bbs = [bb.s, bb.w, bb.n, bb.e].map((v) => v.toFixed(5)).join(",");
    const ll = (p) => p[0].toFixed(5) + "," + p[1].toFixed(5);
    const roads = full
      ? 'way["highway"]' + WAY_FILTER + '(poly:"' + ps + '")->.r;'
      : '(way["highway"~"^(' + MAIN_HW + ')$"]' + WAY_FILTER + '(poly:"' + ps + '");' +
        'way["highway"]' + WAY_FILTER + "(around:1500," + ll(from) + ");" +
        'way["highway"]' + WAY_FILTER + "(around:1500," + ll(to) + ");)->.r;";
    const green =
      '(way["leisure"~"^(park|garden|nature_reserve|recreation_ground)$"](poly:"' + ps + '");' +
      'relation["leisure"~"^(park|garden|nature_reserve)$"](poly:"' + ps + '");' +
      'way["landuse"~"^(forest|grass|meadow|village_green|recreation_ground)$"](poly:"' + ps + '");' +
      'way["natural"~"^(water|wood|scrub|grassland)$"](poly:"' + ps + '");' +
      'relation["natural"~"^(water|wood)$"](poly:"' + ps + '");' +
      'way["waterway"~"^(river|canal)$"](poly:"' + ps + '");)->.g;';
    const query = "[out:json][timeout:40];" + roads + ".r out body geom qt;" + green + ".g out skel geom(" + bbs + ") qt;";
    return { D, full, wide, buf, poly, bbox: bb, query, from: from.slice(), to: to.slice() };
  }

  function endpoints() {
    const cfg = (window.RIDA_CONFIG && window.RIDA_CONFIG.streets) || {};
    return cfg.endpoints && cfg.endpoints.length ? cfg.endpoints : DEFAULT_ENDPOINTS;
  }

  async function post(url, query, timeoutMs, outer) {
    const ctrl = new AbortController();
    const stop = () => ctrl.abort();
    if (outer) outer.addEventListener("abort", stop);
    const timer = setTimeout(stop, timeoutMs);
    try {
      const res = await fetch(url, {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: "data=" + encodeURIComponent(query),
        signal: ctrl.signal
      });
      if (!res.ok) throw new Error("HTTP " + res.status);
      const text = await res.text();
      if (text.charAt(0) !== "{") throw new Error("Not JSON");
      const json = JSON.parse(text);
      if (json.remark && /runtime error|timed out|out of memory/i.test(json.remark)) throw new Error(json.remark.slice(0, 120));
      return { json, text };
    } finally {
      clearTimeout(timer);
      if (outer) outer.removeEventListener("abort", stop);
    }
  }

  // The main server first. If it hasn't answered within a few seconds
  // (cfg.hedgeMs, 3.5 s by default), or fails, the backup servers are asked
  // as well and the first good answer wins; the others are cancelled. A
  // busy main server (HTTP 429 or 504) is asked again after 2 and 5 seconds.
  // The whole attempt gives up after `totalTimeoutMs` (45 s by default), and
  // the route planner then falls back to the public routing server.
  function download(query, onStatus) {
    const cfg = (window.RIDA_CONFIG && window.RIDA_CONFIG.streets) || {};
    const list = endpoints();
    const first = list[0];
    const rest = list.slice(1);
    const errors = [];
    const deadline = Date.now() + (cfg.totalTimeoutMs || 45000);
    const left = (ms) => Math.max(0, Math.min(ms, deadline - Date.now()));
    const all = new AbortController();
    const wait = (ms) => new Promise((r) => setTimeout(r, ms));
    if (onStatus) onStatus("Loading the streets around your trip…");

    const mainTries = async () => {
      for (let n = 1; ; n++) {
        try {
          const r = await post(first, query, left(cfg.timeoutMs || 25000), all.signal);
          return Object.assign(r, { endpoint: first });
        } catch (e) {
          errors.push(hostOf(first) + (n > 1 ? " (try " + n + ")" : "") + ": " + (e.message || e));
          const busy = /HTTP (429|504|503)/.test(String(e.message));
          if (!busy || n >= 3 || all.signal.aborted || left(60000) < 4000) throw e;
          await wait(n === 1 ? 2000 : 5000);
          if (all.signal.aborted) throw e;
        }
      }
    };

    return new Promise((resolve, reject) => {
      let pending = 1;
      let done = false;
      let backups = false;
      const win = (r) => {
        if (done) return;
        done = true;
        clearTimeout(hedge);
        all.abort();
        resolve(r);
      };
      const lose = () => {
        pending--;
        if (!done && pending === 0 && backups) {
          done = true;
          reject(new Error("No street-data server answered (" + errors.join("; ") + ")"));
        }
      };
      const launch = () => {
        if (backups || done) return;
        backups = true;
        if (rest.length && onStatus) onStatus("The street-data server is slow, so asking " + rest.length + " backup server" + (rest.length > 1 ? "s" : "") + " as well…");
        pending += rest.length;
        rest.forEach((u) =>
          post(u, query, left(cfg.backupTimeoutMs || 20000), all.signal)
            .then((x) => win(Object.assign(x, { endpoint: u })))
            .catch((e) => {
              if (!done) errors.push(hostOf(u) + ": " + (e.message || e));
              lose();
            })
        );
      };
      const hedge = setTimeout(launch, cfg.hedgeMs || 3500);
      mainTries().then(win, () => {
        launch();
        lose();
      });
    });
  }

  function hostOf(u) {
    try {
      return new URL(u).host;
    } catch (e) {
      return u;
    }
  }

  // ---------- browser cache (IndexedDB) ----------
  const DB_NAME = "rida-streets";
  const STORE = "corridors";
  const KEEP_DAYS = 7;
  const KEEP_ITEMS = 8;

  function openDb() {
    return new Promise((resolve, reject) => {
      try {
        if (!window.indexedDB) return reject(new Error("No IndexedDB"));
        const req = indexedDB.open(DB_NAME, 1);
        req.onupgradeneeded = () => req.result.createObjectStore(STORE, { keyPath: "key" });
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error);
      } catch (e) {
        reject(e);
      }
    });
  }

  async function cacheAll() {
    try {
      const db = await openDb();
      return await new Promise((resolve) => {
        const tx = db.transaction(STORE, "readonly");
        const req = tx.objectStore(STORE).getAll();
        req.onsuccess = () => resolve(req.result || []);
        req.onerror = () => resolve([]);
      });
    } catch (e) {
      return [];
    }
  }

  async function cachePut(item) {
    try {
      const db = await openDb();
      const items = await cacheAll();
      const old = items
        .filter((x) => x.key !== item.key)
        .sort((a, b) => b.savedAt - a.savedAt)
        .slice(KEEP_ITEMS - 1);
      await new Promise((resolve) => {
        const tx = db.transaction(STORE, "readwrite");
        const st = tx.objectStore(STORE);
        old.forEach((x) => st.delete(x.key));
        st.put(item);
        tx.oncomplete = resolve;
        tx.onerror = resolve;
        tx.onabort = resolve;
      });
    } catch (e) {
      /* the cache is only a convenience */
    }
  }

  // A stored corridor can serve a new trip if both ends sit well inside it
  // and it was built the same way (full streets or main roads).
  function covers(entry, from, to, full, wide) {
    if (!entry || !entry.poly || entry.full !== full) return false;
    if (wide && !entry.wide) return false;
    const margin = full ? 600 : 1200;
    const inside = (p) => U.pointInPolygon(p[0], p[1], entry.poly) && distToRing(p, entry.poly) >= margin;
    if (!inside(from) || !inside(to)) return false;
    if (!full) {
      // The street detail of a main-road corridor only covers its own ends.
      const near = (p) => U.distM(p[0], p[1], entry.from[0], entry.from[1]) < 700 || U.distM(p[0], p[1], entry.to[0], entry.to[1]) < 700;
      return near(from) && near(to);
    }
    return true;
  }

  function distToRing(p, ring) {
    return U.distToPolylineM(p[0], p[1], ring.concat([ring[0]]));
  }

  // ---------- building the graph ----------
  function buildGraph(json, meta) {
    const t0 = performance.now();
    const els = (json && json.elements) || [];
    const nodeIdx = new Map();
    const lat = [];
    const lng = [];
    const ways = [];
    const segA = [];
    const segB = [];
    const segLen = [];
    const segWay = [];
    const greenEls = [];

    function nodeOf(id, g) {
      let i = nodeIdx.get(id);
      if (i === undefined) {
        i = lat.length;
        nodeIdx.set(id, i);
        lat.push(g.lat);
        lng.push(g.lon);
      }
      return i;
    }

    els.forEach((el) => {
      if (el.type === "way" && el.tags && el.tags.highway) {
        if (!el.nodes || !el.geometry || el.nodes.length !== el.geometry.length) return;
        const prof = wayProfile(el.tags);
        if (!prof.mask) return;
        const wi = ways.length;
        ways.push(prof);
        let prev = -1;
        for (let k = 0; k < el.nodes.length; k++) {
          const g = el.geometry[k];
          if (!g) {
            prev = -1;
            continue;
          }
          const ni = nodeOf(el.nodes[k], g);
          if (prev >= 0 && prev !== ni) {
            const d = fastDist(lat[prev], lng[prev], lat[ni], lng[ni]);
            if (d > 0.05) {
              segA.push(prev);
              segB.push(ni);
              segLen.push(d);
              segWay.push(wi);
            }
          }
          prev = ni;
        }
      } else if (!el.tags || !el.tags.highway) {
        greenEls.push(el);
      }
    });

    const n = lat.length;
    const m = segA.length;
    const G = {
      n,
      m,
      lat: Float64Array.from(lat),
      lng: Float64Array.from(lng),
      sa: Int32Array.from(segA),
      sb: Int32Array.from(segB),
      slen: Float32Array.from(segLen),
      sway: Int32Array.from(segWay),
      ways,
      meta: meta || {}
    };

    // Adjacency in compressed form: half-edges out of each node.
    const deg = new Int32Array(n + 1);
    for (let s = 0; s < m; s++) {
      deg[G.sa[s]]++;
      deg[G.sb[s]]++;
    }
    const off = new Int32Array(n + 1);
    for (let i = 0; i < n; i++) off[i + 1] = off[i] + deg[i];
    const fill = off.slice(0, n);
    const hSeg = new Int32Array(2 * m);
    const hTo = new Int32Array(2 * m);
    const hFwd = new Uint8Array(2 * m);
    for (let s = 0; s < m; s++) {
      const a = G.sa[s];
      const b = G.sb[s];
      let h = fill[a]++;
      hSeg[h] = s;
      hTo[h] = b;
      hFwd[h] = 1;
      h = fill[b]++;
      hSeg[h] = s;
      hTo[h] = a;
      hFwd[h] = 0;
    }
    G.off = off;
    G.hSeg = hSeg;
    G.hTo = hTo;
    G.hFwd = hFwd;

    // Which travel modes can reach each node.
    const mask = new Uint8Array(n);
    for (let s = 0; s < m; s++) {
      const w = ways[G.sway[s]].mask;
      mask[G.sa[s]] |= w;
      mask[G.sb[s]] |= w;
    }
    G.mask = mask;

    // Snapping index.
    G.grid = new Map();
    for (let i = 0; i < n; i++) {
      const k = gridKey(G.lat[i], G.lng[i]);
      let list = G.grid.get(k);
      if (!list) G.grid.set(k, (list = []));
      list.push(i);
    }

    // Parks, gardens, water and woods as ~75 m cells.
    G.green = greenCells(greenEls);
    const sgreen = new Float32Array(m);
    if (G.green.size) {
      for (let s = 0; s < m; s++) {
        const a = G.sa[s];
        const b = G.sb[s];
        const k = Math.max(1, Math.ceil(G.slen[s] / 40));
        let hits = 0;
        for (let j = 0; j < k; j++) {
          const t = (j + 0.5) / k;
          const c = h3.latLngToCell(G.lat[a] + (G.lat[b] - G.lat[a]) * t, G.lng[a] + (G.lng[b] - G.lng[a]) * t, GREEN_RES);
          if (G.green.has(c)) hits++;
        }
        sgreen[s] = hits / k;
      }
    }
    G.sgreen = sgreen;
    G.components = {};
    G.buildMs = Math.round(performance.now() - t0);
    return G;
  }

  function gridKey(la, ln) {
    return Math.floor(la / GRID_DEG) * 1000003 + Math.floor(ln / GRID_DEG);
  }

  function greenCells(list) {
    const set = new Set();
    const markLine = (pts) => {
      for (let i = 0; i < pts.length; i++) {
        const p = pts[i];
        set.add(h3.latLngToCell(p.lat, p.lon, GREEN_RES));
        if (i > 0) {
          const q = pts[i - 1];
          const d = fastDist(q.lat, q.lon, p.lat, p.lon);
          const k = Math.floor(d / 40);
          for (let j = 1; j <= k; j++) {
            const t = j / (k + 1);
            set.add(h3.latLngToCell(q.lat + (p.lat - q.lat) * t, q.lon + (p.lon - q.lon) * t, GREEN_RES));
          }
        }
      }
    };
    const runs = (geom) => {
      const out = [];
      let cur = [];
      (geom || []).forEach((g) => {
        if (g && typeof g.lat === "number") cur.push(g);
        else if (cur.length) {
          out.push(cur);
          cur = [];
        }
      });
      if (cur.length) out.push(cur);
      return out;
    };
    const fillRing = (geom) => {
      if (!geom || geom.length < 4 || geom.some((g) => !g)) return;
      const a = geom[0];
      const z = geom[geom.length - 1];
      if (Math.abs(a.lat - z.lat) > 1e-7 || Math.abs(a.lon - z.lon) > 1e-7) return;
      try {
        const cells = h3.polygonToCells(geom.map((g) => [g.lat, g.lon]), GREEN_RES);
        if (cells.length <= 40000) cells.forEach((c) => set.add(c));
      } catch (e) {
        /* odd shapes are skipped */
      }
    };
    list.forEach((el) => {
      if (el.type === "way") {
        runs(el.geometry).forEach(markLine);
        fillRing(el.geometry);
      } else if (el.type === "relation") {
        (el.members || []).forEach((mb) => {
          if (mb.type !== "way" || !mb.geometry) return;
          runs(mb.geometry).forEach(markLine);
          if (mb.role !== "inner") fillRing(mb.geometry);
        });
      }
    });
    return set;
  }

  // Connected parts of the network for one travel mode (ignoring one-way
  // rules), so a trip is never snapped to an isolated scrap of road.
  function components(G, mode) {
    if (G.components[mode]) return G.components[mode];
    const bit = MODE_BIT[mode];
    const comp = new Int32Array(G.n).fill(-1);
    const sizes = [];
    const stack = [];
    for (let i = 0; i < G.n; i++) {
      if (comp[i] !== -1 || !(G.mask[i] & bit)) continue;
      const id = sizes.length;
      let size = 0;
      comp[i] = id;
      stack.push(i);
      while (stack.length) {
        const v = stack.pop();
        size++;
        for (let h = G.off[v]; h < G.off[v + 1]; h++) {
          if (!(G.ways[G.sway[G.hSeg[h]]].mask & bit)) continue;
          const u = G.hTo[h];
          if (comp[u] === -1) {
            comp[u] = id;
            stack.push(u);
          }
        }
      }
      sizes.push(size);
    }
    let main = -1;
    let best = 0;
    sizes.forEach((s, i) => {
      if (s > best) {
        best = s;
        main = i;
      }
    });
    G.components[mode] = { comp, sizes, main };
    return G.components[mode];
  }

  // Nearest node that the travel mode can use, on the main part of the
  // network. Returns { node, distM } or null.
  function snap(G, mode, la, ln) {
    const bit = MODE_BIT[mode];
    const cc = components(G, mode);
    const i0 = Math.floor(la / GRID_DEG);
    const j0 = Math.floor(ln / GRID_DEG);
    let best = -1;
    let bestD = Infinity;
    for (let r = 0; r <= 15; r++) {
      for (let di = -r; di <= r; di++) {
        for (let dj = -r; dj <= r; dj++) {
          if (Math.max(Math.abs(di), Math.abs(dj)) !== r) continue;
          const list = G.grid.get((i0 + di) * 1000003 + (j0 + dj));
          if (!list) continue;
          for (const v of list) {
            if (!(G.mask[v] & bit) || cc.comp[v] !== cc.main) continue;
            const d = fastDist(la, ln, G.lat[v], G.lng[v]);
            if (d < bestD) {
              bestD = d;
              best = v;
            }
          }
        }
      }
      // Anything found within the ring radius can't be beaten further out.
      if (best >= 0 && bestD <= r * GRID_DEG * 97000) break;
    }
    return best >= 0 ? { node: best, distM: bestD } : null;
  }

  // ---------- loading with caches ----------
  const memory = [];
  // Loads in progress, so a prefetch and a later "Find routes" share one
  // download. Each keeps a list of who wants status messages.
  const inflight = new Map();

  function load(from, to, onStatus, opts) {
    const p = plan(from, to, opts);
    if (p.D > MAX_TRIP_M) {
      const err = new Error("Trip longer than " + MAX_TRIP_M / 1000 + " km");
      err.code = "too_long";
      return Promise.reject(err);
    }
    const hit = memory.find((e) => covers(e, from, to, p.full, p.wide));
    if (hit) return Promise.resolve(hit.graph);
    for (const job of inflight.values()) {
      if (covers(job.entry, from, to, p.full, p.wide)) {
        if (onStatus) {
          job.listeners.add(onStatus);
          if (job.last) onStatus(job.last);
        }
        return job.promise;
      }
    }
    const job = { entry: { poly: p.poly, full: p.full, wide: p.wide, from: p.from, to: p.to }, listeners: new Set(onStatus ? [onStatus] : []), last: null };
    const say = (msg) => {
      job.last = msg;
      job.listeners.forEach((fn) => {
        try {
          fn(msg);
        } catch (e) {
          /* ignore */
        }
      });
    };
    const key = p.full + "|" + p.wide + "|" + p.from.map((v) => v.toFixed(4)).join(",") + "|" + p.to.map((v) => v.toFixed(4)).join(",");
    job.promise = loadFresh(from, to, p, say).finally(() => inflight.delete(key));
    inflight.set(key, job);
    return job.promise;
  }

  // Start loading the streets for a trip in the background (for example as
  // soon as both points are chosen). Errors are left for the real request.
  function prefetch(from, to) {
    load(from, to, null).catch(() => {});
  }

  async function loadFresh(from, to, p, onStatus) {

    let json = null;
    let source = null;
    const stored = await cacheAll();
    const fresh = stored.filter((x) => Date.now() - x.savedAt < KEEP_DAYS * 86400000);
    const cached = fresh.find((x) => covers(x, from, to, p.full, p.wide));
    if (cached) {
      try {
        json = JSON.parse(cached.text);
        source = "cache";
      } catch (e) {
        json = null;
      }
    }
    if (!json) {
      const r = await download(p.query, onStatus);
      json = r.json;
      source = r.endpoint;
      const key = p.full + "|" + p.wide + "|" + p.from.map((v) => v.toFixed(4)).join(",") + "|" + p.to.map((v) => v.toFixed(4)).join(",");
      cachePut({ key, savedAt: Date.now(), poly: p.poly, full: p.full, wide: p.wide, buf: p.buf, from: p.from, to: p.to, text: r.text });
    }
    if (onStatus) onStatus("Building the street network…");
    await new Promise((r) => setTimeout(r, 0));
    const meta = {
      full: p.full,
      wide: cached ? !!cached.wide : p.wide,
      buf: cached && cached.buf ? cached.buf : p.buf,
      from: cached ? cached.from : p.from,
      to: cached ? cached.to : p.to,
      poly: cached ? cached.poly : p.poly,
      source,
      loadedAt: Date.now()
    };
    const graph = buildGraph(json, meta);
    if (!graph.m) throw new Error("No streets found around this trip");
    memory.unshift({ poly: meta.poly, full: p.full, wide: meta.wide, from: meta.from, to: meta.to, graph });
    memory.length = Math.min(memory.length, 4);
    return graph;
  }

  window.RidaRoadGraph = {
    MODE_BIT,
    MAX_TRIP_M,
    FULL_TRIP_M,
    plan,
    corridor,
    load,
    prefetch,
    buildGraph,
    wayProfile,
    snap,
    components,
    fastDist,
    _memory: memory
  };
})();
