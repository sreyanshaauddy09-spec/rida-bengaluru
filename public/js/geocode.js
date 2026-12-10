/*
 * Rida: place search for the start and destination boxes.
 *
 * Works like the search in a maps app: type a few letters and get places in
 * Bengaluru, pick one, and it becomes the start or the destination.
 *
 * Where the answers come from:
 *   1. A short list of well-known Bengaluru places (catalog.js), matched on
 *      the device. These answer instantly and keep working with no internet.
 *   2. Photon (photon.komoot.io), a free search over OpenStreetMap data made
 *      for type-ahead. Streets, shops, stations, colleges, hospitals.
 *   3. Nominatim (OpenStreetMap's own search), asked only when the person
 *      presses Enter and Photon found nothing.
 *
 * Every result is limited to a box around Bengaluru. Results that fall
 * outside the city limits the risk model covers are marked, because there is
 * no risk data there.
 *
 * To change provider (Google Places, Ola Maps, Mapbox, MapmyIndia), replace
 * the three network functions fromPhoton, fromNominatim and reverseLookup.
 * Everything else, including the search boxes, stays as it is.
 */
(function () {
  "use strict";

  const U = window.RidaUtil;
  const C = window.RidaCatalog;
  const cfg = () => (window.RIDA_CONFIG && window.RIDA_CONFIG.geocoder) || {};

  const RECENT_KEY = "rida.v1.recents";
  const RECENT_MAX = 5;

  function inBox(lat, lng) {
    const b = cfg().bbox || [77.4, 12.8, 77.86, 13.22];
    return lng >= b[0] && lng <= b[2] && lat >= b[1] && lat <= b[3];
  }
  function inCity(lat, lng) {
    return U.pointInPolygon(lat, lng, C.STUDY_OUTLINE);
  }

  function norm(s) {
    return String(s || "")
      .toLowerCase()
      .normalize("NFD")
      .replace(/[̀-ͯ]/g, "")
      .replace(/[^a-z0-9 ]+/g, " ")
      .replace(/\s+/g, " ")
      .trim();
  }

  function metres(a, b) {
    const R = 6371000;
    const p = Math.PI / 180;
    const x = (b.lng - a.lng) * p * Math.cos(((a.lat + b.lat) / 2) * p);
    const y = (b.lat - a.lat) * p;
    return R * Math.hypot(x, y);
  }

  function makePlace(o) {
    return {
      name: o.name,
      sub: o.sub || "",
      kind: o.kind || "",
      lat: o.lat,
      lng: o.lng,
      source: o.source,
      inside: inCity(o.lat, o.lng)
    };
  }

  // ---------- 1. well-known places, on the device ----------
  function fromLandmarks(q, limit) {
    const nq = norm(q);
    if (nq.length < 1) return [];
    const scored = [];
    C.LANDMARKS.forEach((l) => {
      const nn = norm(l.name);
      let score = -1;
      if (nn === nq) score = 100;
      else if (nn.startsWith(nq)) score = 80;
      else if (nn.split(" ").some((w) => w.startsWith(nq))) score = 60;
      else if (nq.length >= 3 && nn.includes(nq)) score = 40;
      if (score >= 0) scored.push({ l, score: score + (l.major ? 5 : 0) });
    });
    scored.sort((a, b) => b.score - a.score);
    return scored.slice(0, limit).map(({ l }) =>
      makePlace({ name: l.name, sub: "Area in Bengaluru", kind: "Area", lat: l.lat, lng: l.lng, source: "local" })
    );
  }

  // ---------- 2. Photon ----------
  function humanKind(key, value) {
    if (!value || value === "yes") return key ? key.replace(/_/g, " ") : "";
    const v = String(value).replace(/_/g, " ");
    return v.charAt(0).toUpperCase() + v.slice(1);
  }

  async function fromPhoton(q, signal) {
    const g = cfg();
    const b = g.bbox || [77.4, 12.8, 77.86, 13.22];
    const url =
      (g.photon || "https://photon.komoot.io/") +
      "api/?q=" + encodeURIComponent(q) +
      "&limit=" + (g.limit || 6) +
      "&lang=en" +
      "&lat=" + window.RIDA_CONFIG.center[0] + "&lon=" + window.RIDA_CONFIG.center[1] +
      "&bbox=" + b.join(",");
    const res = await fetch(url, { signal });
    if (!res.ok) throw new Error("Photon " + res.status);
    const data = await res.json();
    const out = [];
    (data.features || []).forEach((f) => {
      const p = f.properties || {};
      const c = f.geometry && f.geometry.coordinates;
      if (!c || !inBox(c[1], c[0])) return;
      if (p.countrycode && p.countrycode !== "IN") return;
      const street = p.street && p.housenumber ? p.housenumber + " " + p.street : p.street || "";
      const name = p.name || street;
      if (!name) return;
      const sub = [p.name && street && street !== p.name ? street : "", p.locality, p.district, p.city || p.county]
        .filter((x, i, a) => x && a.indexOf(x) === i && x !== name)
        .join(", ");
      out.push(makePlace({ name, sub, kind: humanKind(p.osm_key, p.osm_value), lat: c[1], lng: c[0], source: "photon" }));
    });
    return out;
  }

  // ---------- 3. Nominatim (on Enter) ----------
  async function fromNominatim(q, signal) {
    const g = cfg();
    const b = g.bbox || [77.4, 12.8, 77.86, 13.22];
    const url =
      (g.nominatim || "https://nominatim.openstreetmap.org/") +
      "search?format=jsonv2&addressdetails=1&limit=" + (g.limit || 6) +
      "&countrycodes=in&bounded=1&viewbox=" + [b[0], b[3], b[2], b[1]].join(",") +
      "&q=" + encodeURIComponent(q);
    const res = await fetch(url, { signal, headers: { Accept: "application/json" } });
    if (!res.ok) throw new Error("Nominatim " + res.status);
    const rows = await res.json();
    const out = [];
    rows.forEach((r) => {
      const lat = Number(r.lat);
      const lng = Number(r.lon);
      if (!inBox(lat, lng)) return;
      const parts = String(r.display_name || "").split(",").map((s) => s.trim());
      const name = r.name || parts[0];
      const sub = parts.slice(1, 4).join(", ");
      out.push(makePlace({ name, sub, kind: humanKind(r.category, r.type), lat, lng, source: "nominatim" }));
    });
    return out;
  }

  // ---------- name for a spot picked on the map ----------
  async function reverseLookup(lat, lng, signal) {
    const g = cfg();
    try {
      const res = await fetch((g.photon || "https://photon.komoot.io/") + "reverse?lat=" + lat + "&lon=" + lng + "&lang=en", { signal });
      if (res.ok) {
        const data = await res.json();
        const f = (data.features || [])[0];
        if (f) {
          const p = f.properties || {};
          const street = p.street && p.housenumber ? p.housenumber + " " + p.street : p.street || "";
          const area = p.locality || p.district || p.city || "";
          const name = p.name || street;
          if (name) return area && area !== name ? name + ", " + area : name;
          if (area) return "Near " + area;
        }
      }
    } catch (e) {
      if (e && e.name === "AbortError") throw e;
    }
    // Photon had nothing: fall back to the nearest well-known area, locally.
    return nearestArea(lat, lng);
  }

  function nearestArea(lat, lng) {
    let best = null;
    C.LANDMARKS.forEach((l) => {
      const d = metres({ lat, lng }, l);
      if (!best || d < best.d) best = { d, l };
    });
    return best && best.d < 3500 ? "Near " + best.l.name : null;
  }

  // ---------- the call the search boxes make ----------
  // Returns { places, offline }. offline is true when the network lookup
  // failed and only the on-device list answered.
  async function suggest(q, signal) {
    const g = cfg();
    const text = String(q || "").trim();
    if (text.length < (g.minChars || 2)) return { places: [], offline: false };
    const local = fromLandmarks(text, 3);
    let remote = [];
    let offline = false;
    try {
      remote = await fromPhoton(text, signal);
    } catch (e) {
      if (e && e.name === "AbortError") throw e;
      offline = true;
    }
    // Drop network results that are the same place as a local one.
    const merged = local.slice();
    remote.forEach((r) => {
      const dupe = merged.some((m) => norm(m.name) === norm(r.name) && metres(m, r) < 1500);
      if (!dupe) merged.push(r);
    });
    return { places: merged.slice(0, (g.limit || 6) + 2), offline };
  }

  // Pressing Enter with nothing highlighted: ask Nominatim once.
  async function lookup(q, signal) {
    const text = String(q || "").trim();
    if (!text) return { places: [], offline: false };
    const first = await suggest(text, signal);
    if (first.places.length) return first;
    try {
      return { places: await fromNominatim(text, signal), offline: false };
    } catch (e) {
      if (e && e.name === "AbortError") throw e;
      return { places: [], offline: true };
    }
  }

  // ---------- recent places (kept on this device only) ----------
  function recents() {
    try {
      const v = JSON.parse(localStorage.getItem(RECENT_KEY) || "[]");
      return Array.isArray(v) ? v.filter((p) => p && isFinite(p.lat) && isFinite(p.lng) && p.name).slice(0, RECENT_MAX) : [];
    } catch (e) {
      return [];
    }
  }
  function remember(place) {
    if (!place || !place.name) return;
    try {
      const keep = recents().filter((p) => !(norm(p.name) === norm(place.name) && metres(p, place) < 300));
      keep.unshift({ name: place.name, sub: place.sub || "", kind: place.kind || "", lat: place.lat, lng: place.lng, source: "recent" });
      localStorage.setItem(RECENT_KEY, JSON.stringify(keep.slice(0, RECENT_MAX)));
    } catch (e) {
      /* storage can be off in private browsing */
    }
  }
  function recentPlaces() {
    return recents().map((p) => makePlace(p));
  }

  window.RidaGeocode = { suggest, lookup, reverse: reverseLookup, nearestArea, recentPlaces, remember, inCity, inBox, norm };
})();
