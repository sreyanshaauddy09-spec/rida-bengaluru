# Rida backend

Node.js (18 or newer) and Express. No database is needed to try it: data is kept in memory and saved to a JSON file.

```bash
npm install
npm start          # listens on http://localhost:8787
npm test           # runs the API tests with a fake place-search upstream
```

Settings are environment variables; see [`.env.example`](.env.example).

## Layout

```
src/server.js     starts the server, warms the risk model, saves data on shutdown
src/app.js        Express app: CORS, compression, rate limit
src/api.js        all routes under /api/v1
src/db.js         in-memory store with a JSON file behind it
src/risk.js       builds the risk grid a phone needs (small, cached, rebuilt when reports change)
src/places.js     place search: built-in Bengaluru list first, then Photon and Nominatim raced
src/engine.js     loads the risk model from engine/
engine/           the shared model code (also copied into the front end by sync-engine.js)
data/gazetteer.json   59 landmarks and 225 BBMP ward centres for instant search
sync-engine.js    copies engine/ and the place list into ../frontend/js/
```

After changing anything in `engine/` or `data/gazetteer.json`, run `npm run sync` so the front end gets the same copy.

## API

All paths start with `/api/v1`. Phones identify themselves with an `X-Device-Id` header (a random id made in the browser; there are no accounts in this test build).

| Method | Path | Purpose |
|---|---|---|
| GET | `/health` | Is it up; counts of stored records |
| GET | `/bootstrap` | Everything a phone needs on start |
| GET | `/risk?shift=` | Compact risk grid for one shift (about 40 KB gzipped) |
| GET | `/sync?v=` | What changed since version `v` (answers `unchanged` when nothing has) |
| GET / POST | `/reports` | Read, or add, a public report. Checked against the allowed kinds, the Bengaluru box, and per-device limits (429 with `nextAt` when over) |
| GET / POST / PATCH | `/sos`, `/sos/:id` | Send an SOS, mark it safe |
| PUT / GET | `/trips/:id` | Save or read a shared trip |
| GET / POST / DELETE | `/test-records`, `/ride-alerts` | Police test records and ride alerts |
| GET | `/places/search?q=`, `/places/reverse?lat=&lng=` | Place search and "what is here" |
| POST | `/admin/reset` | Wipe everything. Only exists when `ALLOW_RESET=1` |

## Before real use

This is a test build. Before real use you would add sign-in (the device id is not an identity), a real database,
rate limits per account, a paid geocoder and tile provider, and a review of retention and privacy.
