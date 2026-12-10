/*
 * Rida backend settings. Everything comes from environment variables, so the
 * same code runs on a laptop, on Render, or anywhere else that runs Node.
 */
const path = require("path");

function list(v) {
  return String(v || "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
}

module.exports = function loadConfig(env = process.env) {
  return {
    port: Number(env.PORT) || 8080,
    // Websites allowed to call this API from a browser. "*" allows any (fine
    // for testing, not for a real launch). Example:
    //   CORS_ORIGINS=https://yourname.github.io
    corsOrigins: list(env.CORS_ORIGINS || "*"),
    // Where reports are kept between restarts. Leave empty to keep them in
    // memory only (they vanish when the server restarts).
    dataFile: env.DATA_FILE === undefined ? path.join(__dirname, "..", "data", "store.json") : env.DATA_FILE,
    // Place search. Photon is tried first, Nominatim second.
    photonUrl: env.PHOTON_URL || "https://photon.komoot.io/",
    nominatimUrl: env.NOMINATIM_URL || "https://nominatim.openstreetmap.org/",
    // Nominatim's rules ask every app to identify itself.
    contactEmail: env.CONTACT_EMAIL || "",
    upstreamTimeoutMs: Number(env.UPSTREAM_TIMEOUT_MS) || 3500,
    // Report caps per device (same defaults as the front end).
    caps: { woman: { max: 7, hours: 2 }, man: { max: 5, hours: 4 } },
    // The test build only covers Bengaluru.
    bbox: [77.4, 12.8, 77.86, 13.22],
    rateLimitPerMin: Number(env.RATE_LIMIT_PER_MIN) || 240
  };
};
