/*
 * Rida: SYNTHETIC test incidents for Bengaluru.
 * Nothing here is real. Hotspots are placed at arbitrary points so the model,
 * clusters and report have something to work on. They say nothing about the
 * real safety of these places. The same data is generated on every device for
 * a given day, so testers see the same picture.
 */
(function () {
  "use strict";
  const U = window.RidaUtil;
  const C = window.RidaCatalog;
  const DAY = 86400000;

  // pattern: persistent = spread over 90 days; emerging = last 14 days only;
  // escalating = increasingly frequent towards today.
  // drift: [north, east] metres the hotspot moved from its oldest to its
  // newest incident (the lat/lng given is where it is now).
  const HOTSPOTS = [
    { lat: 12.9775, lng: 77.572, r: 450, n: 90, types: { theft: 5, snatching: 3, robbery: 1 }, peak: 19, sd: 3, pattern: "persistent", mo: "crowd-groping" },
    { lat: 12.9857, lng: 77.6057, r: 400, n: 85, types: { harassment: 5, groping: 3, stalking: 1, theft: 1 }, peak: 20, sd: 2, pattern: "escalating", mo: "crowd-groping" },
    { lat: 12.974, lng: 77.607, r: 350, n: 40, types: { harassment: 4, stalking: 3, unsafe_spot: 1 }, peak: 22, sd: 1.5, pattern: "emerging", mo: "lone-walker" },
    { lat: 12.9784, lng: 77.6408, r: 400, n: 50, types: { harassment: 5, stalking: 2 }, peak: 23.5, sd: 1.5, pattern: "persistent", mo: "car-follow" },
    { lat: 12.9174, lng: 77.6229, r: 500, n: 55, types: { robbery: 5, assault: 3, snatching: 2 }, peak: 23, sd: 2, pattern: "escalating", mo: "knife-point", drift: [0, 1100] },
    { lat: 13.0285, lng: 77.54, r: 450, n: 75, types: { snatching: 6, theft: 2, harassment: 1 }, peak: 19, sd: 2, pattern: "persistent", mo: "bike-pair" },
    { lat: 12.9569, lng: 77.7011, r: 450, n: 60, types: { vehicle_theft: 6, theft: 3 }, peak: 14, sd: 4, pattern: "persistent", mo: null },
    { lat: 12.9644, lng: 77.5776, r: 350, n: 85, types: { groping: 4, theft: 4, harassment: 2 }, peak: 17, sd: 3, pattern: "persistent", mo: "crowd-groping" },
    { lat: 12.9352, lng: 77.6245, r: 350, n: 38, types: { harassment: 4, stalking: 3, unsafe_spot: 2 }, peak: 21, sd: 2, pattern: "emerging", mo: "auto-follow" },
    { lat: 12.9698, lng: 77.75, r: 400, n: 45, types: { harassment: 5, stalking: 2 }, peak: 23, sd: 1.5, pattern: "persistent", mo: "car-follow" },
    { lat: 13.008, lng: 77.696, r: 500, n: 35, types: { robbery: 4, assault: 3 }, peak: 0, sd: 2, pattern: "emerging", mo: "knife-point", drift: [500, 900] },
    { lat: 13.0285, lng: 77.5197, r: 600, n: 25, types: { assault: 4, murder: 1, kidnapping: 1 }, peak: 1, sd: 3, pattern: "persistent", mo: null }
  ];

  // A travelling series: chain snatching by two people on a two-wheeler,
  // working its way south-west from Bellandur towards BTM Layout over the
  // last three weeks, mostly 19:00-22:00. It is here so the console's
  // movement tracking has something to find; it is as made-up as everything
  // else in this file.
  const MOVING = [
    { from: [12.9330, 77.6700], to: [12.9100, 77.6270], daysBack: [20, 0], n: 18, type: "snatching", mo: "bike-pair", peak: 20.5, sd: 1, scatterM: 260 }
  ];

  const BACKGROUND_TYPES = {
    harassment: 20, stalking: 6, groping: 6, unsafe_spot: 5, snatching: 15,
    robbery: 9, assault: 9, vehicle_theft: 12, theft: 18
  };

  const SOURCE_MIX = {
    harassment: { fir: 0.15, call112: 0.45, app: 0.4 },
    street: { fir: 0.45, call112: 0.35, app: 0.2 },
    violent: { fir: 0.7, call112: 0.3 }
  };

  const MO_BY_GROUP = {
    harassment: ["auto-follow", "car-follow", "crowd-groping", "lone-walker"],
    street: ["bike-pair", "knife-point", "lone-walker"],
    violent: ["knife-point"]
  };

  // Synthetic reporters (no real people): "rp_000" to "rp_089".
  const REPORTERS = 90;

  function dayKey(ms) {
    const d = new Date(ms);
    return d.getFullYear() + "-" + (d.getMonth() + 1) + "-" + d.getDate();
  }

  function startOfDay(ms) {
    const d = new Date(ms);
    d.setHours(0, 0, 0, 0);
    return d.getTime();
  }

  function generate(nowMs) {
    const now = nowMs || Date.now();
    const rand = U.rng(U.hashString("rida-synthetic-" + dayKey(now)));
    const base = startOfDay(now);
    const out = [];
    let seq = 0;
    const box = C.HOME_OUTLINE.reduce(
      (b, p) => ({ minLat: Math.min(b.minLat, p[0]), maxLat: Math.max(b.maxLat, p[0]), minLng: Math.min(b.minLng, p[1]), maxLng: Math.max(b.maxLng, p[1]) }),
      { minLat: 90, maxLat: -90, minLng: 180, maxLng: -180 }
    );

    function timeFor(pattern, peak, sd) {
      const u = rand();
      let daysBack;
      if (pattern === "emerging") daysBack = u * 14;
      else if (pattern === "escalating") daysBack = 90 * Math.pow(u, 2.2);
      else daysBack = u * 90;
      let hour = peak + U.gauss(rand) * sd;
      hour = ((hour % 24) + 24) % 24;
      const day = base - Math.floor(daysBack) * DAY;
      return day + hour * 3600000 + Math.floor(rand() * 60) * 60000;
    }

    function make(type, lat, lng, ts, mo, forceSource) {
      const group = C.TYPES[type].group;
      const source = forceSource || U.pickWeighted(rand, SOURCE_MIX[group]);
      const rec = {
        id: "s2_" + seq++,
        synthetic: true,
        kind: type,
        lat: +lat.toFixed(6),
        lng: +lng.toFixed(6),
        ts: ts,
        createdAt: ts + Math.floor(rand() * 3) * 3600000,
        source: source,
        mo: mo || null,
        status: null,
        arrest: false,
        reporterRole: null
      };
      if (source === "call112") {
        rec.createdAt = ts + Math.floor(rand() * 10) * 60000;
      } else if (source === "fir") {
        if (group !== "harassment") rec.arrest = rand() < 0.18;
      } else {
        rec.reporterRole = group === "harassment" ? "woman" : rand() < 0.55 ? "man" : "woman";
        // A pool of synthetic reporters, so repeat reports by one person can
        // be told apart from reports by different people.
        const who = Math.floor(rand() * REPORTERS);
        rec.uid = "rp_" + String(who).padStart(3, "0");
        rec.createdAt = ts + Math.floor(rand() * 90) * 60000;
        rec.status = "pending";
      }
      return rec;
    }

    // The same incident often reaches the police more than once. These
    // copies let the console show records being linked into one incident.
    function duplicates(rec) {
      const group = C.TYPES[rec.kind].group;
      const near = (m) => {
        const a = rand() * 2 * Math.PI;
        const d = Math.sqrt(rand()) * m;
        return U.offsetM(rec.lat, rec.lng, Math.cos(a) * d, Math.sin(a) * d);
      };
      // An FIR whose incident was first phoned in to 112.
      if (rec.source === "fir" && group !== "harassment" && rand() < 0.3) {
        const p = near(120);
        out.push(make(rec.kind, p[0], p[1], rec.ts - (5 + Math.floor(rand() * 45)) * 60000, rec.mo, "call112"));
      }
      // Two women reporting the same harassment.
      if (rec.source === "app" && group === "harassment" && rand() < 0.15) {
        const p = near(80);
        const twin = make(rec.kind, p[0], p[1], rec.ts + Math.floor((rand() - 0.5) * 80) * 60000, rec.mo, "app");
        twin.reporterRole = "woman";
        out.push(twin);
      }
      // A Rida report that matches an FIR filed later.
      if (rec.source === "app" && group === "street" && rec.status === "pending" && rand() < 0.14) {
        const p = near(150);
        const fir = make(rec.kind, p[0], p[1], rec.ts + Math.floor((rand() - 0.3) * 60) * 60000, rec.mo, "fir");
        fir.createdAt = rec.ts + (3 + Math.floor(rand() * 20)) * 3600000;
        out.push(fir);
      }
    }

    function add(rec) {
      out.push(rec);
      duplicates(rec);
    }

    // Hotspots
    HOTSPOTS.forEach((h) => {
      for (let i = 0; i < h.n; i++) {
        const type = U.pickWeighted(rand, h.types);
        const group = C.TYPES[type].group;
        const sdM = h.r / 2;
        const gN = U.gauss(rand) * sdM;
        const gE = U.gauss(rand) * sdM;
        const ts = timeFor(h.pattern, h.peak, h.sd);
        let cN = 0, cE = 0;
        if (h.drift) {
          const span = h.pattern === "emerging" ? 14 : 90;
          const age = Math.min(1, Math.max(0, (base - ts) / DAY / span));
          cN = -age * h.drift[0];
          cE = -age * h.drift[1];
        }
        const [lat, lng] = U.offsetM(h.lat, h.lng, gN + cN, gE + cE);
        let mo = null;
        if (h.mo && rand() < 0.65) mo = h.mo;
        else if (rand() < 0.25) mo = U.pick(rand, MO_BY_GROUP[group]);
        add(make(type, lat, lng, ts, mo));
      }
    });

    // Travelling series: each incident sits on the line from start to end
    // at the point matching its date, with some scatter.
    MOVING.forEach((s) => {
      for (let i = 0; i < s.n; i++) {
        const daysBack = s.daysBack[1] + rand() * (s.daysBack[0] - s.daysBack[1]);
        const f = (s.daysBack[0] - daysBack) / (s.daysBack[0] - s.daysBack[1]);
        let hour = s.peak + U.gauss(rand) * s.sd;
        hour = ((hour % 24) + 24) % 24;
        const ts = base - Math.floor(daysBack) * DAY + hour * 3600000 + Math.floor(rand() * 60) * 60000;
        const la = s.from[0] + (s.to[0] - s.from[0]) * f;
        const ln = s.from[1] + (s.to[1] - s.from[1]) * f;
        const [lat, lng] = U.offsetM(la, ln, U.gauss(rand) * s.scatterM, U.gauss(rand) * s.scatterM);
        add(make(s.type, lat, lng, ts, s.mo));
      }
    });

    // Background spread across the city
    let made = 0, guard = 0;
    while (made < 320 && guard < 20000) {
      guard++;
      const lat = box.minLat + rand() * (box.maxLat - box.minLat);
      const lng = box.minLng + rand() * (box.maxLng - box.minLng);
      if (!U.pointInPolygon(lat, lng, C.HOME_OUTLINE)) continue;
      const type = U.pickWeighted(rand, BACKGROUND_TYPES);
      const group = C.TYPES[type].group;
      const peak = group === "harassment" ? 20 : 17;
      const ts = timeFor("persistent", peak, 5);
      const mo = rand() < 0.2 ? U.pick(rand, MO_BY_GROUP[group]) : null;
      add(make(type, lat, lng, ts, mo));
      made++;
    }

    // Rare violent incidents (police data only)
    for (let i = 0; i < 10; i++) {
      let lat, lng;
      do {
        lat = box.minLat + rand() * (box.maxLat - box.minLat);
        lng = box.minLng + rand() * (box.maxLng - box.minLng);
      } while (!U.pointInPolygon(lat, lng, C.HOME_OUTLINE));
      const type = i < 6 ? "murder" : "kidnapping";
      add(make(type, lat, lng, timeFor("persistent", 22, 4), null));
    }

    out.sort((a, b) => a.ts - b.ts);
    return out;
  }

  // The day's records include the rest of today. Only those already on file
  // (reported by now) are shown, so new incidents keep arriving through the
  // day, the way they would from a live feed.
  function visible(list, nowMs) {
    const now = nowMs || Date.now();
    return list.filter((r) => r.ts <= now && (r.createdAt || r.ts) <= now);
  }

  window.RidaSeed = { generate, visible, HOTSPOTS, MOVING, REPORTERS };
})();
