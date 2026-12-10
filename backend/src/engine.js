/*
 * Loads the Rida engine (the same files the web app uses) inside a private
 * sandbox, so the server can run the risk model without a browser.
 * The engine lives in backend/engine and is copied to the front end by
 * `npm run sync`.
 */
const vm = require("vm");
const fs = require("fs");
const path = require("path");
const h3 = require("h3-js");

const FILES = ["util.js", "catalog.js", "seed.js", "model.js"];

function loadEngine(dir = path.join(__dirname, "..", "engine")) {
  const sandbox = { console, performance: require("perf_hooks").performance, h3, Intl, setTimeout, clearTimeout };
  sandbox.window = sandbox;
  sandbox.globalThis = sandbox;
  vm.createContext(sandbox);
  FILES.forEach((f) => vm.runInContext(fs.readFileSync(path.join(dir, f), "utf8"), sandbox, { filename: f }));
  return {
    U: sandbox.RidaUtil,
    C: sandbox.RidaCatalog,
    Seed: sandbox.RidaSeed,
    M: sandbox.RidaModel
  };
}

module.exports = { loadEngine };
