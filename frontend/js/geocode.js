/*
 * Rida: place search for the start and destination boxes.
 *
 * Works like the search in a maps app: type a few letters and get places in
 * Bengaluru, pick one, and it becomes the start or the destination.
 *
 * Where the answers come from:
 *   1. A built-in list of Bengaluru wards and landmarks (gazetteer.js),
 *      matched on the device. These answer instantly, even offline.
 *   2. Online search: through the Rida server when connected, else Photon
 *      (photon.komoot.io, OpenStreetMap data made for type-ahead), with
 *      Nominatim as the second try. These fill in streets, shops, stations,
 *      colleges and hospitals a second or two later.
 *
 * Every result is limited to a box around Bengaluru. Results that fall
 * outside the city limits the risk model covers are marked, because there is
 * no risk data there.
 *
 * To change provider (Google Places, Ola Maps, Mapbox, MapmyIndia), replace
 * fromPhoton, fromNominatim and reverseLookup. Everything else stays as it is.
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
    const words = nq.split(" ");
    const scored = [];
    (window.RidaGazetteer || []).forEach((g) => {
      const nn = g.k || (g.k = norm(g.n));
      let score = 0;
      if (nn === nq) score = 100;
      else if (nn.startsWith(nq)) score = 80;
      else if (nn.split(" ").some((w) => w.startsWith(nq))) score = 60;
      else if (words.length > 1 && words.every((w) => nn.includes(w))) score = 50;
      else if (nq.length >= 3 && nn.includes(nq)) score = 35;
      if (!score) return;
      scored.push({ g, score: score + (g.m ? 6 : 0) + (g.t === "l" ? 3 : 0) });
    });
    scored.sort((a, b) => b.score - a.score || a.g.n.length - b.g.n.length);
    return scored.slice(0, limit).map(({ g }) =>
      makePlace({ name: g.n, sub: g.t === "l" ? "Bengaluru landmark" : "Area in Bengaluru", kind: g.t === "l" ? "Landmark" : "Area", lat: g.lat, lng: g.lng, source: "local" })
    );
  }

  // ---------- 2. online search ----------
  function humanKind(key, value) {
    if (!value || value === "yes") return key ? key.replace(/_/g, " ") : "";
    const v = String(value).replace(/_/g, " ");
    return v.charAt(0).toUpperCase() + v.slice(1);
  }

  // A fetch with its own time limit that also stops when the caller does.
  async function getJSON(url, signal, ms) {
    const ctl = new AbortController();
    const t = setTimeout(() => ctl.abort(), ms || 5000);
    if (signal) signal.addEventListener("abort", () => ctl.abort(), { once: true });
    try {
      const res = await fetch(url, { signal: ctl.signal, headers: { Accept: "application/json" } });
      if (!res.ok) throw new Error("HTTP " + res.status);
      return await res.json();
    } finally {
      clearTimeout(t);
    }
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
    const data = await getJSON(url, signal, 5000);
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

  async function fromNominatim(q, signal) {
    const g = cfg();
    const b = g.bbox || [77.4, 12.8, 77.86, 13.22];
    const url =
      (g.nominatim || "https://nominatim.openstreetmap.org/") +
      "search?format=jsonv2&addressdetails=1&limit=" + (g.limit || 6) +
      "&countrycodes=in&bounded=1&viewbox=" + [b[0], b[3], b[2], b[1]].join(",") +
      "&q=" + encodeURIComponent(q);
    const rows = await getJSON(url, signal, 5000);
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

  // Through the Rida server when it is connected (it keeps answers for a few
  // minutes and gives up on a slow service for you), else straight to
  // Photon, with Nominatim as the second try.
  async function fromOnline(q, signal) {
    const Api = window.RidaApi;
    if (Api && Api.online) {
      try {
        const j = await Api.places.search(q, window.RIDA_CONFIG.center, signal);
        return (j.results || [])
          .filter((r) => r.source !== "local")
          .map((r) => makePlace({ name: r.name, sub: r.sub, kind: humanKind("", r.kind), lat: r.lat, lng: r.lng, source: r.source }));
      } catch (e) {
        if (signal && signal.aborted) throw e;
        /* the server had a problem: ask the services directly */
      }
    }
    const photon = fromPhoton(q, signal).catch((e) => {
      if (signal && signal.aborted) throw e;
      return null; // null means "couldn't be reached"
    });
    // Nominatim's rules allow about one request a second, so it is only
    // asked if Photon is slow, finds nothing, or fails.
    let timer;
    const nominatim = new Promise((resolve) => {
      const ask = () => resolve(fromNominatim(q, signal).catch(() => null));
      timer = setTimeout(ask, 1800);
      photon.then((r) => {
        clearTimeout(timer);
        if (r && r.length) resolve([]);
        else ask();
      }, () => clearTimeout(timer));
    });
    return new Promise((resolve, reject) => {
      let p, n;
      const check = () => {
        if (p && p.length) return resolve(p);
        if (n && n.length) return resolve(n);
        if (p !== undefined && n !== undefined) return p === null && n === null ? reject(new Error("offline")) : resolve([]);
      };
      photon.then((r) => ((p = r), check()), reject);
      nominatim.then((r) => ((n = r), check()), reject);
    });
  }

  // ---------- the search the screens use ----------
  // Calls cb({places, loading, offline}) at once with the on-device matches,
  // then again when the online answer arrives. Returns { cancel }.
  function search(q, cb) {
    const g = cfg();
    const text = String(q || "").trim();
    const limit = (g.limit || 6) + 2;
    if (text.length < 1) {
      cb({ places: [], loading: false, offline: false });
      return { cancel() {} };
    }
    const local = fromLandmarks(text, 4);
    const online = text.length >= (g.minChars || 2);
    cb({ places: local, loading: online, offline: false });
    if (!online) return { cancel() {} };
    const ctl = new AbortController();
    let dead = false;
    fromOnline(text, ctl.signal).then(
      (remote) => {
        if (dead) return;
        const merged = local.slice();
        remote.forEach((r) => {
          const dupe = merged.some((m) => norm(m.name) === norm(r.name) && metres(m, r) < 1500);
          if (!dupe) merged.push(r);
        });
        cb({ places: merged.slice(0, limit), loading: false, offline: false });
      },
      (e) => {
        if (dead || (e && e.name === "AbortError" && !ctl.signal.aborted)) return;
        if (dead) return;
        cb({ places: local, loading: false, offline: true });
      }
    );
    return {
      cancel() {
        dead = true;
        ctl.abort();
      }
    };
  }

  // ---------- name for a spot picked on the map ----------
  async function reverseLookup(lat, lng, signal) {
    const Api = window.RidaApi;
    try {
      if (Api && Api.online) {
        const j = await Api.places.reverse(lat, lng, signal);
        if (j && j.place && j.place.name && j.place.source !== "none") return j.place.sub ? j.place.name + ", " + j.place.sub.split(",").pop().trim() : j.place.name;
      } else {
        const g = cfg();
        const data = await getJSON((g.photon || "https://photon.komoot.io/") + "reverse?lat=" + lat + "&lon=" + lng + "&lang=en", signal, 3500);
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
      if (e && e.name === "AbortError" && signal && signal.aborted) throw e;
    }
    return nearestArea(lat, lng);
  }

  function nearestArea(lat, lng) {
    let best = null;
    (window.RidaGazetteer || []).forEach((l) => {
      const d = metres({ lat, lng }, l);
      if (!best || d < best.d) best = { d, l };
    });
    return best && best.d < 3500 ? "Near " + best.l.n : null;
  }

  // ---------- where the phone is ----------
  // Fast and forgiving. Asks for a quick rough fix first (a network or
  // last-known position answers in a second or two), and keeps listening for a
  // sharper GPS fix for a few seconds. Resolves with the best fix so far as
  // soon as the first one lands; onBetter(fix) is called if a clearly better
  // one arrives later.
  //   resolves { lat, lng, accuracy, inBox, inCity }
  //   rejects  Error with .code: "unsupported" | "denied" | "unavailable" | "timeout"
  function locate(onBetter) {
    return new Promise((resolve, reject) => {
      if (!navigator.geolocation) return reject(Object.assign(new Error("This browser can't share your location."), { code: "unsupported" }));
      let settled = false;
      let best = null;
      let watchId = null;
      let lastErr = null;
      const finish = () => {
        if (watchId != null) navigator.geolocation.clearWatch(watchId);
        watchId = null;
      };
      const fixOf = (pos) => ({
        lat: pos.coords.latitude,
        lng: pos.coords.longitude,
        accuracy: pos.coords.accuracy || 9999,
        inBox: inBox(pos.coords.latitude, pos.coords.longitude),
        inCity: inCity(pos.coords.latitude, pos.coords.longitude)
      });
      const take = (pos) => {
        const f = fixOf(pos);
        if (!best || f.accuracy < best.accuracy * 0.7) {
          const first = !best;
          best = f;
          if (!settled) {
            settled = true;
            resolve(f);
          } else if (!first && onBetter) onBetter(f);
        }
      };
      const fail = (err) => {
        lastErr = err;
        if (err && err.code === 1) {
          finish();
          if (!settled) {
            settled = true;
            reject(Object.assign(new Error("Location is off for this site."), { code: "denied" }));
          }
        }
      };
      navigator.geolocation.getCurrentPosition(take, fail, { enableHighAccuracy: false, timeout: 7000, maximumAge: 300000 });
      try {
        watchId = navigator.geolocation.watchPosition(take, fail, { enableHighAccuracy: true, timeout: 20000, maximumAge: 0 });
      } catch (e) {
        /* the single request above still works */
      }
      setTimeout(finish, 20000);
      setTimeout(() => {
        if (!settled) {
          settled = true;
          reject(Object.assign(new Error("Couldn't get a location fix."), { code: lastErr && lastErr.code === 2 ? "unavailable" : "timeout" }));
        }
      }, 12000);
    });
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

  window.RidaGeocode = { search, locate, reverse: reverseLookup, nearestArea, recentPlaces, remember, inCity, inBox, norm, metres, makePlace };
})();
