# Rida

A police-first street-safety and patrol-planning platform, shown here as a **test build for Bengaluru**.
It has two parts that are kept in separate folders:

| Folder | What it is | Runs on |
|---|---|---|
| [`frontend/`](frontend) | The app people open: the women's and men's phone app (safe routes, reports, SOS, trip sharing) and the police console (what was reported, a forecast, patrol plans). Plain HTML, CSS and JavaScript, no build step. | GitHub Pages (or any static host) |
| [`backend/`](backend) | The server: stores reports, SOS alerts and shared trips, runs the risk model, and searches for places. Node.js and Express. | Render, Railway, Fly, or your own computer |

> **All incidents in this build are synthetic (made up).** Nothing here is real crime data, and a shaded
> area on the map is not a danger score. Street data and place search come from OpenStreetMap.

**Live front end:** https://sreyanshaauddy09-spec.github.io/rida-bengaluru/

## Two ways to run it

**Demo mode** (nothing to set up). Open the front end on its own. The app keeps everything in the browser
(localStorage), so reports and SOS alerts stay on that one device. This is what the GitHub Pages site does until a backend is connected.

**Connected mode.** Start the backend and point the front end at it. Reports, SOS alerts and trip links are then
shared between phones, and the police console sees what the phones send.

```bash
# 1. backend
cd backend
npm install
npm start                      # http://localhost:8787/api/v1/health

# 2. front end, in a second terminal (any static server works)
cd frontend
python3 -m http.server 8100    # open http://localhost:8100/?api=http://localhost:8787
```

The `?api=` address is remembered in the browser. Use `?api=off` to go back to demo mode. To make a hosted
front end always use a hosted backend, put its address in `frontend/js/config.js` (`apiUrl`).

## Putting the backend online

1. Create a free account at [render.com](https://render.com) and choose **New → Blueprint**, pointing at this repository.
   [`render.yaml`](render.yaml) describes the service.
2. When it is live, copy its address (for example `https://rida-api.onrender.com`) into `frontend/js/config.js`
   as `apiUrl`, or open the front end once with `?api=https://rida-api.onrender.com`.
3. Free instances sleep after about 15 minutes without traffic and take up to a minute to wake. The app queues
   reports while the server is asleep and reconnects by itself.

Reports are kept in memory and written to a JSON file. On a free host that file is lost when the service
redeploys; for anything beyond testing, move `backend/src/db.js` to a real database.

## What changed in this version

- Phone app rebuilt around the map: one search bar, a bottom sheet you can drag to three heights, and small floating buttons.
- Faster place search (built-in Bengaluru list answers instantly, online results join in), a locate button that works
  outside the city too, and *tap anywhere on the map* to drop a pin and get directions.
- Route results show a clear **Start** button, then a Google-Maps-style trip view that follows you with the next turn,
  time left, and a "find a new route" prompt if you leave the route.
- SOS is one tap and shares straight away (test build).
- Report markers are larger to tap, group together when zoomed out, and open a card that is never hidden behind the sheet.
- The police forecast now says **what** is predicted, **where**, **when**, **how**, and **how sure**, ranks the top five
  spots by expected incidents, and shows the numbers behind each one on request.

## Data sources and credits

- Map data © [OpenStreetMap](https://www.openstreetmap.org/copyright) contributors. Routing uses streets from OpenStreetMap.
- Bengaluru limits and ward names: BBMP ward boundaries (2022) from "Spatial Data of Municipalities", [DataMeet](https://projects.datameet.org/Municipal_Spatial_Data/), licensed CC BY 4.0. Merged and simplified for this app.
- Hexagon grid: [H3](https://h3geo.org/). Maps: [Leaflet](https://leafletjs.com/).
- Place search: [Photon](https://photon.komoot.io/) and [Nominatim](https://nominatim.openstreetmap.org/) (free public servers, light use only).

## Tests

```bash
cd backend && npm test        # 8 API tests (reports, caps, SOS, trips, risk grid, place search)
```
