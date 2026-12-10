/*
 * Rida: shared analysis for the police console and the weekly briefing.
 *
 * "Triangulation" of a Repeat-Pattern Cluster combines three things:
 *   1. Source agreement: do FIR (CCTNS), Dial 112 and Rida reports all point
 *      to the same cells? Independent record types agreeing is the strongest
 *      sign that a cluster is real and not an artefact of one data source.
 *   2. Linked series: incidents in the cluster that share a method (for
 *      example "two people on a two-wheeler"), joined in time order, and how
 *      far their centre has moved between the first and second half.
 *   3. Patrol points: the ~200 m cells inside the cluster with the highest
 *      risk for the selected shift, inside a ~2 km patrol box.
 * Everything here describes places and patterns, never people.
 */
(function () {
  "use strict";
  const U = window.RidaUtil;
  const C = window.RidaCatalog;
  const DAY = 86400000;

  const STATUS = {
    Escalating: { color: "#c2413b", note: "More incidents in the last 2 weeks than in the 6 weeks before." },
    Persistent: { color: "#8a5a10", note: "Repeat incidents week after week." },
    Emerging: { color: "#2f5597", note: "Appeared in the last 2 weeks." }
  };
  const STATUS_ORDER = ["Escalating", "Persistent", "Emerging"];
  const GROUP_COLORS = { harassment: "#9c3d86", street: "#c2413b", violent: "#6e1f2a" };
  const LEVEL_FILL = [null, "#e8a33d", "#db6a33", "#b8322c"];
  const SERIES_COLOR = "#0e7c86";
  const SHORT = { fir: "FIR", call112: "Dial 112", import: "File", app: "Rida" };
  const FONT = "Mukta, system-ui, sans-serif";

  // ---------- words ----------
  function mainCrime(cl) {
    const t = C.TYPES[cl.topType];
    return t ? t.label : String(cl.topType || "Mixed");
  }

  function peakLabel(cl) {
    return U.hourLabel(cl.peakWindow[0]) + "–" + U.hourLabel(cl.peakWindow[1]);
  }

  function nearestLandmark(lat, lng) {
    let best = null;
    let bestD = Infinity;
    C.LANDMARKS.forEach((l) => {
      const d = U.distM(lat, lng, l.lat, l.lng);
      if (d < bestD) {
        bestD = d;
        best = l;
      }
    });
    return best ? { name: best.name, km: bestD / 1000 } : null;
  }

  function nearLabel(cl) {
    const l = nearestLandmark(cl.center[0], cl.center[1]);
    if (!l) return "";
    return l.km < 1.2 ? "near " + l.name : l.km.toFixed(1) + " km from " + l.name;
  }

  function chanceLabel(p) {
    if (p > 0.99) return "over 99%";
    if (p > 0 && p < 0.01) return "under 1%";
    return U.pct(p);
  }

  function describe(cl) {
    return mainCrime(cl) + ", " + nearLabel(cl) + ", mostly " + peakLabel(cl);
  }

  const DIRS = ["north", "north-east", "east", "south-east", "south", "south-west", "west", "north-west"];
  function bearing(a, b) {
    const r = Math.PI / 180;
    const y = Math.sin((b[1] - a[1]) * r) * Math.cos(b[0] * r);
    const x = Math.cos(a[0] * r) * Math.sin(b[0] * r) - Math.sin(a[0] * r) * Math.cos(b[0] * r) * Math.cos((b[1] - a[1]) * r);
    return (Math.atan2(y, x) / r + 360) % 360;
  }
  function compass(deg) {
    return DIRS[Math.round(deg / 45) % 8];
  }

  function centroid(list) {
    let la = 0;
    let ln = 0;
    list.forEach((r) => {
      la += r.lat;
      ln += r.lng;
    });
    return [la / list.length, ln / list.length];
  }

  // ---------- triangulation ----------
  function triangulate(cl, mdl) {
    const sources = ["fir", "call112", "import", "app"].map((k) => ({ key: k, label: C.SOURCES[k], short: SHORT[k], n: cl.sources[k] || 0 })).filter((s) => s.key !== "import" || s.n > 0);
    const agreeing = Math.min(3, sources.filter((s) => s.n > 0).length);

    // Linked series: each incident is joined to the centre of its period
    // (earlier half, later half). Movement compares the two centres and only
    // counts if the shift is larger than twice its standard error (and at
    // least 150 m), so normal scatter isn't mistaken for a moving pattern.
    let drift = null;
    let hubs = [];
    const s = cl.series;
    if (s.length >= 6) {
      const h1 = s.slice(0, Math.floor(s.length / 2));
      const h2 = s.slice(Math.floor(s.length / 2));
      const a = centroid(h1);
      const b = centroid(h2);
      const m = U.distM(a[0], a[1], b[0], b[1]);
      const spread2 = (list, c) => list.reduce((acc, r) => acc + Math.pow(U.distM(r.lat, r.lng, c[0], c[1]), 2), 0) / Math.max(1, list.length - 1);
      const se = Math.sqrt(spread2(h1, a) / h1.length + spread2(h2, b) / h2.length);
      const deg = bearing(a, b);
      drift = {
        from: a,
        to: b,
        m,
        se,
        deg,
        dir: compass(deg),
        days: Math.max(1, Math.round((s[s.length - 1].ts - s[0].ts) / DAY)),
        moving: m >= 150 && m > 2 * se
      };
      hubs = [
        { kind: "earlier", centre: a, members: h1 },
        { kind: "later", centre: b, members: h2 }
      ];
    } else if (s.length >= 3) {
      hubs = [{ kind: "all", centre: centroid(s), members: s }];
    }

    const patrol = cl.cells
      .map((c) => mdl.cells.get(c))
      .filter(Boolean)
      .sort((x, y) => y.harm - x.harm)
      .slice(0, 3)
      .map((v, i) => ({ n: i + 1, cell: v.cell, harm: v.harm, level: v.level, P: v.P, center: window.RidaModel.cellLatLng(v.cell) }));

    return {
      sources,
      agreeing,
      drift,
      hubs,
      patrol,
      box: { cell: cl.briefCell, center: window.RidaModel.cellLatLng(cl.briefCell), count: cl.briefCells.length },
      landmark: nearestLandmark(cl.center[0], cl.center[1]),
      moLabel: cl.topMo ? C.MO[cl.topMo] : null
    };
  }

  function agreementText(tri) {
    const missing = tri.sources.filter((s) => !s.n).map((s) => s.label);
    if (tri.agreeing === 3) return "All three record types point to the same cells.";
    if (tri.agreeing === 2) return "Two of three record types agree. Nothing yet from " + missing.join(" or ") + ".";
    return "Only one record type so far (" + tri.sources.find((s) => s.n).label + "). Treat with care.";
  }

  function seriesText(cl, tri) {
    if (!tri.moLabel || cl.series.length < 3) return "No shared method yet: incidents here don't link into a series.";
    return (
      cl.series.length + " incidents share the method “" + tri.moLabel.toLowerCase() + "” (" +
      Math.round(cl.linkage * 100) + "% of the cluster). Lines join each one to the centre of its period: hollow dot for the earlier half, solid for the later half."
    );
  }

  function driftText(tri) {
    const d = tri.drift;
    if (!d) return "Not enough linked incidents to tell whether the pattern is moving.";
    if (!d.moving)
      return "No clear movement: over " + d.days + " days the centre shifted " + Math.round(d.m / 10) * 10 + " m, within normal scatter (±" + Math.round((2 * d.se) / 10) * 10 + " m).";
    return "The series has moved about " + Math.round(d.m / 10) * 10 + " m " + d.dir + " over " + d.days + " days, more than normal scatter (±" + Math.round((2 * d.se) / 10) * 10 + " m).";
  }

  function confidenceParts(cl, params) {
    const thr = params.giThreshold;
    // Must match the confidence formula in model.js.
    const z = Math.min(1, Math.max(0, Math.log10(Math.max(cl.zMax, thr) / thr) / 1.5));
    return [
      { label: "How unusual the concentration is", detail: "Gi* z = " + cl.zMax.toFixed(1), pts: z * 35, max: 35 },
      { label: "Record types agreeing", detail: cl.nSources + " of 3", pts: (cl.nSources / 3) * 25, max: 25 },
      { label: "Weeks with incidents", detail: cl.weeksActive + " of 8", pts: (cl.weeksActive / 8) * 25, max: 25 },
      { label: "Incidents sharing a method", detail: Math.round(cl.linkage * 100) + "%", pts: Math.min(1, cl.linkage / 0.8) * 15, max: 15 }
    ];
  }

  // ---------- summary numbers ----------
  // Records are what arrived (an FIR, a call, a report); incidents are what
  // happened, after linking records about the same event. Reports are simply
  // counted: more reports at the same place raise its trust (see model.js).
  function summary(mdl, alerts) {
    const now = mdl.now;
    const w7 = now - 7 * DAY;
    const w14 = now - 14 * DAY;
    const d1 = now - DAY;
    const out = (r) => r.status === "withdrawn";
    const last7 = { total: 0, fir: 0, call112: 0, import: 0, app: 0, incidents: 0, linked: 0, byGroup: { harassment: 0, street: 0, violent: 0 }, byType: {} };
    const last24 = { total: 0, fir: 0, call112: 0, import: 0, app: 0, incidents: 0, byGroup: { harassment: 0, street: 0, violent: 0 } };
    const prev7 = { incidents: 0, app: 0 };
    let repeats7 = 0;

    mdl.records.forEach((r) => {
      if (out(r)) return;
      if (r.ts >= w7) {
        last7.total++;
        last7[r.source]++;
        if (r.source === "app" && r.corroborations >= 2) repeats7++;
      } else if (r.ts >= w14 && r.source === "app") prev7.app++;
      if (r.ts >= d1) {
        last24.total++;
        last24[r.source]++;
      }
    });
    mdl.incidents.forEach((e) => {
      if (e.q <= 0) return;
      if (e.ts >= d1) {
        last24.incidents++;
        last24.byGroup[e.group]++;
      }
      if (e.ts >= w7) {
        last7.incidents++;
        if (e.linked) last7.linked++;
        last7.byGroup[e.group]++;
        const t = (last7.byType[e.kind] = last7.byType[e.kind] || { fir: 0, call112: 0, import: 0, app: 0, total: 0 });
        e.sources.forEach((s) => t[s]++);
        t.total++;
      } else if (e.ts >= w14) prev7.incidents++;
    });

    const clusters = { total: mdl.clusters.length, Escalating: 0, Persistent: 0, Emerging: 0 };
    mdl.clusters.forEach((c) => clusters[c.status]++);
    const a7 = (alerts || []).filter((a) => (a.ts || a.createdAt) >= w7);
    const tests = mdl.records.filter((r) => r.test).length;
    return {
      now,
      last7,
      last24,
      prev7,
      repeats7,
      clusters,
      tests,
      alerts7: { total: a7.length, escalated: a7.filter((a) => a.outcome === "escalated").length, list: a7 }
    };
  }

  // Priority as a short number for lists (expected incidents x severity x
  // confidence).
  function priorityLabel(cl) {
    const p = cl.priority;
    return p >= 10 ? String(Math.round(p)) : p.toFixed(1);
  }

  // ---------- SVG helpers ----------
  const f1 = (v) => (Math.round(v * 10) / 10).toString();

  function bounds(points, padFrac) {
    const b = { minLat: 90, maxLat: -90, minLng: 180, maxLng: -180 };
    points.forEach((p) => {
      b.minLat = Math.min(b.minLat, p[0]);
      b.maxLat = Math.max(b.maxLat, p[0]);
      b.minLng = Math.min(b.minLng, p[1]);
      b.maxLng = Math.max(b.maxLng, p[1]);
    });
    const dLat = (b.maxLat - b.minLat) * (padFrac || 0);
    const dLng = (b.maxLng - b.minLng) * (padFrac || 0);
    return { minLat: b.minLat - dLat, maxLat: b.maxLat + dLat, minLng: b.minLng - dLng, maxLng: b.maxLng + dLng };
  }

  function projector(b, w, h, pad) {
    const kx = Math.cos((((b.minLat + b.maxLat) / 2) * Math.PI) / 180);
    const gw = (b.maxLng - b.minLng) * kx;
    const gh = b.maxLat - b.minLat;
    const s = Math.min((w - 2 * pad) / gw, (h - 2 * pad) / gh);
    const ox = (w - gw * s) / 2;
    const oy = (h - gh * s) / 2;
    const P = (lat, lng) => [ox + (lng - b.minLng) * kx * s, oy + (b.maxLat - lat) * s];
    P.mPerPx = 111000 / s;
    P.bounds = b;
    return P;
  }

  function pathD(poly, P) {
    return (
      "M" +
      poly
        .map((p) => {
          const xy = P(p[0], p[1]);
          return f1(xy[0]) + " " + f1(xy[1]);
        })
        .join("L") +
      "Z"
    );
  }

  function text(x, y, str, attrs) {
    return (
      '<text x="' + f1(x) + '" y="' + f1(y) + '" ' + (attrs || "") + ' paint-order="stroke" stroke="#fff" stroke-width="3" stroke-linejoin="round">' +
      U.esc(str) + "</text>"
    );
  }

  function arrowSVG(x1, y1, x2, y2, color, width) {
    const ang = Math.atan2(y2 - y1, x2 - x1);
    const len = Math.max(8, width * 3.2);
    const p = [ang + Math.PI * 0.82, ang - Math.PI * 0.82].map((a) => f1(x2 + Math.cos(a) * len) + "," + f1(y2 + Math.sin(a) * len));
    const bx = x2 - Math.cos(ang) * len * 0.6;
    const by = y2 - Math.sin(ang) * len * 0.6;
    return (
      '<line x1="' + f1(x1) + '" y1="' + f1(y1) + '" x2="' + f1(bx) + '" y2="' + f1(by) + '" stroke="' + color + '" stroke-width="' + width + '" stroke-linecap="round"/>' +
      '<polygon points="' + f1(x2) + "," + f1(y2) + " " + p.join(" ") + '" fill="' + color + '"/>'
    );
  }

  function scaleBar(P, x, y, metres, label) {
    const px = metres / P.mPerPx;
    return (
      '<g font-size="10.5" fill="#5b6478">' +
      '<path d="M' + f1(x) + " " + f1(y - 4) + "V" + f1(y) + "H" + f1(x + px) + "V" + f1(y - 4) + '" fill="none" stroke="#5b6478" stroke-width="1.3"/>' +
      text(x + px + 5, y + 1, label, 'font-size="10.5" fill="#5b6478"') +
      "</g>"
    );
  }

  function northArrow(x, y) {
    return (
      '<g fill="#5b6478"><polygon points="' + f1(x) + "," + f1(y - 9) + " " + f1(x - 5) + "," + f1(y + 4) + " " + f1(x) + "," + f1(y + 1) + " " + f1(x + 5) + "," + f1(y + 4) + '"/>' +
      text(x, y + 16, "N", 'font-size="10.5" text-anchor="middle" fill="#5b6478" font-weight="700"') +
      "</g>"
    );
  }

  // Cells with level >= 1 and their centres, cached per model result.
  const riskCache = new WeakMap();
  function riskCells(mdl) {
    let list = riskCache.get(mdl);
    if (!list) {
      list = [];
      mdl.cells.forEach((v) => {
        if (v.level >= 1) list.push({ v, c: window.RidaModel.cellLatLng(v.cell) });
      });
      riskCache.set(mdl, list);
    }
    return list;
  }

  function weeksSVG(weeks, o) {
    o = o || {};
    const w = o.w || 360;
    const h = o.h || 118;
    const padT = 18;
    const padB = 22;
    const vals = weeks.slice().reverse(); // oldest first
    const max = Math.max(1, ...vals);
    const bw = (w - 8) / vals.length;
    let s =
      '<svg class="mini-chart" viewBox="0 0 ' + w + " " + h + '" font-family="' + FONT + '" role="img" aria-label="' +
      U.esc("Incidents per week, oldest to newest: " + vals.join(", ")) + '" xmlns="http://www.w3.org/2000/svg">';
    vals.forEach((v, i) => {
      const bh = ((h - padT - padB) * v) / max;
      const x = 4 + i * bw + bw * 0.18;
      const y = h - padB - bh;
      const recent = i >= vals.length - 2;
      s += '<rect x="' + f1(x) + '" y="' + f1(y) + '" width="' + f1(bw * 0.64) + '" height="' + f1(v ? Math.max(bh, 1.5) : 0) + '" rx="2" fill="' + (recent ? o.hot || "#14213d" : "#a9b1c3") + '"/>';
      s += '<text x="' + f1(x + bw * 0.32) + '" y="' + f1(y - 5) + '" text-anchor="middle" font-size="11.5" fill="#3b4459">' + v + "</text>";
    });
    s += '<line x1="2" x2="' + (w - 2) + '" y1="' + (h - padB + 0.5) + '" y2="' + (h - padB + 0.5) + '" stroke="#c5ccd9"/>';
    s += '<text x="4" y="' + (h - 6) + '" font-size="11" fill="#5b6478">8 weeks ago</text>';
    s += '<text x="' + (w - 4) + '" y="' + (h - 6) + '" font-size="11" fill="#5b6478" text-anchor="end">This week</text>';
    return s + "</svg>";
  }

  function hoursSVG(hist, win, o) {
    o = o || {};
    const w = o.w || 360;
    const h = o.h || 104;
    const padT = 20;
    const padB = 20;
    const max = Math.max(1, ...hist);
    const bw = (w - 8) / 24;
    const inWin = (hh) => (hh - win[0] + 24) % 24 < 3;
    let s =
      '<svg class="mini-chart" viewBox="0 0 ' + w + " " + h + '" font-family="' + FONT + '" role="img" aria-label="' +
      U.esc("Incidents by hour of day. Busiest window " + U.hourLabel(win[0]) + " to " + U.hourLabel(win[1]) + ".") + '" xmlns="http://www.w3.org/2000/svg">';
    hist.forEach((v, i) => {
      const bh = ((h - padT - padB) * v) / max;
      const x = 4 + i * bw + bw * 0.12;
      s += '<rect x="' + f1(x) + '" y="' + f1(h - padB - bh) + '" width="' + f1(bw * 0.76) + '" height="' + f1(v ? Math.max(bh, 1.5) : 0) + '" rx="1.5" fill="' + (inWin(i) ? "#e8a33d" : "#a9b1c3") + '"/>';
    });
    s += '<line x1="2" x2="' + (w - 2) + '" y1="' + (h - padB + 0.5) + '" y2="' + (h - padB + 0.5) + '" stroke="#c5ccd9"/>';
    [0, 6, 12, 18].forEach((hh) => {
      s += '<text x="' + f1(4 + hh * bw + 1) + '" y="' + (h - 6) + '" font-size="11" fill="#5b6478">' + U.hourLabel(hh) + "</text>";
    });
    s += '<text x="' + (w - 4) + '" y="12" font-size="11.5" fill="#8a5a10" text-anchor="end" font-weight="700">Busiest ' + U.hourLabel(win[0]) + "–" + U.hourLabel(win[1]) + "</text>";
    return s + "</svg>";
  }

  function sparkSVG(weeks) {
    const vals = weeks.slice().reverse();
    const max = Math.max(1, ...vals);
    const w = 64;
    const h = 18;
    const bw = w / vals.length;
    let s = '<svg class="spark" viewBox="0 0 ' + w + " " + h + '" width="' + w + '" height="' + h + '" aria-hidden="true" xmlns="http://www.w3.org/2000/svg">';
    vals.forEach((v, i) => {
      const bh = (h - 2) * (v / max);
      s += '<rect x="' + f1(i * bw + 1) + '" y="' + f1(h - bh) + '" width="' + f1(bw - 2) + '" height="' + f1(v ? Math.max(bh, 1) : 0) + '" fill="' + (i >= vals.length - 2 ? "#14213d" : "#a9b1c3") + '"/>';
    });
    return s + "</svg>";
  }

  // The "triangulation" graphic: one corner per independent record type.
  function triangleSVG(tri) {
    const V = { fir: [90, 30], call112: [30, 104], app: [150, 104] };
    const n = {};
    tri.sources.forEach((s) => (n[s.key] = s.n));
    let s =
      '<svg class="tri-svg" viewBox="0 0 180 134" font-family="' + FONT + '" role="img" aria-label="' +
      U.esc(tri.agreeing + " of 3 record types agree: " + tri.sources.map((x) => x.label + " " + x.n).join(", ")) + '" xmlns="http://www.w3.org/2000/svg">';
    [["fir", "call112"], ["call112", "app"], ["app", "fir"]].forEach((e) => {
      const on = n[e[0]] > 0 && n[e[1]] > 0;
      s +=
        '<line x1="' + V[e[0]][0] + '" y1="' + V[e[0]][1] + '" x2="' + V[e[1]][0] + '" y2="' + V[e[1]][1] + '" stroke="' + (on ? "#14213d" : "#c5ccd9") +
        '" stroke-width="' + (on ? 2.2 : 1.3) + '"' + (on ? "" : ' stroke-dasharray="4 4"') + "/>";
    });
    ["fir", "call112", "app"].forEach((k) => {
      const [x, y] = V[k];
      const has = n[k] > 0;
      const r = has ? 6 + Math.min(8, Math.sqrt(n[k]) * 1.7) : 5;
      s += '<circle cx="' + x + '" cy="' + y + '" r="' + f1(r) + '" fill="' + (has ? "#14213d" : "#fff") + '" stroke="#14213d" stroke-width="1.5"/>';
      const ly = k === "fir" ? y - r - 6 : y + r + 14;
      s += '<text x="' + x + '" y="' + f1(ly) + '" text-anchor="middle" font-size="12" fill="' + (has ? "#14213d" : "#8a93a8") + '" font-weight="' + (has ? 700 : 500) + '">' + SHORT[k] + " " + n[k] + "</text>";
    });
    s += '<text x="90" y="80" text-anchor="middle" font-size="14" font-weight="800" fill="#14213d">' + tri.agreeing + " of 3</text>";
    return s + "</svg>";
  }

  // Linked series drawn as spokes from each incident to the centre of its
  // period, with an arrow when the centre has really moved.
  function hubsSVG(tri, P, scale) {
    let s = "";
    const k = scale || 1;
    tri.hubs.forEach((h) => {
      const c = P(h.centre[0], h.centre[1]);
      h.members.forEach((r) => {
        const xy = P(r.lat, r.lng);
        s += '<line x1="' + f1(xy[0]) + '" y1="' + f1(xy[1]) + '" x2="' + f1(c[0]) + '" y2="' + f1(c[1]) + '" stroke="' + SERIES_COLOR + '" stroke-width="' + 0.9 * k + '" stroke-opacity="0.55"/>';
      });
    });
    tri.hubs.forEach((h) =>
      h.members.forEach((r) => {
        const xy = P(r.lat, r.lng);
        s += '<circle cx="' + f1(xy[0]) + '" cy="' + f1(xy[1]) + '" r="' + 2.6 * k + '" fill="#fff" stroke="' + SERIES_COLOR + '" stroke-width="' + 1.3 * k + '"/>';
      })
    );
    const moving = tri.drift && tri.drift.moving;
    if (moving) {
      const a = P(tri.drift.from[0], tri.drift.from[1]);
      const z = P(tri.drift.to[0], tri.drift.to[1]);
      s += arrowSVG(a[0], a[1], z[0], z[1], SERIES_COLOR, 3 * k);
    }
    tri.hubs.forEach((h) => {
      if (moving && h.kind === "later") return;
      const c = P(h.centre[0], h.centre[1]);
      s += '<circle cx="' + f1(c[0]) + '" cy="' + f1(c[1]) + '" r="' + 4.6 * k + '" fill="' + (h.kind === "earlier" ? "#fff" : SERIES_COLOR) + '" stroke="' + SERIES_COLOR + '" stroke-width="' + 2.2 * k + '"/>';
    });
    return s;
  }

  // Close-up of one cluster: risk cells, patrol box, cluster cells, incidents,
  // the linked series and its movement.
  function clusterMapSVG(cl, mdl, tri, o) {
    o = o || {};
    const w = o.w || 300;
    const h = o.h || 260;
    const boxes = cl.briefCells.map((c) => window.RidaModel.cellBoundary(c));
    const b = bounds([].concat.apply([], boxes), 0.04);
    const P = projector(b, w, h, 4);
    const from = mdl.now - 28 * DAY;
    const cellSet = new Set(cl.cells);
    let s =
      '<svg class="cl-map" viewBox="0 0 ' + w + " " + h + '" font-family="' + FONT + '" role="img" aria-label="' +
      U.esc("Map of " + cl.id + ", " + nearLabel(cl)) + '" xmlns="http://www.w3.org/2000/svg">';
    s += '<rect width="' + w + '" height="' + h + '" fill="#f3f5f9"/>';
    riskCells(mdl).forEach((e) => {
      if (e.c[0] < b.minLat || e.c[0] > b.maxLat || e.c[1] < b.minLng || e.c[1] > b.maxLng) return;
      s += '<path d="' + pathD(window.RidaModel.cellBoundary(e.v.cell), P) + '" fill="' + LEVEL_FILL[e.v.level] + '" fill-opacity="0.32"/>';
    });
    boxes.forEach((poly) => {
      s += '<path d="' + pathD(poly, P) + '" fill="none" stroke="#14213d" stroke-width="1.4" stroke-dasharray="5 4"/>';
    });
    cl.cells.forEach((c) => {
      s += '<path d="' + pathD(window.RidaModel.cellBoundary(c), P) + '" fill="#14213d" fill-opacity="0.16" stroke="#14213d" stroke-opacity="0.75" stroke-width="0.8"/>';
    });
    mdl.incidents.forEach((r) => {
      if (!cellSet.has(r.cell) || r.ts < from || r.q <= 0) return;
      const xy = P(r.lat, r.lng);
      s += '<circle cx="' + f1(xy[0]) + '" cy="' + f1(xy[1]) + '" r="2.5" fill="' + GROUP_COLORS[r.group] + '" fill-opacity="0.85"/>';
    });
    s += hubsSVG(tri, P, 1);
    tri.patrol.forEach((p) => {
      s += '<path d="' + pathD(window.RidaModel.cellBoundary(p.cell), P) + '" fill="none" stroke="#14213d" stroke-width="2.2"/>';
      const xy = P(p.center[0], p.center[1]);
      s += text(xy[0], xy[1] + 4, "P" + p.n, 'font-size="11" font-weight="800" text-anchor="middle" fill="#14213d"');
    });
    s += scaleBar(P, 10, h - 10, 500, "500 m");
    s += northArrow(w - 14, 16);
    return s + "</svg>";
  }

  // Whole-city overview: high-risk cells for the shift and the ~2 km patrol
  // boxes of every cluster, numbered by rank.
  function cityMapSVG(mdl, o) {
    o = o || {};
    const w = o.w || 760;
    const h = o.h || 700;
    const b = bounds(C.STUDY_OUTLINE, 0.03);
    const P = projector(b, w, h, 8);
    let s =
      '<svg class="city-map" viewBox="0 0 ' + w + " " + h + '" font-family="' + FONT + '" role="img" aria-label="' +
      U.esc("Map of " + C.CITY.name + " with " + mdl.clusters.length + " Repeat-Pattern Clusters") + '" xmlns="http://www.w3.org/2000/svg">';
    s += '<rect width="' + w + '" height="' + h + '" fill="#ffffff"/>';
    s += '<path d="' + pathD(C.STUDY_OUTLINE, P) + '" fill="#f1f3f8" stroke="#8a93a8" stroke-width="1.2"/>';
    riskCells(mdl).forEach((e) => {
      if (e.v.level < 2) return;
      s += '<path d="' + pathD(window.RidaModel.cellBoundary(e.v.cell), P) + '" fill="' + LEVEL_FILL[e.v.level] + '" fill-opacity="0.75"/>';
    });
    mdl.clusters.forEach((cl) => {
      const col = STATUS[cl.status].color;
      cl.briefCells.forEach((bc) => {
        s += '<path d="' + pathD(window.RidaModel.cellBoundary(bc), P) + '" fill="' + col + '" fill-opacity="0.12" stroke="' + col + '" stroke-width="1.6"/>';
      });
    });
    // Landmark labels go right, left, above or below their dot, wherever
    // they don't cover a cluster number or another label.
    const circles = mdl.clusters.map((cl) => {
      const xy = P(cl.center[0], cl.center[1]);
      return { x: xy[0] - 13, y: xy[1] - 13, w: 26, h: 26 };
    });
    const placed = [];
    const hit = (r) => circles.concat(placed).some((o) => r.x < o.x + o.w && r.x + r.w > o.x && r.y < o.y + o.h && r.y + r.h > o.y);
    C.LANDMARKS.filter((l) => l.major).forEach((l) => {
      const xy = P(l.lat, l.lng);
      const x = xy[0];
      const y = xy[1];
      const w = l.name.length * 5.9 + 4;
      const options = [
        { r: { x: x + 4, y: y - 8, w, h: 15 }, tx: x + 5, ty: y + 4, a: "start" },
        { r: { x: x - 4 - w, y: y - 8, w, h: 15 }, tx: x - 5, ty: y + 4, a: "end" },
        { r: { x: x - w / 2, y: y - 21, w, h: 15 }, tx: x, ty: y - 9, a: "middle" },
        { r: { x: x - w / 2, y: y + 4, w, h: 15 }, tx: x, ty: y + 16, a: "middle" }
      ];
      const pick = options.find((o) => !hit(o.r));
      s += '<circle cx="' + f1(x) + '" cy="' + f1(y) + '" r="2.2" fill="#5b6478"/>';
      if (!pick) return;
      placed.push(pick.r);
      s += text(pick.tx, pick.ty, l.name, 'font-size="11" fill="#5b6478" text-anchor="' + pick.a + '"');
    });
    mdl.clusters.forEach((cl) => {
      const xy = P(cl.center[0], cl.center[1]);
      const col = STATUS[cl.status].color;
      s += '<circle cx="' + f1(xy[0]) + '" cy="' + f1(xy[1]) + '" r="10.5" fill="#fff" stroke="' + col + '" stroke-width="2.4"/>';
      s += '<text x="' + f1(xy[0]) + '" y="' + f1(xy[1] + 4) + '" text-anchor="middle" font-size="11.5" font-weight="800" fill="#14213d">' + cl.rank + "</text>";
    });
    s += scaleBar(P, 14, h - 14, 5000, "5 km");
    s += northArrow(w - 18, 20);
    return s + "</svg>";
  }

  window.RidaInsights = {
    STATUS,
    STATUS_ORDER,
    GROUP_COLORS,
    SERIES_COLOR,
    mainCrime,
    peakLabel,
    nearestLandmark,
    nearLabel,
    describe,
    chanceLabel,
    triangulate,
    agreementText,
    seriesText,
    driftText,
    confidenceParts,
    summary,
    priorityLabel,
    weeksSVG,
    hoursSVG,
    sparkSVG,
    triangleSVG,
    clusterMapSVG,
    cityMapSVG
  };
})();
