# Rida: Bengaluru web app (test build)

Rida plans safer routes, takes street-safety reports, and gives police a console showing where to patrol and what may happen next. This folder is the **Bengaluru web version**: it runs in any phone or computer browser, and is set up to be kept on **GitHub** and hosted on **Firebase**.

> **Everything on the map is synthetic.** The incidents, the hotspots and the surroundings (street lights, CCTV, bars) are made up for testing. They say nothing about the real safety of any place in Bengaluru.

## What is it written in?

**Plain HTML, CSS and JavaScript.** There is no framework (no React, Angular or Vue), no TypeScript, no build step and nothing to compile. The files in `public/` are exactly what the browser runs.

That is why it is easy to host:

- **Firebase Hosting** serves the `public/` folder as it is.
- **Firebase Authentication** (anonymous sign-in) and **Cloud Firestore** are used only if you paste your Firebase settings into `public/js/config.js`. Without them, the app still works and keeps data in the browser.
- **GitHub** holds the source. The workflow in `.github/workflows/` redeploys the site each time you push.
- The libraries (Leaflet for maps, h3-js for the hex grid, the Firebase SDK) are copied into `public/js/vendor/`, so there is no `npm install` for the app itself. Node.js is needed only for the Firebase command-line tool.

## What changed from the first prototype

The first prototype (Pune) was left exactly as it was. This is a separate copy with these changes:

| Area | What is new |
| --- | --- |
| Map | Bengaluru: the BBMP city limits (243 wards), Bengaluru landmarks, synthetic test incidents placed in Bengaluru. The map cannot be dragged away from the city. OpenStreetMap street map by default, with a button to switch to a clean gray map. |
| Start and destination | Type a place and pick from suggestions, like a maps app. Tap the pin icon to choose on the map instead. Swap button, "Use my current location", recent places, and map-picked spots get a name. |
| Police console | Same desktop layout and features. On a phone, the map stays at the top while the panel scrolls beneath it. |
| What may happen next | A **Most likely** card, the other predictions ranked, and for each one every factor that moves it up or down (usual pattern, time of day, surroundings, recent reports nearby, pace of the last 3 weeks) so the factors add up to the forecast. Also a list of what the forecast does not know yet. |
| Hosting | `firebase.json`, security rules, a GitHub workflow, a phone "Add to Home Screen" setup, and the Firebase SDK files (the first prototype was missing them, so Firebase mode could not load). |

## Put it online: GitHub + Firebase

These steps are for Windows (Command Prompt). The free Firebase plan (Spark) is enough.

### 1. Install the tools (once)

- **Node.js** (LTS) from <https://nodejs.org>
- **Git** from <https://git-scm.com>

Then, in Command Prompt:

```
npm install -g firebase-tools
firebase login
```

If PowerShell says "running scripts is disabled", use Command Prompt instead.

### 2. Create the Firebase project (in your browser)

1. Go to <https://console.firebase.google.com> and choose **Add project**. Name it, for example, `rida-blr-test`. Google Analytics can stay off.
2. **Build > Authentication > Get started > Sign-in method > Anonymous > Enable > Save.**
3. **Build > Firestore Database > Create database.** Pick **asia-south1 (Mumbai)** or **asia-south2 (Delhi)** so the data stays in India. Start in **production mode** (the rules below replace the default).
4. **Project settings (gear icon) > General > Your apps > Web (`</>`).** Register an app (skip Firebase Hosting in that screen). Copy the values of `firebaseConfig`.
5. Open `public\js\config.js` in Notepad and paste them into the `firebase` block:

   ```js
   firebase: {
     apiKey: "AIza...",
     authDomain: "rida-blr-test.firebaseapp.com",
     projectId: "rida-blr-test",
     storageBucket: "rida-blr-test.appspot.com",
     messagingSenderId: "123456789",
     appId: "1:123456789:web:abc123"
   },
   ```

   These web settings are **not secret**, so it is fine for them to be in GitHub. What protects the data is `firestore.rules`.
6. Open `.firebaserc` and replace `YOUR-FIREBASE-PROJECT-ID` with your project ID.

### 3. Publish it

From this folder:

```
firebase deploy --only firestore:rules,hosting
```

It prints a link like `https://rida-blr-test.web.app`. That is an HTTPS address, which the phone's location button needs.

### 4. Open it on your phone

Open the link in Chrome (Android) or Safari (iPhone). To keep it like an app: **Share > Add to Home Screen** (iPhone) or **menu > Install app** (Android). Open it once as a woman, once as a man, and once as police on a second device to see reports travel between devices.

### 5. Put the source on GitHub

Create an empty repository on <https://github.com/new>, then in this folder:

```
git init
git add .
git commit -m "Rida Bengaluru web build"
git branch -M main
git remote add origin https://github.com/YOUR-NAME/YOUR-REPO.git
git push -u origin main
```

### 6. Redeploy automatically when you push (optional)

1. In the Firebase console: **Project settings > Service accounts > Generate new private key.** A JSON file downloads.
2. In your GitHub repository: **Settings > Secrets and variables > Actions.**
   - **Secrets > New repository secret:** name `FIREBASE_SERVICE_ACCOUNT`, value = the whole contents of that JSON file.
   - **Variables > New repository variable:** name `FIREBASE_PROJECT_ID`, value = your project ID.
3. Delete the downloaded JSON file from your computer. Never commit it (`.gitignore` blocks the usual names).

From then on, every push to `main` updates the live site, and pull requests get a temporary preview link. The workflow publishes the website only. When `firestore.rules` changes, run `firebase deploy --only firestore:rules` yourself.

You can also let Firebase set this up with `firebase init hosting:github`. If you do, delete `.github/workflows/firebase-hosting.yml` so the two do not both run.

### Run it on your computer first (optional)

```
cd public
python -m http.server 8080
```

Open <http://localhost:8080>. Everything works except features that need HTTPS on a phone (the location button).

## Settings you may want to change

All in `public/js/config.js`:

| Setting | What it does |
| --- | --- |
| `firebase` | Your Firebase project. Leave `apiKey` empty to run in the browser only. |
| `tiles.provider` | `osm` (street map, default), `esri` (gray), or `carto` (needs a key). |
| `geocoder` | Place-search servers and the Bengaluru search box. |
| `maxBounds`, `center`, `zoom` | Where the map starts and how far it can be dragged. |
| `reportCaps` | Report limits. Change the same numbers in `firestore.rules`. |

## Before this is used by more than a few testers

- **Map tiles.** OpenStreetMap's tile servers are for light use. For wider use, take a paid provider (MapTiler, Stadia Maps, Mapbox, Ola Maps). Change `tiles` in `config.js` and `TILES` in `js/maplayers.js`.
- **Place search.** Photon and Nominatim are free public services with fair-use limits. For wider use, take a paid one (Google Places, Ola Maps, Mapbox, MapmyIndia). Only `js/geocode.js` has to change. What people type in the search boxes is sent to these services.
- **Street data and routes.** Streets come from public Overpass servers, and fallback routes from the public OSRM demo servers. Both are meant for light testing.
- **Security rules.** They accept any anonymous sign-in and stop on **30 June 2027**. A real launch needs verified identity and a police role enforced with Firebase custom claims, not a button on the login screen.
- **Firebase API key.** In Google Cloud Console > APIs & Services > Credentials, limit the browser key to your site's address.
- **The forecast.** It has only been run on made-up data. Its accuracy on real records is unknown.

## What was and was not tested

Tested in a headless Chrome at phone and laptop sizes: login, place search (typing, keyboard, tap, swap, clear, map-pick naming, Enter fallback), route planning on a simulated street grid, the report flow and tabs, the police console in both views, and that the forecast factors add up to the forecast shown.

**Not tested from where this was built:** the live OpenStreetMap tiles, Photon, Nominatim, Overpass and OSRM servers (they were simulated), real Firebase (Authentication and Firestore, so the new `rideAlerts` rule has not been run in the Firebase emulator), the GPS button on a real phone, and the GitHub workflow. Do a first pass on your phone after deploying, and tell me what looks wrong.

## Where things are

- `public/` is the app that gets hosted: `index.html`, `css/`, `js/` (the code), `icons/` and `manifest.webmanifest`.
- `firebase.json`, `.firebaserc`, `firestore.rules` and `firestore.indexes.json` set up Firebase.
- `.github/workflows/firebase-hosting.yml` deploys from GitHub to Firebase.

## Credits and licences

- Bengaluru limits: BBMP ward boundaries (243 wards, 2022 delimitation) from "Spatial Data of Municipalities", **DataMeet**, licensed **CC BY 4.0**. Merged and simplified for this app.
- Map and street data: © OpenStreetMap contributors (ODbL). The gray map is © Esri, HERE, Garmin and the GIS user community.
- Place search: Photon by Komoot, and Nominatim, both using OpenStreetMap data.
- Fallback routing: OSRM servers run by FOSSGIS.
- Libraries: Leaflet (BSD-2-Clause), h3-js (Apache 2.0), Firebase JavaScript SDK (Apache 2.0).
