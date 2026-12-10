/*
 * Tiny storage layer. Everything is held in memory and written to one JSON
 * file (debounced), so a restart on the same disk keeps the data. On hosts
 * with a throw-away disk (Render's free plan, for example) the data resets on
 * each deploy, which is fine for testing. For the pilot, replace this file
 * with a real database; the rest of the server only calls the methods below.
 */
const fs = require("fs");
const path = require("path");

const LIMITS = { reports: 5000, tests: 3000, alerts: 500, sos: 500, trips: 500 };

class DB {
  constructor(file) {
    this.file = file || "";
    this.data = { reports: [], tests: [], alerts: [], sos: [], trips: {}, version: 1 };
    this.timer = null;
    this.listeners = new Set();
    if (this.file) this.load();
  }

  load() {
    try {
      const raw = JSON.parse(fs.readFileSync(this.file, "utf8"));
      Object.keys(this.data).forEach((k) => {
        if (raw[k] !== undefined) this.data[k] = raw[k];
      });
      this.data.version = Math.max(1, Number(raw.version) || 1);
    } catch (e) {
      /* first run or unreadable file: start empty */
    }
  }

  save() {
    if (!this.file) return;
    clearTimeout(this.timer);
    this.timer = setTimeout(() => this.flush(), 800);
    if (this.timer.unref) this.timer.unref();
  }

  flush() {
    if (!this.file) return;
    try {
      fs.mkdirSync(path.dirname(this.file), { recursive: true });
      const tmp = this.file + ".tmp";
      fs.writeFileSync(tmp, JSON.stringify(this.data));
      fs.renameSync(tmp, this.file);
    } catch (e) {
      console.error("Could not save data file:", e.message);
    }
  }

  get version() {
    return this.data.version;
  }

  touch() {
    this.data.version++;
    this.save();
    this.listeners.forEach((fn) => fn(this.data.version));
  }

  onChange(fn) {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  // ----- lists (reports, tests, alerts, sos) -----
  list(name) {
    return this.data[name];
  }

  add(name, rec) {
    const arr = this.data[name];
    arr.unshift(rec);
    if (arr.length > LIMITS[name]) arr.length = LIMITS[name];
    this.touch();
    return rec;
  }

  addMany(name, recs) {
    const arr = this.data[name];
    this.data[name] = recs.concat(arr).slice(0, LIMITS[name]);
    this.touch();
    return recs;
  }

  find(name, id) {
    return this.data[name].find((r) => r.id === id) || null;
  }

  remove(name, pred) {
    const before = this.data[name].length;
    this.data[name] = this.data[name].filter((r) => !pred(r));
    const n = before - this.data[name].length;
    if (n) this.touch();
    return n;
  }

  update(name, id, patch) {
    const rec = this.find(name, id);
    if (!rec) return null;
    Object.assign(rec, patch);
    this.touch();
    return rec;
  }

  // ----- trips (share links) -----
  getTrip(id) {
    return this.data.trips[id] || null;
  }

  putTrip(id, patch) {
    const old = this.data.trips[id] || { id, createdAt: Date.now() };
    this.data.trips[id] = Object.assign(old, patch, { id, updatedAt: Date.now() });
    const ids = Object.keys(this.data.trips);
    if (ids.length > LIMITS.trips) {
      ids
        .sort((a, b) => (this.data.trips[a].updatedAt || 0) - (this.data.trips[b].updatedAt || 0))
        .slice(0, ids.length - LIMITS.trips)
        .forEach((k) => delete this.data.trips[k]);
    }
    this.touch();
    return this.data.trips[id];
  }

  stats() {
    const d = this.data;
    return { reports: d.reports.length, testRecords: d.tests.length, rideAlerts: d.alerts.length, sos: d.sos.length, trips: Object.keys(d.trips).length };
  }

  reset() {
    this.data = { reports: [], tests: [], alerts: [], sos: [], trips: {}, version: this.data.version + 1 };
    this.save();
  }
}

module.exports = { DB };
