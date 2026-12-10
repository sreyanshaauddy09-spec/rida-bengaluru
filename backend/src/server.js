const { createApp } = require("./app");

const { app, db, risk, config } = createApp();
const server = app.listen(config.port, () => {
  console.log("Rida API listening on port " + config.port);
  // Warm the current shift so the first phone doesn't wait for it.
  const t = Date.now();
  risk.get(risk.shiftNow(t), t);
  console.log("Risk grid ready in " + (Date.now() - t) + " ms. Data file: " + (config.dataFile || "(memory only)"));
});

function stop() {
  db.flush();
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 3000).unref();
}
process.on("SIGTERM", stop);
process.on("SIGINT", stop);
