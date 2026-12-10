/*
 * Rida front end: settings.
 *
 * BACKEND (optional)
 * Leave apiUrl empty and the app runs entirely in this browser as a demo
 * (data is kept in localStorage). Put the address of the Rida backend here,
 * for example "https://rida-api.onrender.com", and reports, SOS alerts and
 * share links are kept on the server and shared between phones. You can also
 * try a server without editing this file by adding ?api=https://... to the
 * page address (use ?api=off to go back to the demo).
 */
window.RIDA_CONFIG = {
  apiUrl: "",

  // Map background. Needs internet.
  // "osm":  OpenStreetMap's street map (detailed, with street names and
  //         landmarks, zooms to street level). No sign-up. Fine for a
  //         prototype; a launch needs a paid tile provider (MapTiler, Stadia,
  //         Mapbox, Ola Maps) because OSM's tile servers are for light use.
  // "esri": Esri's clean gray map, easier to read with the risk colours.
  // Users can switch between the two with the layers button on the map.
  // "carto": needs a free key (https://carto.com/basemaps/apikey).
  tiles: {
    provider: "osm",
    cartoKey: ""
  },

  // Place search (the start and destination boxes), restricted to Bengaluru.
  // With a backend connected, search goes through it. Without one, the app
  // asks Photon (photon.komoot.io, free OpenStreetMap search) directly and
  // falls back to Nominatim. A built-in list of Bengaluru areas and landmarks
  // answers instantly in both cases. For a launch, swap in a paid geocoder
  // (Google Places, Ola Maps, MapmyIndia, Mapbox): only js/geocode.js (and
  // backend/src/places.js) need to change.
  geocoder: {
    photon: "https://photon.komoot.io/",
    nominatim: "https://nominatim.openstreetmap.org/",
    // west, south, east, north: Greater Bengaluru with a small margin.
    bbox: [77.40, 12.80, 77.86, 13.22],
    minChars: 2,
    debounceMs: 280,
    limit: 6
  },

  // Street data for safe routing (OpenStreetMap through the Overpass API).
  // The first server is tried first; if it is busy, it is asked again while
  // the others race it. Downloads are kept in this browser for 7 days.
  streets: {
    endpoints: [
      "https://overpass-api.de/api/interpreter",
      "https://overpass.private.coffee/api/interpreter",
      "https://overpass.kumi.systems/api/interpreter"
    ],
    timeoutMs: 25000,
    backupTimeoutMs: 20000,
    totalTimeoutMs: 45000
  },

  // Report caps: the most reports one person can send in any window of
  // this many hours. The window slides, so quiet hours never build up extra
  // allowance. SOS and calls to 112 are never limited.
  // If you change these, change the same numbers in backend/src/config.js.
  reportCaps: {
    woman: { max: 7, hours: 2 },
    man: { max: 5, hours: 4 }
  },

  // Public demo routing servers (FOSSGIS, used by openstreetmap.org). Used
  // only when street data can't be loaded. If they can't be reached either,
  // Rida draws approximate routes so the demo still works.
  routing: {
    foot: "https://routing.openstreetmap.de/routed-foot/route/v1/driving/",
    bike: "https://routing.openstreetmap.de/routed-bike/route/v1/driving/",
    car: "https://routing.openstreetmap.de/routed-car/route/v1/driving/",
    timeoutMs: 9000
  },

  // Ride-check demo: seconds the rider has to answer "Are you OK?".
  // A real trip would use about 60 seconds; the demo uses 12 to keep it short.
  rideCheckSeconds: 12,

  // Map starts over central Bengaluru.
  center: [12.9716, 77.5946],
  // The map can't be dragged outside this box (south-west, north-east).
  maxBounds: [[12.55, 77.2], [13.45, 78.05]],
  minZoom: 10,
  zoom: 12
};
