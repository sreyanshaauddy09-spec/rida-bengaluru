/*
 * The Rida API, mounted at /api/v1.
 *
 * This is a test build: there are no accounts. Phones identify themselves with
 * a random device id they make for themselves, which is only used to count
 * report caps. Do not expose real personal data through this server.
 */
const express = require("express");
const { inBox } = require("./places");

const DAY = 86400000;

function bad(res, code, message, extra) {
  return res.status(code).json(Object.assign({ error: message }, extra || {}));
}

function str(v, max) {
  return typeof v === "string" ? v.slice(0, max) : null;
}

function num(v) {
  const n = Number(v);
  return isFinite(n) ? n : null;
}

function deviceIdOf(req) {
  const id = req.get("x-device-id") || (req.body && req.body.deviceId) || req.query.device || "";
  return /^[A-Za-z0-9_\-]{6,80}$/.test(id) ? id : null;
}

module.exports = function buildApi({ db, risk, places, engine, config }) {
  const r = express.Router();
  const { C } = engine;
  const startedAt = Date.now();

  // ----- cap check, same rule as the web app -----
  function capStatus(uid, role, now) {
    const c = config.caps[role] || { max: 5, hours: 4 };
    const W = c.hours * 3600000;
    const times = db
      .list("reports")
      .filter((x) => x.uid === uid && x.reporterRole === role && (x.createdAt || 0) > now - W)
      .map((x) => x.createdAt)
      .sort((a, b) => a - b);
    const used = times.length;
    return { max: c.max, hours: c.hours, used, left: Math.max(0, c.max - used), nextAt: used >= c.max ? times[used - c.max] + W : null };
  }

  r.get("/health", (req, res) => {
    res.json({ ok: true, service: "rida-backend", version: db.version, uptimeSec: Math.round((Date.now() - startedAt) / 1000), time: Date.now(), counts: db.stats() });
  });

  r.get("/bootstrap", (req, res) => {
    res.json({ time: Date.now(), version: db.version, caps: config.caps, shiftNow: risk.shiftNow(Date.now()), shifts: risk.shiftIds() });
  });

  // ----- reports -----
  r.post("/reports", (req, res) => {
    const uid = deviceIdOf(req);
    if (!uid) return bad(res, 400, "A device id is required.");
    const b = (req.body && req.body.report) || req.body || {};
    const role = b.reporterRole === "man" ? "man" : b.reporterRole === "woman" ? "woman" : null;
    if (!role) return bad(res, 400, "reporterRole must be woman or man.");
    if (!C.REPORTABLE[role].includes(b.kind)) return bad(res, 400, "That type of report isn't available for this role.");
    const lat = num(b.lat);
    const lng = num(b.lng);
    if (lat == null || lng == null || !inBox(lat, lng)) return bad(res, 400, "The report must be inside Bengaluru.");
    const now = Date.now();
    let ts = num(b.ts);
    if (ts == null) ts = now;
    if (ts > now + 5 * 60000 || ts < now - 3 * DAY) return bad(res, 400, "The report time is out of range.");
    const cap = capStatus(uid, role, now);
    if (cap.left <= 0) return bad(res, 429, "Report limit reached", { code: "cap", nextAt: cap.nextAt });
    let createdAt = now;
    const mine = db.list("reports").filter((x) => x.uid === uid);
    if (mine.length && createdAt <= mine[0].createdAt) createdAt = mine[0].createdAt + 1;
    const rec = {
      id: uid + "_" + createdAt,
      kind: b.kind,
      lat: +lat.toFixed(6),
      lng: +lng.toFixed(6),
      ts,
      reporterRole: role,
      mo: C.MO[b.mo] ? b.mo : null,
      vehicle: str(b.vehicle, 24),
      people: num(b.people) != null ? Math.max(1, Math.min(10, Math.round(num(b.people)))) : null,
      status: "pending",
      source: "app",
      uid,
      createdAt
    };
    db.add("reports", rec);
    res.status(201).json({ report: rec, cap: capStatus(uid, role, now) });
  });

  r.get("/reports", (req, res) => res.json({ reports: db.list("reports").slice(0, 1000), version: db.version }));

  r.get("/caps", (req, res) => {
    const uid = deviceIdOf(req);
    if (!uid) return bad(res, 400, "A device id is required.");
    const now = Date.now();
    res.json({ woman: capStatus(uid, "woman", now), man: capStatus(uid, "man", now) });
  });

  // ----- FIR desk test records -----
  function cleanTest(t, uid, now) {
    if (!t || !C.TYPES[t.kind]) return null;
    const lat = num(t.lat);
    const lng = num(t.lng);
    if (lat == null || lng == null || !inBox(lat, lng)) return null;
    const ts = num(t.ts);
    if (ts == null || ts > now + 60000) return null;
    return {
      id: str(t.id, 60) || "test_" + now.toString(36) + Math.random().toString(36).slice(2, 7),
      source: ["fir", "call112"].includes(t.source) ? t.source : "fir",
      kind: t.kind,
      lat: +lat.toFixed(6),
      lng: +lng.toFixed(6),
      ts,
      mo: C.MO[t.mo] ? t.mo : null,
      arrest: !!t.arrest,
      station: str(t.station, 80),
      firNo: str(t.firNo, 40),
      series: str(t.series, 60),
      createdAt: now,
      uid,
      test: true
    };
  }

  r.post("/test-records", (req, res) => {
    const uid = deviceIdOf(req) || "police";
    const raw = Array.isArray(req.body && req.body.records) ? req.body.records : req.body && req.body.record ? [req.body.record] : [];
    if (!raw.length || raw.length > 200) return bad(res, 400, "Send between 1 and 200 records.");
    const now = Date.now();
    const recs = raw.map((t) => cleanTest(t, uid, now));
    if (recs.some((x) => !x)) return bad(res, 400, "One of the records is not valid (type, place inside Bengaluru, and time are needed).");
    db.addMany("tests", recs);
    res.status(201).json({ records: recs });
  });

  r.get("/test-records", (req, res) => res.json({ records: db.list("tests").slice(0, 1000) }));

  r.delete("/test-records/:id", (req, res) => {
    const n = db.remove("tests", (x) => x.id === req.params.id);
    res.json({ removed: n });
  });

  r.delete("/test-records", (req, res) => {
    const n = db.remove("tests", () => true);
    res.json({ removed: n });
  });

  // ----- ride alerts -----
  r.post("/ride-alerts", (req, res) => {
    const b = req.body || {};
    const lat = num(b.lat);
    const lng = num(b.lng);
    if (lat == null || lng == null || !inBox(lat, lng)) return bad(res, 400, "The alert must be inside Bengaluru.");
    const rec = {
      id: "ride_" + Date.now().toString(36) + Math.random().toString(36).slice(2, 6),
      createdAt: Date.now(),
      lat,
      lng,
      ts: num(b.ts) || Date.now(),
      role: b.role === "man" ? "man" : "woman",
      outcome: str(b.outcome, 30),
      deviationM: num(b.deviationM),
      level: num(b.level),
      profile: str(b.profile, 30)
    };
    db.add("alerts", rec);
    res.status(201).json({ alert: rec });
  });

  r.get("/ride-alerts", (req, res) => res.json({ alerts: db.list("alerts").slice(0, 200) }));

  // ----- SOS (test mode: shared on a single tap) -----
  r.post("/sos", (req, res) => {
    const uid = deviceIdOf(req);
    if (!uid) return bad(res, 400, "A device id is required.");
    const b = req.body || {};
    const lat = num(b.lat);
    const lng = num(b.lng);
    const rec = {
      id: "sos_" + Date.now().toString(36) + Math.random().toString(36).slice(2, 6),
      uid,
      createdAt: Date.now(),
      status: "active",
      lat: lat != null && inBox(lat, lng || 0) ? lat : null,
      lng: lat != null && inBox(lat, lng || 0) ? lng : null,
      tripId: str(b.tripId, 40),
      who: str(b.who, 40),
      note: str(b.note, 200),
      test: true
    };
    db.add("sos", rec);
    res.status(201).json({ sos: rec });
  });

  r.patch("/sos/:id", (req, res) => {
    const b = req.body || {};
    const patch = {};
    const lat = num(b.lat);
    const lng = num(b.lng);
    if (lat != null && lng != null && inBox(lat, lng)) Object.assign(patch, { lat, lng });
    if (["active", "resolved", "cancelled"].includes(b.status)) patch.status = b.status;
    const rec = db.update("sos", req.params.id, Object.assign(patch, { updatedAt: Date.now() }));
    if (!rec) return bad(res, 404, "No such alert.");
    res.json({ sos: rec });
  });

  r.get("/sos", (req, res) => res.json({ sos: db.list("sos").slice(0, 100) }));

  // ----- trips (share links) -----
  r.put("/trips/:id", (req, res) => {
    const id = req.params.id;
    if (!/^[A-Za-z0-9_\-]{4,40}$/.test(id)) return bad(res, 400, "Bad trip id.");
    const b = req.body || {};
    const patch = {};
    if (str(b.who, 40) != null) patch.who = str(b.who, 40);
    if (["live", "safe", "sos", "arrived"].includes(b.status)) patch.status = b.status;
    if (Array.isArray(b.pos) && b.pos.length === 2 && num(b.pos[0]) != null && num(b.pos[1]) != null) patch.pos = [num(b.pos[0]), num(b.pos[1])];
    if (Array.isArray(b.trail)) patch.trail = b.trail.slice(-300).filter((p) => Array.isArray(p) && p.length === 2 && isFinite(p[0]) && isFinite(p[1]));
    if (Array.isArray(b.route)) patch.route = b.route.slice(0, 600).filter((p) => Array.isArray(p) && p.length === 2 && isFinite(p[0]) && isFinite(p[1]));
    if (num(b.progress) != null) patch.progress = Math.max(0, Math.min(1, num(b.progress)));
    if (str(b.label, 120) != null) patch.label = str(b.label, 120);
    if (num(b.startedAt) != null) patch.startedAt = num(b.startedAt);
    res.json({ trip: db.putTrip(id, patch) });
  });

  r.get("/trips/:id", (req, res) => {
    const t = db.getTrip(req.params.id);
    if (!t) return bad(res, 404, "This trip link is not active.");
    res.json({ trip: t });
  });

  // ----- everything the app shows that other people can change -----
  r.get("/sync", (req, res) => {
    const v = Number(req.query.v) || 0;
    if (v === db.version) return res.json({ version: db.version, unchanged: true });
    res.json({
      version: db.version,
      reports: db.list("reports").slice(0, 1000),
      tests: db.list("tests").slice(0, 300),
      alerts: db.list("alerts").slice(0, 200),
      sos: db.list("sos").slice(0, 50)
    });
  });

  // ----- risk -----
  r.get("/risk", (req, res) => {
    const shift = String(req.query.shift || "");
    const json = risk.json(shift, Date.now());
    res.set("Cache-Control", "public, max-age=20");
    res.type("application/json").send(json);
  });

  r.get("/incidents", (req, res) => {
    const days = Math.max(1, Math.min(365, Number(req.query.days) || 90));
    const from = Date.now() - days * DAY;
    const list = risk.incidents(Date.now(), { includeTests: req.query.tests !== "0" }).filter((x) => x.ts >= from);
    res.json({ version: db.version, incidents: list });
  });

  // ----- places -----
  r.get("/places/search", async (req, res) => {
    try {
      const out = await places.search(req.query.q, { lat: req.query.lat, lng: req.query.lng, localOnly: req.query.local === "1" });
      res.set("Cache-Control", "public, max-age=60");
      res.json(out);
    } catch (e) {
      console.error("places/search", e.message);
      res.json({ query: req.query.q, results: places.local(req.query.q, 6), source: "local", degraded: true });
    }
  });

  r.get("/places/reverse", async (req, res) => {
    const lat = num(req.query.lat);
    const lng = num(req.query.lng);
    if (lat == null || lng == null) return bad(res, 400, "lat and lng are required.");
    try {
      res.set("Cache-Control", "public, max-age=300");
      res.json({ place: await places.reverse(lat, lng) });
    } catch (e) {
      const n = places.nearest(lat, lng);
      res.json({ place: { name: n ? "Near " + n.g.n : "Dropped pin", sub: "", lat, lng, source: "local" }, degraded: true });
    }
  });

  // Test-only: wipe everything. Off unless ALLOW_RESET=1.
  r.post("/admin/reset", (req, res) => {
    if (process.env.ALLOW_RESET !== "1") return bad(res, 403, "Reset is switched off on this server.");
    db.reset();
    res.json({ ok: true });
  });

  r.use((req, res) => bad(res, 404, "No such API route."));
  return r;
};
