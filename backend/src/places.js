/*
 * Place search for the app. Three sources, fastest first:
 *   1. a built-in list of Bengaluru wards and landmarks (answers instantly),
 *   2. Photon (OpenStreetMap), 3. Nominatim (OpenStreetMap).
 * Photon and Nominatim are asked at the same time; whichever answers with
 * something first wins, and each has a short time limit so one slow service
 * can't hold up the screen. Answers are cached for a few minutes.
 */
const fs = require("fs");
const path = require("path");

const BBOX = [77.4, 12.8, 77.86, 13.22]; // west, south, east, north
const CENTER = [12.9716, 77.5946];

function norm(s) {
  return String(s || "")
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/[^a-z0-9 ]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function inBox(lat, lng) {
  return lng >= BBOX[0] && lng <= BBOX[2] && lat >= BBOX[1] && lat <= BBOX[3];
}

function distM(a, b, c, d) {
  const R = 6371000;
  const rad = Math.PI / 180;
  const dLat = (c - a) * rad;
  const dLng = (d - b) * rad;
  const x = Math.sin(dLat / 2) ** 2 + Math.cos(a * rad) * Math.cos(c * rad) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(x));
}

class LRU {
  constructor(max, ttlMs) {
    this.max = max;
    this.ttl = ttlMs;
    this.m = new Map();
  }
  get(k) {
    const e = this.m.get(k);
    if (!e) return undefined;
    if (Date.now() - e.at > this.ttl) {
      this.m.delete(k);
      return undefined;
    }
    this.m.delete(k);
    this.m.set(k, e);
    return e.v;
  }
  set(k, v) {
    this.m.set(k, { v, at: Date.now() });
    if (this.m.size > this.max) this.m.delete(this.m.keys().next().value);
  }
}

function withTimeout(promiseFactory, ms) {
  const ctl = new AbortController();
  const t = setTimeout(() => ctl.abort(), ms);
  return promiseFactory(ctl.signal).finally(() => clearTimeout(t));
}

class Places {
  constructor(cfg, gazetteerFile) {
    this.cfg = cfg;
    this.ua = "Rida-test-build/1.0" + (cfg.contactEmail ? " (" + cfg.contactEmail + ")" : "");
    this.cache = new LRU(800, 10 * 60 * 1000);
    this.fetch = global.fetch ? global.fetch.bind(global) : null;
    this.gaz = [];
    try {
      this.gaz = JSON.parse(fs.readFileSync(gazetteerFile || path.join(__dirname, "..", "data", "gazetteer.json"), "utf8")).map((g) => Object.assign({ key: norm(g.n) }, g));
    } catch (e) {
      console.warn("No gazetteer file found; place search will use the online services only.");
    }
  }

  // ---------- built-in list ----------
  local(q, limit = 6) {
    const nq = norm(q);
    if (!nq) return [];
    const words = nq.split(" ");
    const out = [];
    this.gaz.forEach((g) => {
      let score = 0;
      if (g.key === nq) score = 100;
      else if (g.key.startsWith(nq)) score = 80;
      else if (g.key.split(" ").some((w) => w.startsWith(nq))) score = 60;
      else if (words.length > 1 && words.every((w) => g.key.includes(w))) score = 50;
      else if (nq.length >= 3 && g.key.includes(nq)) score = 35;
      if (!score) return;
      if (g.m) score += 6;
      if (g.t === "l") score += 3;
      out.push({ g, score });
    });
    out.sort((a, b) => b.score - a.score || a.g.n.length - b.g.n.length);
    return out.slice(0, limit).map(({ g }) => ({
      id: "gz:" + g.key,
      name: g.n,
      sub: g.t === "l" ? "Bengaluru landmark" : "Area in Bengaluru",
      lat: g.lat,
      lng: g.lng,
      kind: g.t === "l" ? "landmark" : "area",
      source: "local"
    }));
  }

  nearest(lat, lng) {
    let best = null;
    let bd = Infinity;
    this.gaz.forEach((g) => {
      const d = distM(lat, lng, g.lat, g.lng);
      if (d < bd) {
        bd = d;
        best = g;
      }
    });
    return best ? { g: best, d: bd } : null;
  }

  // ---------- online ----------
  async getJSON(url) {
    if (!this.fetch) throw new Error("fetch is not available");
    return withTimeout(async (signal) => {
      const r = await this.fetch(url, { signal, headers: { "User-Agent": this.ua, Accept: "application/json", "Accept-Language": "en" } });
      if (!r.ok) throw new Error("HTTP " + r.status);
      return r.json();
    }, this.cfg.upstreamTimeoutMs);
  }

  fromPhoton(json) {
    return ((json && json.features) || [])
      .map((f) => {
        const p = f.properties || {};
        const c = (f.geometry && f.geometry.coordinates) || [];
        const lat = Number(c[1]);
        const lng = Number(c[0]);
        if (!isFinite(lat) || !isFinite(lng) || !inBox(lat, lng)) return null;
        const name = p.name || [p.street, p.housenumber].filter(Boolean).join(" ") || p.district || p.city;
        if (!name) return null;
        const sub = [p.street && p.street !== name ? p.street : null, p.suburb || p.district || p.locality, p.city || p.county].filter(Boolean).join(", ");
        return { id: "ph:" + (p.osm_type || "") + (p.osm_id || "") + ":" + lat.toFixed(4) + "," + lng.toFixed(4), name, sub, lat, lng, kind: p.osm_value || p.type || "place", source: "photon" };
      })
      .filter(Boolean);
  }

  fromNominatim(arr) {
    return (Array.isArray(arr) ? arr : [])
      .map((r) => {
        const lat = Number(r.lat);
        const lng = Number(r.lon);
        if (!isFinite(lat) || !isFinite(lng) || !inBox(lat, lng)) return null;
        const a = r.address || {};
        const name = r.name || (r.display_name || "").split(",")[0];
        if (!name) return null;
        const sub = [a.road && a.road !== name ? a.road : null, a.suburb || a.neighbourhood || a.city_district, a.city || a.town || a.state_district].filter(Boolean).join(", ");
        return { id: "nm:" + r.osm_type + r.osm_id, name, sub, lat, lng, kind: r.type || "place", source: "nominatim" };
      })
      .filter(Boolean);
  }

  photonSearch(q, lat, lng) {
    const base = this.cfg.photonUrl.replace(/\/?$/, "/");
    const url = base + "api/?q=" + encodeURIComponent(q) + "&limit=7&lang=en&lat=" + lat + "&lon=" + lng + "&bbox=" + BBOX.join(",");
    return this.getJSON(url).then((j) => this.fromPhoton(j));
  }

  nominatimSearch(q) {
    const base = this.cfg.nominatimUrl.replace(/\/?$/, "/");
    const url = base + "search?q=" + encodeURIComponent(q) + "&format=jsonv2&limit=7&addressdetails=1&countrycodes=in&bounded=1&viewbox=" + [BBOX[0], BBOX[3], BBOX[2], BBOX[1]].join(",");
    return this.getJSON(url).then((j) => this.fromNominatim(j));
  }

  // First online source to return something wins.
  race(promises) {
    return new Promise((resolve) => {
      let left = promises.length;
      const failed = [];
      promises.forEach((p) =>
        p.then(
          (v) => {
            if (v && v.length) resolve(v);
            else if (!--left) resolve([]);
          },
          (e) => {
            failed.push(e);
            if (!--left) resolve([]);
          }
        )
      );
    });
  }

  async search(q, opts = {}) {
    q = String(q || "").trim().slice(0, 120);
    const lat = Number(opts.lat) || CENTER[0];
    const lng = Number(opts.lng) || CENTER[1];
    const local = this.local(q, 5);
    if (q.length < 2) return { query: q, results: local, source: "local" };
    if (opts.localOnly) return { query: q, results: local, source: "local" };
    const key = "s:" + norm(q);
    let online = this.cache.get(key);
    let source = "cache";
    if (!online) {
      online = await this.race([this.photonSearch(q, lat, lng), this.nominatimSearch(q)]);
      source = online.length ? online[0].source : "none";
      if (online.length) this.cache.set(key, online);
    }
    // Built-in matches that name the same thing as an online result are
    // dropped; the rest are kept in front of the online ones.
    const seen = new Set();
    const merged = [];
    local.concat(online).forEach((r) => {
      const k = norm(r.name);
      if (seen.has(k)) return;
      seen.add(k);
      merged.push(r);
    });
    return { query: q, results: merged.slice(0, 9), source: online.length ? source : "local" };
  }

  async reverse(lat, lng) {
    const key = "r:" + lat.toFixed(4) + "," + lng.toFixed(4);
    const hit = this.cache.get(key);
    if (hit) return hit;
    let out = null;
    const tasks = [];
    const nb = this.cfg.nominatimUrl.replace(/\/?$/, "/");
    tasks.push(
      this.getJSON(nb + "reverse?lat=" + lat + "&lon=" + lng + "&format=jsonv2&zoom=17&addressdetails=1").then((r) => {
        const a = r.address || {};
        const name = r.name || a.road || a.suburb || (r.display_name || "").split(",")[0];
        if (!name) return [];
        const sub = [a.road && a.road !== name ? a.road : null, a.suburb || a.neighbourhood || a.city_district, a.city || a.town].filter(Boolean).join(", ");
        return [{ name, sub, lat, lng, source: "nominatim" }];
      })
    );
    const pb = this.cfg.photonUrl.replace(/\/?$/, "/");
    tasks.push(
      this.getJSON(pb + "reverse?lat=" + lat + "&lon=" + lng + "&lang=en").then((j) => {
        const f = ((j && j.features) || [])[0];
        if (!f) return [];
        const p = f.properties || {};
        const name = p.name || p.street || p.suburb || p.district;
        if (!name) return [];
        const sub = [p.street && p.street !== name ? p.street : null, p.suburb || p.district, p.city].filter(Boolean).join(", ");
        return [{ name, sub, lat, lng, source: "photon" }];
      })
    );
    const r = await this.race(tasks);
    if (r.length) out = r[0];
    if (!out) {
      const n = this.nearest(lat, lng);
      if (n && n.d < 2500) out = { name: "Near " + n.g.n, sub: Math.round(n.d / 10) * 10 + " m away", lat, lng, source: "local" };
      else out = { name: "Dropped pin", sub: lat.toFixed(4) + ", " + lng.toFixed(4), lat, lng, source: "none" };
    }
    this.cache.set(key, out);
    return out;
  }
}

module.exports = { Places, norm, inBox };
