/* Rida: shared helpers (no dependencies). */
(function () {
  "use strict";

  const U = {};

  // ---------- deterministic random numbers ----------
  U.rng = function (seed) {
    let a = seed >>> 0;
    return function () {
      a = (a + 0x6d2b79f5) >>> 0;
      let t = a;
      t = Math.imul(t ^ (t >>> 15), t | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  };

  U.hashString = function (str) {
    let h = 2166136261 >>> 0;
    for (let i = 0; i < str.length; i++) {
      h ^= str.charCodeAt(i);
      h = Math.imul(h, 16777619);
    }
    return h >>> 0;
  };

  // Gaussian sample using Box-Muller.
  U.gauss = function (rand) {
    let u = 0, v = 0;
    while (u === 0) u = rand();
    while (v === 0) v = rand();
    return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v);
  };

  U.pick = function (rand, items) {
    return items[Math.floor(rand() * items.length) % items.length];
  };

  U.pickWeighted = function (rand, weights) {
    // weights: { key: weight }
    const keys = Object.keys(weights);
    let total = 0;
    keys.forEach((k) => (total += weights[k]));
    let r = rand() * total;
    for (const k of keys) {
      r -= weights[k];
      if (r <= 0) return k;
    }
    return keys[keys.length - 1];
  };

  // ---------- geo ----------
  const R = 6371000;
  const toRad = (d) => (d * Math.PI) / 180;

  U.distM = function (lat1, lng1, lat2, lng2) {
    const dLat = toRad(lat2 - lat1);
    const dLng = toRad(lng2 - lng1);
    const a = Math.sin(dLat / 2) ** 2 + Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLng / 2) ** 2;
    return 2 * R * Math.asin(Math.min(1, Math.sqrt(a)));
  };

  // Flat-earth distance in metres: within a few centimetres of distM for
  // the short distances inside a city, and much cheaper.
  // Same sphere as distM (radius 6,371 km).
  const M_PER_DEG = (R * Math.PI) / 180;
  U.fastDistM = function (lat1, lng1, lat2, lng2) {
    const x = (lng2 - lng1) * M_PER_DEG * Math.cos(((lat1 + lat2) * Math.PI) / 360);
    const y = (lat2 - lat1) * M_PER_DEG;
    return Math.sqrt(x * x + y * y);
  };

  // Offset a point by metres north and east.
  U.offsetM = function (lat, lng, north, east) {
    const dLat = north / 111320;
    const dLng = east / (111320 * Math.cos(toRad(lat)));
    return [lat + dLat, lng + dLng];
  };

  // Local planar projection around a reference latitude (metres).
  U.project = function (lat, lng, refLat) {
    return [lng * 111320 * Math.cos(toRad(refLat)), lat * 110540];
  };

  // Distance from point P to polyline (array of [lat,lng]) in metres.
  U.distToPolylineM = function (lat, lng, line) {
    if (!line || line.length === 0) return Infinity;
    const p = U.project(lat, lng, lat);
    let best = Infinity;
    for (let i = 0; i < line.length - 1; i++) {
      const a = U.project(line[i][0], line[i][1], lat);
      const b = U.project(line[i + 1][0], line[i + 1][1], lat);
      const abx = b[0] - a[0], aby = b[1] - a[1];
      const len2 = abx * abx + aby * aby;
      let t = len2 > 0 ? ((p[0] - a[0]) * abx + (p[1] - a[1]) * aby) / len2 : 0;
      t = Math.max(0, Math.min(1, t));
      const x = a[0] + t * abx, y = a[1] + t * aby;
      const d = Math.hypot(p[0] - x, p[1] - y);
      if (d < best) best = d;
    }
    if (line.length === 1) best = U.distM(lat, lng, line[0][0], line[0][1]);
    return best;
  };

  U.polylineLengthM = function (line) {
    let s = 0;
    for (let i = 0; i < line.length - 1; i++) s += U.distM(line[i][0], line[i][1], line[i + 1][0], line[i + 1][1]);
    return s;
  };

  // Resample a polyline every `step` metres. Returns [{lat,lng,segLen}].
  U.samplePolyline = function (line, step) {
    const out = [];
    for (let i = 0; i < line.length - 1; i++) {
      const [la1, ln1] = line[i];
      const [la2, ln2] = line[i + 1];
      const d = U.distM(la1, ln1, la2, ln2);
      const n = Math.max(1, Math.ceil(d / step));
      for (let k = 0; k < n; k++) {
        const t = (k + 0.5) / n;
        out.push({ lat: la1 + (la2 - la1) * t, lng: ln1 + (ln2 - ln1) * t, segLen: d / n });
      }
    }
    return out;
  };

  // Point at fraction f (0..1) along a polyline.
  U.pointAlong = function (line, f) {
    const total = U.polylineLengthM(line);
    let target = total * Math.max(0, Math.min(1, f));
    for (let i = 0; i < line.length - 1; i++) {
      const d = U.distM(line[i][0], line[i][1], line[i + 1][0], line[i + 1][1]);
      if (target <= d || i === line.length - 2) {
        const t = d > 0 ? Math.min(1, target / d) : 0;
        return [line[i][0] + (line[i + 1][0] - line[i][0]) * t, line[i][1] + (line[i + 1][1] - line[i][1]) * t];
      }
      target -= d;
    }
    return line[line.length - 1];
  };

  // Ray-casting point-in-polygon. poly: [[lat,lng],...]
  U.pointInPolygon = function (lat, lng, poly) {
    let inside = false;
    for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
      const yi = poly[i][0], xi = poly[i][1];
      const yj = poly[j][0], xj = poly[j][1];
      const hit = yi > lat !== yj > lat && lng < ((xj - xi) * (lat - yi)) / (yj - yi + 1e-12) + xi;
      if (hit) inside = !inside;
    }
    return inside;
  };

  // ---------- numbers and time ----------
  U.quantile = function (sortedAsc, q) {
    if (!sortedAsc.length) return 0;
    const pos = (sortedAsc.length - 1) * q;
    const lo = Math.floor(pos), hi = Math.ceil(pos);
    return sortedAsc[lo] + (sortedAsc[hi] - sortedAsc[lo]) * (pos - lo);
  };

  U.pct = (x, digits) => (x * 100).toFixed(digits == null ? 0 : digits) + "%";

  U.fmtInt = (n) => Math.round(n).toLocaleString("en-IN");

  U.fmtDate = function (ms) {
    return new Date(ms).toLocaleDateString("en-IN", { day: "numeric", month: "short", year: "numeric" });
  };

  U.fmtDateTime = function (ms) {
    return new Date(ms).toLocaleString("en-IN", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
  };

  U.fmtAgo = function (ms) {
    const s = Math.max(0, (Date.now() - ms) / 1000);
    if (s < 90) return "just now";
    const m = s / 60;
    if (m < 60) return Math.round(m) + " min ago";
    const h = m / 60;
    if (h < 36) return Math.round(h) + " h ago";
    return Math.round(h / 24) + " days ago";
  };

  U.hourLabel = function (h) {
    const hh = ((h % 24) + 24) % 24;
    return String(hh).padStart(2, "0") + ":00";
  };

  U.uid = function (prefix) {
    const r = Math.random().toString(36).slice(2, 8);
    return (prefix || "id") + "_" + Date.now().toString(36) + r;
  };

  // ---------- DOM ----------
  U.$ = (sel, root) => (root || document).querySelector(sel);
  U.$$ = (sel, root) => Array.from((root || document).querySelectorAll(sel));

  U.esc = function (s) {
    return String(s == null ? "" : s)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");
  };

  // Overlays (toasts, dialogs, SOS, fake call) open inside the phone when the
  // customer app is showing, so they don't spill over the frame.
  U.overlayHost = function () {
    return document.querySelector(".phone-screen") || document.body;
  };

  U.toast = function (msg, kind) {
    let host = document.getElementById("toast-host");
    if (!host) {
      host = document.createElement("div");
      host.id = "toast-host";
      host.setAttribute("role", "status");
      host.setAttribute("aria-live", "polite");
      U.overlayHost().appendChild(host);
    }
    const el = document.createElement("div");
    el.className = "toast" + (kind ? " toast-" + kind : "");
    el.textContent = msg;
    host.appendChild(el);
    setTimeout(() => el.classList.add("toast-out"), 4200);
    setTimeout(() => el.remove(), 4700);
  };

  // Simple modal. Returns { close, el }.
  U.modal = function (opts) {
    const back = document.createElement("div");
    back.className = "modal-back";
    const box = document.createElement("div");
    box.className = "modal" + (opts.tone ? " modal-" + opts.tone : "");
    box.setAttribute("role", "dialog");
    box.setAttribute("aria-modal", "true");
    box.setAttribute("aria-label", opts.title || "Dialog");
    box.innerHTML =
      (opts.title ? '<h2 class="modal-title">' + U.esc(opts.title) + "</h2>" : "") +
      '<div class="modal-body">' + (opts.html || "") + "</div>" +
      '<div class="modal-actions"></div>';
    const actions = box.querySelector(".modal-actions");
    const close = () => {
      back.remove();
      document.removeEventListener("keydown", onKey);
      if (opts.onClose) opts.onClose();
    };
    (opts.actions || [{ label: "Close" }]).forEach((a, i) => {
      const b = document.createElement("button");
      b.className = "btn " + (a.kind ? "btn-" + a.kind : i === 0 ? "btn-primary" : "btn-quiet");
      b.textContent = a.label;
      b.addEventListener("click", () => {
        const keep = a.onClick ? a.onClick() : false;
        if (keep !== true) close();
      });
      actions.appendChild(b);
    });
    const onKey = (e) => {
      if (e.key === "Escape" && opts.dismissable !== false) close();
    };
    document.addEventListener("keydown", onKey);
    back.addEventListener("click", (e) => {
      if (e.target === back && opts.dismissable !== false) close();
    });
    back.appendChild(box);
    U.overlayHost().appendChild(back);
    const first = actions.querySelector("button");
    if (first) first.focus();
    return { close, el: box };
  };

  U.download = function (filename, content, mime) {
    const blob = new Blob([content], { type: mime || "text/plain" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    setTimeout(() => {
      URL.revokeObjectURL(url);
      a.remove();
    }, 500);
  };

  U.csv = function (rows) {
    return rows
      .map((r) =>
        r
          .map((c) => {
            const s = String(c == null ? "" : c);
            return /[",\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
          })
          .join(",")
      )
      .join("\n");
  };

  window.RidaUtil = U;
})();
