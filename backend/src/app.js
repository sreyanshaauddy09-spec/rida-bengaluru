const express = require("express");
const cors = require("cors");
const compression = require("compression");
const loadConfig = require("./config");
const { DB } = require("./db");
const { loadEngine } = require("./engine");
const { Risk } = require("./risk");
const { Places } = require("./places");
const buildApi = require("./api");

function rateLimiter(perMin) {
  const hits = new Map();
  setInterval(() => hits.clear(), 60000).unref();
  return (req, res, next) => {
    const ip = req.ip || "x";
    const n = (hits.get(ip) || 0) + 1;
    hits.set(ip, n);
    if (n > perMin) return res.status(429).json({ error: "Too many requests. Wait a minute and try again." });
    next();
  };
}

function createApp(overrides = {}) {
  const config = Object.assign(loadConfig(), overrides);
  const db = new DB(config.dataFile);
  const engine = loadEngine();
  const risk = new Risk(engine, db, { minGapMs: config.riskMinGapMs });
  const places = new Places(config);
  const app = express();
  app.set("trust proxy", 1);
  app.disable("x-powered-by");
  const allowAll = config.corsOrigins.includes("*");
  app.use(
    cors({
      origin: allowAll ? true : config.corsOrigins,
      allowedHeaders: ["Content-Type", "X-Device-Id"],
      methods: ["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
      maxAge: 86400
    })
  );
  app.use(compression());
  app.use(express.json({ limit: "300kb" }));
  app.use("/api/v1", rateLimiter(config.rateLimitPerMin), buildApi({ db, risk, places, engine, config }));
  app.get("/", (req, res) => res.json({ service: "Rida API", docs: "See backend/README.md", health: "/api/v1/health" }));
  app.use((err, req, res, next) => {
    console.error(err);
    res.status(err.status || 500).json({ error: err.type === "entity.parse.failed" ? "Bad JSON." : "Server error." });
  });
  return { app, db, risk, places, config, engine };
}

module.exports = { createApp };
