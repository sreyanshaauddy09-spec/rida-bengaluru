/*
 * Runs the risk model on the server and shrinks the result so a phone can
 * download it quickly. The full model output is about 10 MB; what a
 * citizen's phone needs (risk level, harm score and chance per crime group
 * for each cell, plus recent nearby reports) is a small fraction of that.
 * The police console needs the full detail, so it runs the same engine in
 * the browser on the incident list from /incidents.
 */
const DAY = 86400000;

function round(x, sig) {
  return x === 0 || !isFinite(x) ? 0 : Number(x.toPrecision(sig));
}

class Risk {
  constructor(engine, db, opts = {}) {
    this.e = engine;
    this.db = db;
    this.minGapMs = opts.minGapMs == null ? 8000 : opts.minGapMs;
    this.cache = new Map(); // shiftId -> { v, at, day, body }
    this.syn = null;
    this.synDay = null;
    this.params = engine.M.mergeParams ? engine.M.mergeParams({}) : undefined;
  }

  synthetic(now) {
    const day = new Date(now).toDateString();
    if (!this.syn || this.synDay !== day) {
      this.syn = this.e.Seed.generate(now);
      this.synDay = day;
    }
    return this.e.Seed.visible(this.syn, now);
  }

  // Same mix the web app builds in its own store: synthetic records, app
  // reports and test records from the FIR desk.
  incidents(now = Date.now(), opts = {}) {
    const syn = this.synthetic(now);
    const reports = this.db.list("reports").map((r) => Object.assign({ source: "app", synthetic: false, arrest: false }, r));
    const tests = opts.includeTests === false ? [] : this.db.list("tests").map((t) => Object.assign({ synthetic: false, arrest: false, mo: null }, t, { test: true }));
    return syn.concat(reports, tests);
  }

  shiftNow(now) {
    const h = new Date(now).getHours();
    const s = this.e.C.SHIFTS.find((x) => x.hours.includes(h));
    return s ? s.id : this.e.C.SHIFTS[0].id;
  }

  shiftIds() {
    return this.e.C.SHIFTS.map((s) => s.id);
  }

  slim(shiftId, now = Date.now()) {
    const full = this.e.M.compute(this.incidents(now), { shiftId, params: this.params, now });
    const cells = [];
    full.cells.forEach((c) => {
      // Cells at the background level are left out: the phone treats a
      // missing cell as "Low" using floorHarm.
      if (c.level < 1 && c.harm <= full.floorHarm * 1.0001) return;
      cells.push([c.cell, c.level, round(c.harm, 4), round((c.P && c.P.harassment) || 0, 3), round((c.P && c.P.street) || 0, 3), round((c.P && c.P.violent) || 0, 3)]);
    });
    const from = now - 14 * DAY;
    const events = full.incidents
      .filter((r) => r.ts >= from && r.q >= 0.5)
      .map((r) => ({ id: r.id, kind: r.kind, group: r.group, lat: round(r.lat, 7), lng: round(r.lng, 7), ts: Math.round(r.ts), q: round(r.q, 3), source: r.source, mo: r.mo || null, corroborations: r.corroborations || 0 }));
    // How many people reported each app report's event, for "Mine" status.
    const records = [];
    full.incidents.forEach((ev) => {
      if (!ev.members || ev.members.length < 2) return;
      const apps = ev.members.filter((m) => m.source === "app" && !m.synthetic);
      if (!apps.length) return;
      const members = ev.members.map((m) => ({ source: m.source, id: m.id, uid: m.uid || null }));
      apps.forEach((m) => records.push({ id: m.id, corroborations: m.corroborations || 0, event: { members } }));
    });
    return {
      v: this.db.version,
      shift: shiftId,
      now,
      floorHarm: full.floorHarm,
      thresholds: full.thresholds,
      cellCount: cells.length,
      cells,
      incidents: events,
      records
    };
  }

  // Cached by data version. A burst of new reports recomputes at most once
  // every minGapMs; callers in between get the previous answer.
  get(shiftId, now = Date.now()) {
    const id = this.e.C.SHIFTS.some((s) => s.id === shiftId) ? shiftId : this.shiftNow(now);
    const hit = this.cache.get(id);
    const day = new Date(now).toDateString();
    const stale = !hit || hit.day !== day || (hit.v !== this.db.version && now - hit.at >= this.minGapMs);
    if (stale) {
      const body = this.slim(id, now);
      const entry = { v: body.v, at: now, day, body, json: null };
      this.cache.set(id, entry);
      return entry;
    }
    return hit;
  }

  json(shiftId, now) {
    const e = this.get(shiftId, now);
    if (!e.json) e.json = JSON.stringify(e.body);
    return e.json;
  }
}

module.exports = { Risk };
