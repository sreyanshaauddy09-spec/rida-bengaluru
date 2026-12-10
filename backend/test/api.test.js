/*
 * End-to-end check of the API. Starts the real server on a free port, and a
 * fake Photon/Nominatim, so it needs no internet.   Run: npm test
 */
const test = require("node:test");
const assert = require("node:assert");
const http = require("http");
const { createApp } = require("../src/app");

function listen(handler) {
  return new Promise((resolve) => {
    const s = http.createServer(handler);
    s.listen(0, "127.0.0.1", () => resolve(s));
  });
}

let base, server, upstream, ctx;
const DEV = "testdevice123";

async function call(method, path, body, headers) {
  const r = await fetch(base + "/api/v1" + path, {
    method,
    headers: Object.assign({ "Content-Type": "application/json", "X-Device-Id": DEV }, headers || {}),
    body: body ? JSON.stringify(body) : undefined
  });
  const text = await r.text();
  let json = null;
  try {
    json = JSON.parse(text);
  } catch (e) {}
  return { status: r.status, json };
}

test.before(async () => {
  upstream = await listen((req, res) => {
    const u = new URL(req.url, "http://x");
    res.setHeader("Content-Type", "application/json");
    if (u.pathname === "/photon/api/") {
      if (u.searchParams.get("q") === "slowplace") return setTimeout(() => res.end("{}"), 6000);
      return res.end(JSON.stringify({ features: [{ geometry: { coordinates: [77.6, 12.93] }, properties: { name: "Fake Cafe " + u.searchParams.get("q"), street: "1st Main", suburb: "HSR", city: "Bengaluru", osm_id: 1, osm_type: "N", osm_value: "cafe" } }] }));
    }
    if (u.pathname === "/nominatim/search") return res.end("[]");
    if (u.pathname === "/photon/reverse") return res.end(JSON.stringify({ features: [{ properties: { name: "Fake Road", suburb: "Jayanagar", city: "Bengaluru" } }] }));
    if (u.pathname === "/nominatim/reverse") return setTimeout(() => res.end("{}"), 100);
    res.statusCode = 404;
    res.end("{}");
  });
  const up = "http://127.0.0.1:" + upstream.address().port;
  ctx = createApp({ dataFile: "", photonUrl: up + "/photon/", nominatimUrl: up + "/nominatim/", upstreamTimeoutMs: 1500, rateLimitPerMin: 10000 });
  server = await listen(ctx.app);
  base = "http://127.0.0.1:" + server.address().port;
});

test.after(() => {
  server.close();
  upstream.close();
});

test("health and bootstrap", async () => {
  const h = await call("GET", "/health");
  assert.equal(h.status, 200);
  assert.equal(h.json.ok, true);
  const b = await call("GET", "/bootstrap");
  assert.deepEqual(b.json.shifts, ["night", "morning", "afternoon", "evening"]);
});

test("risk grid is small and well formed", async () => {
  const r = await call("GET", "/risk?shift=evening");
  assert.equal(r.status, 200);
  assert.ok(r.json.cells.length > 1000);
  assert.equal(r.json.cells[0].length, 6);
  assert.ok(r.json.thresholds.high > 0);
  assert.ok(JSON.stringify(r.json).length < 400000);
});

test("report validation and caps", async () => {
  const ok = { kind: "harassment", lat: 12.9716, lng: 77.5946, ts: Date.now() - 60000, reporterRole: "woman", mo: "lone-walker" };
  const bad1 = await call("POST", "/reports", Object.assign({}, ok, { kind: "murder" }));
  assert.equal(bad1.status, 400);
  const bad2 = await call("POST", "/reports", Object.assign({}, ok, { lat: 28.6, lng: 77.2 }));
  assert.equal(bad2.status, 400);
  const man = await call("POST", "/reports", Object.assign({}, ok, { reporterRole: "man" }));
  assert.equal(man.status, 400, "a man cannot file a harassment report");
  const noDev = await call("POST", "/reports", ok, { "X-Device-Id": "x" });
  assert.equal(noDev.status, 400);
  for (let i = 0; i < 7; i++) {
    const r = await call("POST", "/reports", ok);
    assert.equal(r.status, 201, "report " + (i + 1));
    assert.ok(r.json.report.id.startsWith(DEV));
  }
  const capped = await call("POST", "/reports", ok);
  assert.equal(capped.status, 429);
  assert.equal(capped.json.code, "cap");
  assert.ok(capped.json.nextAt > Date.now());
  const caps = await call("GET", "/caps");
  assert.equal(caps.json.woman.left, 0);
  assert.equal(caps.json.man.left, 5);
  const other = await call("POST", "/reports", ok, { "X-Device-Id": "someoneelse99" });
  assert.equal(other.status, 201, "caps are per device");
});

test("reports change the map and the sync version", async () => {
  const v1 = (await call("GET", "/health")).json.version;
  const s = await call("GET", "/sync?v=" + v1);
  assert.equal(s.json.unchanged, true);
  const s0 = await call("GET", "/sync?v=0");
  assert.ok(s0.json.reports.length >= 8);
  ctx.risk.cache.clear();
  const r = await call("GET", "/risk?shift=evening");
  assert.ok(r.json.incidents.some((x) => x.source === "app"), "recent app reports appear in the slim model");
  assert.ok(r.json.records.length >= 1, "corroborated reports are listed for the Mine tab");
});

test("police test records", async () => {
  const rec = { source: "fir", kind: "snatching", lat: 12.98, lng: 77.6, ts: Date.now() - 3600000, station: "Test PS", firNo: "1/2026" };
  const a = await call("POST", "/test-records", { records: [rec, rec] });
  assert.equal(a.status, 201);
  assert.equal(a.json.records.length, 2);
  const bad = await call("POST", "/test-records", { records: [Object.assign({}, rec, { kind: "nonsense" })] });
  assert.equal(bad.status, 400);
  const del = await call("DELETE", "/test-records/" + a.json.records[0].id);
  assert.equal(del.json.removed, 1);
  const list = await call("GET", "/test-records");
  assert.equal(list.json.records.length, 1);
  const inc = await call("GET", "/incidents?days=30");
  assert.ok(inc.json.incidents.length > 500);
});

test("sos and trips", async () => {
  const s = await call("POST", "/sos", { lat: 12.97, lng: 77.59, tripId: "abc123", who: "Test" });
  assert.equal(s.status, 201);
  assert.equal(s.json.sos.status, "active");
  const p = await call("PATCH", "/sos/" + s.json.sos.id, { lat: 12.971, lng: 77.591 });
  assert.equal(p.json.sos.lat, 12.971);
  const res = await call("PATCH", "/sos/" + s.json.sos.id, { status: "resolved" });
  assert.equal(res.json.sos.status, "resolved");
  const t = await call("PUT", "/trips/abc123", { who: "Asha", status: "live", pos: [12.97, 77.59], route: [[12.97, 77.59], [12.98, 77.6]], label: "Home" });
  assert.equal(t.status, 200);
  await call("PUT", "/trips/abc123", { status: "sos", pos: [12.972, 77.592] });
  const g = await call("GET", "/trips/abc123");
  assert.equal(g.json.trip.status, "sos");
  assert.equal(g.json.trip.who, "Asha", "an update keeps earlier fields");
  assert.equal((await call("GET", "/trips/nope1234")).status, 404);
});

test("place search: instant local, online merged, slow upstream does not hang", async () => {
  const t0 = Date.now();
  const a = await call("GET", "/places/search?q=majestic");
  assert.equal(a.json.results[0].name, "Majestic");
  assert.ok(a.json.results.some((x) => x.source === "photon"), "online result is merged in");
  const loc = await call("GET", "/places/search?q=majestic&local=1");
  assert.ok(loc.json.results.every((x) => x.source === "local"));
  const t1 = Date.now();
  const slow = await call("GET", "/places/search?q=slowplace");
  assert.ok(Date.now() - t1 < 2500, "gave up on the slow service after its time limit");
  assert.ok(Array.isArray(slow.json.results));
  assert.ok(Date.now() - t0 < 6000);
});

test("reverse lookup falls back to the other service or the built-in list", async () => {
  const a = await call("GET", "/places/reverse?lat=12.93&lng=77.58");
  assert.equal(a.json.place.name, "Fake Road");
  ctx.places.cfg.photonUrl = "http://127.0.0.1:1/";
  ctx.places.cfg.nominatimUrl = "http://127.0.0.1:1/";
  const b = await call("GET", "/places/reverse?lat=12.9763&lng=77.5713");
  assert.ok(/Near /.test(b.json.place.name) || b.json.place.name.length > 0);
  assert.equal((await call("GET", "/places/reverse")).status, 400);
});
