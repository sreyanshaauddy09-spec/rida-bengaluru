/*
 * Rida: bring in a spreadsheet of reports.
 *
 * A police user saves their complaints as a CSV file and loads it here. The
 * console then uses those reports instead of the synthetic test data. Only
 * six things are read from each row: date and time, latitude, longitude, kind
 * of incident, area name (optional) and source (optional). Every other column
 * (names, phone numbers, free text) is ignored and never stored.
 *
 * The file stays in this browser (localStorage). Nothing is uploaded.
 */
(function () {
  "use strict";
  const U = window.RidaUtil;
  const S = window.RidaStore;
  const C = window.RidaCatalog;
  const DAY = 86400000;
  const HOUR = 3600000;
  const MAX_ROWS = 10000;
  const MODEL_DAYS = 85;
  const MAX_BYTES = 8 * 1024 * 1024;

  // ---------- column names we accept (lower case, letters and digits only) ----------
  const NAMES = {
    when: ["datetime", "dateandtime", "when", "timestamp", "reportedat", "occurredat", "incidentdatetime", "reporteddatetime"],
    date: ["date", "incidentdate", "dateofincident", "reporteddate", "dateofcomplaint"],
    time: ["time", "incidenttime", "reportedtime", "timeofincident"],
    lat: ["latitude", "lat"],
    lng: ["longitude", "lng", "lon", "long"],
    pair: ["latlng", "latlong", "coordinates", "geo", "gps"],
    kind: ["kind", "type", "crime", "category", "incident", "incidenttype", "crimetype", "complainttype", "offence", "offense", "nature", "natureofcomplaint", "typeofcomplaint"],
    place: ["area", "place", "locality", "landmark", "policestation", "thana", "station", "ps", "beat", "ward", "zone", "location"],
    source: ["source", "channel", "via", "recordtype", "origin"]
  };

  // ---------- reading the file ----------
  function norm(h) {
    return String(h || "").toLowerCase().replace(/[^a-z0-9]/g, "");
  }

  function detectDelimiter(text) {
    const first = text.split(/\r?\n/).find((l) => l.trim()) || "";
    let best = ",";
    let bestN = -1;
    [",", ";", "\t", "|"].forEach((d) => {
      let n = 0;
      let q = false;
      for (let i = 0; i < first.length; i++) {
        const ch = first[i];
        if (ch === '"') q = !q;
        else if (!q && ch === d) n++;
      }
      if (n > bestN) {
        bestN = n;
        best = d;
      }
    });
    return best;
  }

  function parseCSV(text, delim) {
    const rows = [];
    let row = [];
    let cell = "";
    let q = false;
    for (let i = 0; i < text.length; i++) {
      const ch = text[i];
      if (q) {
        if (ch === '"') {
          if (text[i + 1] === '"') {
            cell += '"';
            i++;
          } else q = false;
        } else cell += ch;
      } else if (ch === '"') q = true;
      else if (ch === delim) {
        row.push(cell);
        cell = "";
      } else if (ch === "\n" || ch === "\r") {
        if (ch === "\r" && text[i + 1] === "\n") i++;
        row.push(cell);
        cell = "";
        if (row.some((c) => c.trim() !== "")) rows.push(row);
        row = [];
      } else cell += ch;
    }
    row.push(cell);
    if (row.some((c) => c.trim() !== "")) rows.push(row);
    return rows;
  }

  function mk(y, m, d, h, mi, s) {
    if (m < 1 || m > 12 || d < 1 || d > 31 || h > 23 || mi > 59) return null;
    const dt = new Date(y, m - 1, d, h, mi, s || 0);
    if (dt.getMonth() !== m - 1 || dt.getDate() !== d) return null;
    return dt.getTime();
  }

  function clock(h, ap) {
    h = Number(h);
    if (ap) {
      const pm = /p/i.test(ap);
      if (h === 12) h = pm ? 12 : 0;
      else if (pm) h += 12;
    }
    return h;
  }

  // Returns { ts, hasTime } or null. Day comes first in dd/mm/yyyy.
  function parseWhen(raw, timeRaw) {
    const s = String(raw == null ? "" : raw).trim();
    if (!s) return null;
    let m;
    if (/^\d{5}(\.\d+)?$/.test(s)) {
      const n = parseFloat(s);
      if (n > 30000 && n < 80000) {
        const d = new Date(Math.round((n - 25569) * 86400000));
        const ts = mk(d.getUTCFullYear(), d.getUTCMonth() + 1, d.getUTCDate(), d.getUTCHours(), d.getUTCMinutes(), 0);
        return ts == null ? null : { ts, hasTime: n % 1 > 0.0001 };
      }
      return null;
    }
    let y, mo, d, h = 0, mi = 0, sec = 0, hasTime = false, ap = null;
    if ((m = s.match(/^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})(?:[T,\s]+(\d{1,2}):(\d{2})(?::(\d{2}))?(?:\.\d+)?\s*(AM|PM)?)?/i))) {
      y = +m[1]; mo = +m[2]; d = +m[3];
      if (m[4] != null) { h = clock(m[4], m[7]); mi = +m[5]; sec = +(m[6] || 0); hasTime = true; }
    } else if ((m = s.match(/^(\d{1,2})[-/.](\d{1,2})[-/.](\d{4})(?:[T,\s]+(\d{1,2}):(\d{2})(?::(\d{2}))?\s*(AM|PM)?)?/i))) {
      d = +m[1]; mo = +m[2]; y = +m[3];
      if (m[4] != null) { h = clock(m[4], m[7]); mi = +m[5]; sec = +(m[6] || 0); hasTime = true; }
    } else return null;
    if (!hasTime && timeRaw) {
      const t = String(timeRaw).trim().match(/^(\d{1,2}):(\d{2})(?::(\d{2}))?\s*(AM|PM)?$/i);
      if (t) { h = clock(t[1], t[4]); mi = +t[2]; sec = +(t[3] || 0); hasTime = true; }
    }
    if (!hasTime) h = 12;
    const ts = mk(y, mo, d, h, mi, sec);
    return ts == null ? null : { ts, hasTime };
  }

  function parseNum(v) {
    const n = parseFloat(String(v == null ? "" : v).replace(/[^0-9.+-]/g, ""));
    return Number.isFinite(n) ? n : null;
  }

  function inIndia(lat, lng) {
    return lat >= 6 && lat <= 37.5 && lng >= 68 && lng <= 98;
  }

  // ---------- reading the kind of incident ----------
  const KIND_RULES = [
    [/vehicle|bike|scooter|motorcycle|two.?wheeler|car\s*(theft|chori|stolen)|auto.*(theft|stolen)/i, "vehicle_theft"],
    [/snatch|chain|mobile\s*(snatch|chori)|phone\s*snatch/i, "snatching"],
    [/robber|loot|mugg|dacoit/i, "robbery"],
    [/kidnap|abduct/i, "kidnapping"],
    [/murder|homicide|killing/i, "murder"],
    [/grop|molest|touch|inappropriate|outrag/i, "groping"],
    [/stalk|follow/i, "stalking"],
    [/harass|eve.?teas|tease|obscene|lewd|catcall|eve\b|verbal|ogl/i, "harassment"],
    [/assault|hurt|attack|beat|fight|violence|battery/i, "assault"],
    [/unsafe|dark|deserted|lonely|isolated|\bsos\b|need help|panic/i, "unsafe_spot"],
    [/theft|steal|stolen|burglar|chori|pickpocket/i, "theft"]
  ];

  function mapKind(text) {
    const t = String(text == null ? "" : text).trim();
    if (!t) return null;
    if (C.TYPES[t]) return t;
    for (const [re, key] of KIND_RULES) if (re.test(t)) return key;
    return null;
  }

  function mapSource(text) {
    const t = String(text == null ? "" : text).toLowerCase();
    if (/\bfir\b|cctns/.test(t)) return "fir";
    if (/112|dial/.test(t)) return "call112";
    return "import";
  }

  // ---------- analysing a file ----------
  function analyse(text, fileName) {
    text = String(text || "").replace(/^﻿/, "");
    const rows = parseCSV(text, detectDelimiter(text));
    if (rows.length < 2) return { error: "The file has no data rows. It needs a header row and at least one report." };
    const headers = rows[0].map((h) => String(h).trim());
    const idx = {};
    const used = new Set();
    function find(list) {
      for (const n of list) {
        const i = headers.findIndex((h, k) => !used.has(k) && norm(h) === n);
        if (i >= 0) return i;
      }
      return -1;
    }
    const iWhen = find(NAMES.when);
    const iDate = iWhen < 0 ? find(NAMES.date) : -1;
    const iTime = iWhen < 0 ? find(NAMES.time) : -1;
    const iLat = find(NAMES.lat);
    const iLng = find(NAMES.lng);
    const iPair = iLat < 0 || iLng < 0 ? find(NAMES.pair) : -1;
    const iKind = find(NAMES.kind);
    let iPlace = find(NAMES.place);
    const iSource = find(NAMES.source);
    const missing = [];
    if (iWhen < 0 && iDate < 0) missing.push("date and time (for example date_time)");
    if ((iLat < 0 || iLng < 0) && iPair < 0) missing.push("latitude and longitude");
    if (iKind < 0) missing.push("kind of incident (for example kind or category)");
    if (missing.length) return { error: "These columns were not found: " + missing.join("; ") + ". Columns in the file: " + headers.join(", ") + "." };
    [iWhen, iDate, iTime, iLat, iLng, iPair, iKind, iPlace, iSource].forEach((i) => i >= 0 && used.add(i));
    const ignored = headers.filter((h, i) => !used.has(i));

    const now = Date.now();
    const out = [];
    const seen = new Set();
    const skipped = { noDate: 0, noPlace: 0, farAway: 0, noKind: 0, future: 0, duplicate: 0 };
    const unknownKinds = new Map();
    const kinds = new Map();
    const places = new Map();
    let noTime = 0;
    let rowsRead = 0;

    for (let r = 1; r < rows.length; r++) {
      const row = rows[r];
      rowsRead++;
      const w = parseWhen(iWhen >= 0 ? row[iWhen] : row[iDate], iTime >= 0 ? row[iTime] : null);
      if (!w) {
        skipped.noDate++;
        continue;
      }
      let lat;
      let lng;
      if (iLat >= 0 && iLng >= 0) {
        lat = parseNum(row[iLat]);
        lng = parseNum(row[iLng]);
      } else {
        const m = String(row[iPair] || "").match(/(-?\d+(?:\.\d+)?)\s*[,;\s]\s*(-?\d+(?:\.\d+)?)/);
        lat = m ? +m[1] : null;
        lng = m ? +m[2] : null;
      }
      if (lat == null || lng == null) {
        skipped.noPlace++;
        continue;
      }
      if (!inIndia(lat, lng) && inIndia(lng, lat)) [lat, lng] = [lng, lat];
      if (!inIndia(lat, lng)) {
        skipped.farAway++;
        continue;
      }
      const rawKind = String(row[iKind] == null ? "" : row[iKind]).trim();
      const kind = mapKind(rawKind);
      if (!kind) {
        skipped.noKind++;
        const k = rawKind || "(blank)";
        unknownKinds.set(k, (unknownKinds.get(k) || 0) + 1);
        continue;
      }
      if (w.ts > now + 5 * 60000) {
        skipped.future++;
        continue;
      }
      const key = w.ts + "|" + lat.toFixed(5) + "|" + lng.toFixed(5) + "|" + kind;
      if (seen.has(key)) {
        skipped.duplicate++;
        continue;
      }
      seen.add(key);
      if (!w.hasTime) noTime++;
      const place = iPlace >= 0 ? String(row[iPlace] == null ? "" : row[iPlace]).trim().slice(0, 60) : "";
      const source = iSource >= 0 ? mapSource(row[iSource]) : "import";
      const label = rawKind;
      const kk = kinds.get(label) || { key: kind, n: 0 };
      kk.n++;
      kinds.set(label, kk);
      if (place) places.set(place, (places.get(place) || 0) + 1);
      out.push({
        kind,
        lat: +lat.toFixed(6),
        lng: +lng.toFixed(6),
        ts: w.ts,
        createdAt: w.ts,
        source,
        station: place,
        mo: null,
        status: null,
        arrest: false,
        reporterRole: null,
        synthetic: false,
        imported: true
      });
    }
    out.sort((a, b) => a.ts - b.ts);
    let trimmed = 0;
    let recs = out;
    if (recs.length > MAX_ROWS) {
      trimmed = recs.length - MAX_ROWS;
      recs = recs.slice(recs.length - MAX_ROWS);
    }
    recs.forEach((x, i) => (x.id = "imp_" + i));
    const bySource = { fir: 0, call112: 0, import: 0 };
    recs.forEach((x) => bySource[x.source]++);
    return {
      fileName,
      rowsRead,
      records: recs,
      skipped,
      unknownKinds,
      kinds,
      places,
      noTime,
      trimmed,
      ignored,
      bySource,
      oldest: recs.length ? recs[0].ts : null,
      newest: recs.length ? recs[recs.length - 1].ts : null,
      inWindow: recs.filter((x) => x.ts >= now - MODEL_DAYS * DAY).length
    };
  }

  // ---------- the area the console covers ----------
  function buildArea(recs, name) {
    let minLat = 90;
    let maxLat = -90;
    let minLng = 180;
    let maxLng = -180;
    recs.forEach((r) => {
      minLat = Math.min(minLat, r.lat);
      maxLat = Math.max(maxLat, r.lat);
      minLng = Math.min(minLng, r.lng);
      maxLng = Math.max(maxLng, r.lng);
    });
    const padLat = Math.max(0.004, (maxLat - minLat) * 0.04);
    const padLng = Math.max(0.004, (maxLng - minLng) * 0.04);
    const outline = [
      [minLat - padLat, minLng - padLng],
      [minLat - padLat, maxLng + padLng],
      [maxLat + padLat, maxLng + padLng],
      [maxLat + padLat, minLng - padLng]
    ];
    const byName = new Map();
    recs.forEach((r) => {
      if (!r.station) return;
      const k = r.station.toLowerCase();
      const g = byName.get(k) || { name: r.station, la: 0, ln: 0, n: 0 };
      g.la += r.lat;
      g.ln += r.lng;
      g.n++;
      byName.set(k, g);
    });
    const list = Array.from(byName.values()).sort((a, b) => b.n - a.n).slice(0, 60);
    const landmarks = list.map((g, i) => ({ name: g.name, lat: g.la / g.n, lng: g.ln / g.n, major: i < 18 }));
    const label = name && name.trim() ? name.trim() : "Your file";
    return {
      city: { name: label, area: name && name.trim() ? name.trim() + " (area covered by the uploaded file)" : "Area covered by the uploaded file", police: "Uploaded data" },
      outline,
      landmarks
    };
  }

  function applySaved() {
    if (S.getUseImports()) {
      const meta = S.getImportMeta() || {};
      C.useArea(buildArea(S.getImports(), meta.city));
    } else C.resetArea();
  }

  // ---------- a made-up Jaipur sample ----------
  // Places are approximate and every report is invented. It exists so the
  // upload can be demonstrated before a real file is available.
  const SAMPLE_SPOTS = [
    { n: "Sindhi Camp", la: 26.922, ln: 75.797, w: 9, up: true },
    { n: "Railway Station", la: 26.9196, ln: 75.7878, w: 8, up: true },
    { n: "Chandpole", la: 26.9254, ln: 75.8095, w: 7 },
    { n: "MI Road", la: 26.9158, ln: 75.805, w: 6 },
    { n: "Johari Bazar", la: 26.9187, ln: 75.8237, w: 5 },
    { n: "Raja Park", la: 26.8996, ln: 75.8328, w: 4 },
    { n: "Malviya Nagar", la: 26.853, ln: 75.807, w: 4 },
    { n: "Vaishali Nagar", la: 26.9085, ln: 75.743, w: 3 },
    { n: "Mansarovar", la: 26.857, ln: 75.765, w: 3 },
    { n: "Jawahar Circle", la: 26.8425, ln: 75.8083, w: 2 },
    { n: "Sodala", la: 26.9034, ln: 75.777, w: 2 },
    { n: "Bani Park", la: 26.937, ln: 75.79, w: 2 },
    { n: "Amer Road", la: 26.946, ln: 75.823, w: 2 },
    { n: "Sanganer", la: 26.823, ln: 75.796, w: 1 }
  ];
  const SAMPLE_KINDS = [
    ["Eve teasing", 0.3, 19],
    ["Stalking / being followed", 0.08, 20],
    ["Molestation", 0.05, 21],
    ["Unsafe spot (SOS)", 0.1, 21],
    ["Chain snatching", 0.12, 20],
    ["Mobile theft", 0.1, 17],
    ["Vehicle theft", 0.08, 2],
    ["Assault", 0.06, 22],
    ["Robbery", 0.04, 22],
    ["Theft", 0.07, 14]
  ];

  function pad2(n) {
    return String(n).padStart(2, "0");
  }

  function makeSampleCSV(now) {
    now = now || Date.now();
    const rand = U.rng(U.hashString("rida-jaipur-sample"));
    const rows = [["date_time", "latitude", "longitude", "kind", "area", "source"]];
    const totalW = SAMPLE_SPOTS.reduce((a, s) => a + s.w, 0);
    function add(spot, kindRow, ts, jitterM, la, ln, area) {
      const a = rand() * 2 * Math.PI;
      const d = Math.sqrt(rand()) * jitterM;
      const p = U.offsetM(la, ln, Math.cos(a) * d, Math.sin(a) * d);
      const dt = new Date(ts);
      const srcR = rand();
      const src = srcR < 0.1 ? "FIR" : srcR < 0.2 ? "Dial 112" : "Complaint app";
      rows.push([pad2(dt.getDate()) + "/" + pad2(dt.getMonth() + 1) + "/" + dt.getFullYear() + " " + pad2(dt.getHours()) + ":" + pad2(dt.getMinutes()), p[0].toFixed(6), p[1].toFixed(6), kindRow, area, src]);
    }
    for (let i = 0; i < 820; i++) {
      let u = rand() * totalW;
      let spot = SAMPLE_SPOTS[0];
      for (const s of SAMPLE_SPOTS) {
        u -= s.w;
        if (u <= 0) {
          spot = s;
          break;
        }
      }
      let kr = rand();
      let kind = SAMPLE_KINDS[0];
      for (const k of SAMPLE_KINDS) {
        kr -= k[1];
        if (kr <= 0) {
          kind = k;
          break;
        }
      }
      const daysBack = spot.up ? 60 * Math.pow(rand(), 1.9) : rand() * 60;
      const hour = (kind[2] + U.gauss(rand) * 1.6 + 24) % 24;
      const day = new Date(now - daysBack * DAY);
      day.setHours(0, 0, 0, 0);
      const ts = Math.min(now - HOUR, day.getTime() + hour * HOUR);
      add(spot, kind[0], ts, 260, spot.la, spot.ln, spot.n);
    }
    // A run of snatchings moving along one road over three weeks.
    for (let i = 0; i < 12; i++) {
      const f = i / 11;
      const la = 26.9158 + (26.906 - 26.9158) * f;
      const ln = 75.805 + (75.83 - 75.805) * f;
      const day = new Date(now - (21 - i * 1.7) * DAY);
      day.setHours(0, 0, 0, 0);
      add(null, "Chain snatching", Math.min(now - HOUR, day.getTime() + (19.5 + (i % 3) * 0.4) * HOUR), 90, la, ln, "MI Road to Raja Park");
    }
    return U.csv(rows);
  }

  function templateCSV() {
    return U.csv([
      ["date_time", "latitude", "longitude", "kind", "area", "source"],
      ["05/11/2026 21:30", "26.912400", "75.787300", "Eve teasing", "Example area (replace this row)", "Complaint app"],
      ["06/11/2026 08:15", "26.918700", "75.823700", "Chain snatching", "Example area (replace this row)", "Dial 112"]
    ]);
  }

  // ---------- the dialog ----------
  let cssDone = false;
  function injectCSS() {
    if (cssDone) return;
    cssDone = true;
    const st = document.createElement("style");
    st.textContent =
      ".modal.import-dlg{width:min(760px,calc(100vw - 32px));max-height:90vh;overflow:auto}" +
      ".import-dlg .imp-note{font-size:14px;color:#44506a;margin:0 0 10px}" +
      ".import-dlg .imp-row{display:flex;flex-wrap:wrap;gap:10px;align-items:center;margin:12px 0}" +
      ".import-dlg .imp-file{position:relative;overflow:hidden;display:inline-flex}" +
      ".import-dlg .imp-file input{position:absolute;inset:0;opacity:0;cursor:pointer;width:100%}" +
      ".import-dlg .imp-box{border:1px solid #d7dce6;border-radius:10px;padding:12px 14px;margin:10px 0;background:#fafbfe;font-size:14px}" +
      ".import-dlg .imp-box h3{margin:0 0 6px;font-size:15px}" +
      ".import-dlg .imp-ok{border-color:#9bd3ad;background:#f1faf4}" +
      ".import-dlg .imp-warn{border-color:#efc77a;background:#fff8e8}" +
      ".import-dlg .imp-bad{border-color:#e3a3a3;background:#fff3f3}" +
      ".import-dlg ul{margin:4px 0 0 18px;padding:0}" +
      ".import-dlg label.imp-field{display:flex;gap:8px;align-items:center;margin:8px 0;font-size:14px}" +
      ".import-dlg label.imp-field input[type=text]{flex:1;padding:6px 8px;border:1px solid #c5ccdb;border-radius:6px;font:inherit}" +
      ".chip.import-flag{background:#e3f4f6;color:#0b5b63;border-color:#9fd2d8}";
    document.head.appendChild(st);
  }

  function dateText(ts) {
    return ts == null ? "" : new Date(ts).toLocaleDateString("en-IN", { day: "numeric", month: "short", year: "numeric" });
  }

  function listItems(items) {
    return "<ul>" + items.map((t) => "<li>" + t + "</li>").join("") + "</ul>";
  }

  function open(opts) {
    injectCSS();
    opts = opts || {};
    const changed = () => {
      if (opts.onChange) opts.onChange();
    };
    const meta = S.getImportMeta();
    const haveFile = !!(meta && S.getImports().length);
    const active = S.getUseImports();

    const html =
      '<p class="imp-note">Load a spreadsheet of reports saved as <strong>CSV</strong> (in Excel: File, Save as, CSV). The console then uses your reports instead of the test data. Each row is one report.</p>' +
      '<p class="imp-note"><strong>Rida reads six columns:</strong> date and time, latitude, longitude, kind of incident, area name (optional) and source (optional). Every other column, such as names, phone numbers or free text, is ignored and never kept. The file stays in this browser; nothing is uploaded.</p>' +
      (haveFile
        ? '<div class="imp-box ' + (active ? "imp-ok" : "") + '" id="imp-current"><h3>' +
          (active ? "Showing your file" : "Your file is loaded but not showing") + ": " + U.esc(meta.name || meta.file || "file") + "</h3>" +
          U.esc(String(S.getImports().length)) + " reports, " + U.esc(dateText(meta.oldest)) + " to " + U.esc(dateText(meta.newest)) +
          (meta.shiftedDays ? ". Dates were moved forward by " + meta.shiftedDays + " days so the newest report is today." : "") +
          '<div class="imp-row">' +
          (active ? '<button class="btn btn-quiet btn-small" id="imp-sample">Show the test data instead</button>' : '<button class="btn btn-primary btn-small" id="imp-use">Show my file</button>') +
          '<button class="btn btn-quiet btn-small" id="imp-remove">Remove my file</button></div></div>'
        : "") +
      '<div class="imp-row">' +
      '<span class="imp-file btn btn-primary">Choose a CSV file<input type="file" id="imp-file" accept=".csv,.tsv,.txt,text/csv"></span>' +
      '<button class="btn btn-quiet btn-small" id="imp-template">Download a blank template</button>' +
      '<button class="btn btn-quiet btn-small" id="imp-trysample">Try a made-up Jaipur sample</button></div>' +
      '<div id="imp-result"></div>';

    const m = U.modal({ title: "Bring in your reports", html, actions: [{ label: "Close", kind: "quiet" }] });
    m.el.classList.add("import-dlg");
    const $ = (sel) => m.el.querySelector(sel);

    function showResult(a) {
      const box = $("#imp-result");
      if (a.error) {
        box.innerHTML = '<div class="imp-box imp-bad"><h3>This file could not be read</h3>' + U.esc(a.error) + "</div>";
        return;
      }
      const sk = a.skipped;
      const skipLines = [];
      if (sk.noDate) skipLines.push(sk.noDate + " without a readable date (use day/month/year or year-month-day)");
      if (sk.noPlace) skipLines.push(sk.noPlace + " without a latitude and longitude");
      if (sk.farAway) skipLines.push(sk.farAway + " with a location outside India (check the latitude and longitude columns)");
      if (sk.noKind) skipLines.push(sk.noKind + " with a kind of incident Rida does not recognise");
      if (sk.future) skipLines.push(sk.future + " dated in the future");
      if (sk.duplicate) skipLines.push(sk.duplicate + " exact duplicates");
      const kindRows = Array.from(a.kinds.entries()).sort((x, y) => y[1].n - x[1].n).slice(0, 10)
        .map(([label, v]) => U.esc(label) + " → " + U.esc(C.TYPES[v.key].label) + " (" + v.n + ")");
      const unk = Array.from(a.unknownKinds.entries()).sort((x, y) => y[1] - x[1]).slice(0, 8).map(([k, n]) => U.esc(k) + " (" + n + ")");
      const stale = a.newest != null && a.newest < Date.now() - 14 * DAY;
      const lowWindow = a.inWindow < 30;
      const srcBits = [];
      if (a.bySource.import) srcBits.push(a.bySource.import + " complaints");
      if (a.bySource.call112) srcBits.push(a.bySource.call112 + " Dial 112");
      if (a.bySource.fir) srcBits.push(a.bySource.fir + " FIRs");
      let h = "";
      if (!a.records.length) {
        h += '<div class="imp-box imp-bad"><h3>No usable reports</h3>Every row was skipped.' + (skipLines.length ? listItems(skipLines) : "") + (unk.length ? "<p>Kinds not recognised: " + unk.join(", ") + "</p>" : "") + "</div>";
        box.innerHTML = h;
        return;
      }
      h += '<div class="imp-box imp-ok"><h3>' + a.records.length + " of " + a.rowsRead + " rows can be used</h3>" +
        U.esc(dateText(a.oldest)) + " to " + U.esc(dateText(a.newest)) + (srcBits.length ? ". " + U.esc(srcBits.join(", ")) + "." : "") +
        (a.places.size ? " " + a.places.size + " area names found." : " No area names found, so places will show as map spots.") +
        (a.ignored.length ? "<br>Columns ignored and not kept: " + U.esc(a.ignored.join(", ")) + "." : "") + "</div>";
      if (kindRows.length) h += '<div class="imp-box"><h3>How the kinds were read</h3>' + listItems(kindRows) + "</div>";
      if (skipLines.length || a.trimmed) {
        h += '<div class="imp-box imp-warn"><h3>Skipped</h3>' +
          listItems(skipLines.concat(a.trimmed ? ["The " + a.trimmed + " oldest reports were left out because the limit is " + MAX_ROWS + " reports"] : [])) +
          (unk.length ? "<p>Kinds not recognised: " + unk.join(", ") + ". Rename them in the file to one of: harassment, stalking, groping, unsafe spot, snatching, robbery, assault, vehicle theft, theft, kidnapping, murder.</p>" : "") + "</div>";
      }
      if (a.noTime) h += '<div class="imp-box imp-warn">' + a.noTime + " rows had no time of day, so noon was used.</div>";
      if (lowWindow || stale) {
        h += '<div class="imp-box imp-warn"><h3>Check the dates</h3>The console looks at the last ' + MODEL_DAYS + " days. " +
          (lowWindow ? "Only " + a.inWindow + " of these reports fall inside that period, so it would show very little. " : "") +
          "If this is an older file, tick the box below to treat its newest report as today.</div>";
      }
      const defName = (a.fileName || "").replace(/\.[a-z0-9]+$/i, "").replace(/[_-]+/g, " ").trim().slice(0, 40);
      h += '<label class="imp-field">Name for this data <input type="text" id="imp-name" maxlength="40" value="' + U.esc(a.fileName && /jaipur/i.test(a.fileName) ? "Jaipur" : defName) + '"></label>';
      h += '<label class="imp-field"><input type="checkbox" id="imp-shift"' + (stale || lowWindow ? " checked" : "") + '> Treat the newest report in my file as today (for old files)</label>';
      h += '<div class="imp-row"><button class="btn btn-primary" id="imp-go">Use these ' + a.records.length + " reports</button></div>";
      box.innerHTML = h;
      $("#imp-go").addEventListener("click", () => apply(a));
    }

    function apply(a) {
      const name = ($("#imp-name").value || "").trim() || "Your file";
      const shift = $("#imp-shift").checked;
      const delta = shift ? Date.now() - 2 * HOUR - a.newest : 0;
      const recs = shift ? a.records.map((r) => Object.assign({}, r, { ts: r.ts + delta, createdAt: r.ts + delta })) : a.records;
      const newMeta = {
        name,
        city: name,
        file: a.fileName,
        count: recs.length,
        rowsRead: a.rowsRead,
        oldest: recs[0].ts,
        newest: recs[recs.length - 1].ts,
        shiftedDays: shift ? Math.round(delta / DAY) : 0,
        stamp: Date.now(),
        use: true
      };
      try {
        C.useArea(buildArea(recs, name));
        S.setImports(recs, newMeta);
      } catch (e) {
        C.resetArea();
        U.toast(e.message || "The file could not be kept.", "warn");
        return;
      }
      U.toast(recs.length + " reports are now on the map.", "ok");
      m.close();
      changed();
    }

    async function readFile(file) {
      if (!file) return;
      if (file.size > MAX_BYTES) return showResult({ error: "The file is larger than 8 MB. Save only the last 3 months of reports." });
      if (/\.xlsx?$/i.test(file.name)) return showResult({ error: "This is an Excel file. In Excel choose File, Save as, and pick CSV, then load that file." });
      try {
        const text = await file.text();
        showResult(analyse(text, file.name));
      } catch (e) {
        showResult({ error: "The file could not be opened: " + (e.message || e) });
      }
    }

    $("#imp-file").addEventListener("change", (e) => readFile(e.target.files && e.target.files[0]));
    $("#imp-template").addEventListener("click", () => U.download("rida-reports-template.csv", templateCSV(), "text/csv"));
    $("#imp-trysample").addEventListener("click", () => {
      const text = makeSampleCSV();
      showResult(analyse(text, "Jaipur sample (made up).csv"));
      const dl = document.createElement("div");
      dl.className = "imp-row";
      dl.innerHTML = '<button class="btn btn-quiet btn-small" id="imp-dlsample">Download this sample file</button><span class="imp-note">Made up for the demo. Places are approximate and none of the reports are real.</span>';
      $("#imp-result").appendChild(dl);
      $("#imp-dlsample").addEventListener("click", () => U.download("rida-jaipur-sample-MADE-UP.csv", text, "text/csv"));
    });
    const sampleBtn = $("#imp-sample");
    if (sampleBtn)
      sampleBtn.addEventListener("click", () => {
        S.setUseImports(false);
        C.resetArea();
        m.close();
        U.toast("Showing the test data again.", "ok");
        changed();
      });
    const useBtn = $("#imp-use");
    if (useBtn)
      useBtn.addEventListener("click", () => {
        S.setUseImports(true);
        applySaved();
        m.close();
        U.toast("Showing your file.", "ok");
        changed();
      });
    const rm = $("#imp-remove");
    if (rm)
      rm.addEventListener("click", () => {
        S.clearImports();
        C.resetArea();
        m.close();
        U.toast("Your file was removed.", "ok");
        changed();
      });
  }

  window.RidaImport = { open, applySaved, analyse, makeSampleCSV, parseWhen, mapKind };
})();
