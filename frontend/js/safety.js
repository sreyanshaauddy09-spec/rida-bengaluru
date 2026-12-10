/*
 * Rida: safety toolkit for the women's and men's app.
 *   - heads-up alerts when you are about to enter, or are inside, a higher-risk area
 *   - an SOS screen: one tap shares your live trip at once (test build); the
 *     112 call, contact texts, audio evidence and SMS fallback are SIMULATED
 *   - a fake incoming call
 *   - trip sharing: a link a trusted contact opens in any browser, and that page
 *
 * Nothing here calls, texts, records or shares anything with a real person.
 * The microphone is never used. Trips are kept on this device and, when the
 * Rida server is connected, copied to it so a share link opens on any phone.
 */
(function () {
  "use strict";
  const U = window.RidaUtil;
  const M = window.RidaModel;
  const RM = window.RidaMap;

  // ---------- small helpers ----------
  function lsGet(k, d) {
    try {
      const v = localStorage.getItem(k);
      return v ? JSON.parse(v) : d;
    } catch (e) {
      return d;
    }
  }
  function lsSet(k, v) {
    try {
      localStorage.setItem(k, JSON.stringify(v));
      return true;
    } catch (e) {
      return false;
    }
  }
  const rid = () => Math.random().toString(36).slice(2, 6) + Math.random().toString(36).slice(2, 6);
  const round10 = (m) => Math.max(10, Math.round(m / 10) * 10);

  const ICONS = {
    route: '<svg viewBox="0 0 24 24"><circle cx="6" cy="18" r="2.5"/><circle cx="18" cy="6" r="2.5"/><path d="M8.5 18H15a3 3 0 0 0 0-6H9a3 3 0 0 1 0-6h6.5"/></svg>',
    shield: '<svg viewBox="0 0 24 24"><path d="M12 3l7 3v5c0 4.6-3 8.4-7 10-4-1.6-7-5.4-7-10V6z"/><path d="M9 12l2.2 2.2L15.5 10"/></svg>',
    flag: '<svg viewBox="0 0 24 24"><path d="M5 21V4"/><path d="M5 4h12l-2 4 2 4H5"/></svg>',
    list: '<svg viewBox="0 0 24 24"><rect x="4" y="3.5" width="16" height="17" rx="3"/><path d="M8 9h8M8 13h8M8 17h5"/></svg>',
    bell: '<svg viewBox="0 0 24 24"><path d="M6 16V11a6 6 0 0 1 12 0v5l1.5 2h-15z"/><path d="M10 21h4"/></svg>',
    phone: '<svg viewBox="0 0 24 24"><path d="M5 4h4l2 5-2.5 1.5a11 11 0 0 0 5 5L15 13l5 2v4a2 2 0 0 1-2 2A16 16 0 0 1 3 6a2 2 0 0 1 2-2z"/></svg>',
    share: '<svg viewBox="0 0 24 24"><circle cx="6" cy="12" r="2.5"/><circle cx="18" cy="6" r="2.5"/><circle cx="18" cy="18" r="2.5"/><path d="M8.2 10.8l7.6-3.6M8.2 13.2l7.6 3.6"/></svg>',
    sos: '<svg viewBox="0 0 24 24"><path d="M12 3l9.5 17h-19z"/><path d="M12 10v4.5M12 17.5v.01"/></svg>'
  };
  const LOGO =
    '<svg class="logo-mark" width="34" height="34" viewBox="0 0 64 64" aria-hidden="true"><defs><linearGradient id="lg" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#7b6df2"/><stop offset="1" stop-color="#5a4bd8"/></linearGradient></defs>' +
    '<rect x="4" y="4" width="56" height="56" rx="18" fill="url(#lg)"/><path d="M20 44V20h13a8 8 0 0 1 0 16h-6l11 8" fill="none" stroke="#fff" stroke-width="5.5" stroke-linecap="round" stroke-linejoin="round"/><circle cx="46" cy="18" r="4.5" fill="#f4a73b"/></svg>';

  // ---------- sound and vibration ----------
  let ac = null;
  function audio() {
    try {
      ac = ac || new (window.AudioContext || window.webkitAudioContext)();
      if (ac.state === "suspended") ac.resume();
      return ac;
    } catch (e) {
      return null;
    }
  }
  function tone(freq, start, dur, vol) {
    const a = audio();
    if (!a) return;
    try {
      const o = a.createOscillator();
      const g = a.createGain();
      o.type = "sine";
      o.frequency.value = freq;
      const t0 = a.currentTime + (start || 0);
      g.gain.setValueAtTime(0.0001, t0);
      g.gain.exponentialRampToValueAtTime(vol || 0.12, t0 + 0.03);
      g.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
      o.connect(g);
      g.connect(a.destination);
      o.start(t0);
      o.stop(t0 + dur + 0.05);
    } catch (e) {
      /* sound is a nicety, never required */
    }
  }
  function buzz(p) {
    try {
      if (navigator.vibrate) navigator.vibrate(p);
    } catch (e) {
      /* not supported */
    }
  }
  const sounds = {
    headsUp(level) {
      tone(660, 0, 0.2, 0.1);
      tone(level >= 3 ? 990 : 830, 0.22, 0.26, 0.1);
      buzz([120, 80, 120]);
    },
    ring() {
      tone(880, 0, 0.3, 0.09);
      tone(660, 0.36, 0.3, 0.09);
      tone(880, 1.1, 0.3, 0.09);
      tone(660, 1.46, 0.3, 0.09);
      buzz([400, 200, 400]);
    },
    sos() {
      tone(520, 0, 0.14, 0.12);
      tone(520, 0.2, 0.14, 0.12);
      tone(520, 0.4, 0.14, 0.12);
      buzz([200, 100, 200, 100, 200]);
    },
    ok() {
      tone(600, 0, 0.14, 0.09);
      tone(900, 0.16, 0.22, 0.09);
    }
  };

  // ---------- trusted contacts (names only in this prototype) ----------
  const CONTACTS_KEY = "rida.contacts.v1";
  const Contacts = {
    all() {
      const v = lsGet(CONTACTS_KEY, []);
      return Array.isArray(v) ? v.slice(0, 3) : [];
    },
    add(name) {
      const n = String(name || "").trim().slice(0, 24);
      const list = Contacts.all();
      if (!n || list.length >= 3 || list.includes(n)) return list;
      list.push(n);
      lsSet(CONTACTS_KEY, list);
      return list;
    },
    remove(name) {
      const list = Contacts.all().filter((x) => x !== name);
      lsSet(CONTACTS_KEY, list);
      return list;
    }
  };

  // ---------- trips (shared with a trusted contact through a link) ----------
  const TRIPS_KEY = "rida.trips.v1";
  // Copy a trip to the Rida server (when connected) so the share link works
  // on the contact's own phone. At most one send every 1.5 s per trip.
  const mirrorState = {};
  function mirror(trip, now) {
    const Api = window.RidaApi;
    if (!Api || !Api.online || !trip) return;
    const st = mirrorState[trip.id] || (mirrorState[trip.id] = { at: 0, timer: null });
    const send = () => {
      st.at = Date.now();
      st.timer = null;
      const t = Trips.get(trip.id);
      if (!t) return;
      Api.put("/trips/" + encodeURIComponent(t.id), {
        who: t.who,
        status: t.status,
        pos: t.pos,
        trail: t.trail,
        route: t.route,
        progress: t.progress,
        label: t.label,
        startedAt: t.startedAt
      }).catch(() => {});
    };
    if (now || Date.now() - st.at > 1500) send();
    else if (!st.timer) st.timer = setTimeout(send, 1500);
  }

  const Trips = {
    all() {
      const v = lsGet(TRIPS_KEY, {});
      return v && typeof v === "object" ? v : {};
    },
    get(id) {
      return Trips.all()[id] || null;
    },
    create(o) {
      const all = Trips.all();
      // keep the store small: drop trips older than a day
      Object.keys(all).forEach((k) => {
        if (Date.now() - (all[k].updatedAt || 0) > 86400000) delete all[k];
      });
      const trip = {
        id: rid(),
        who: (o && o.who) || "Your friend",
        status: "live",
        startedAt: Date.now(),
        updatedAt: Date.now(),
        pos: (o && o.pos) || null,
        trail: o && o.pos ? [o.pos] : [],
        route: (o && o.route) || [],
        progress: 0,
        label: (o && o.label) || ""
      };
      all[trip.id] = trip;
      lsSet(TRIPS_KEY, all);
      mirror(trip, true);
      return trip;
    },
    update(id, patch) {
      const all = Trips.all();
      const t = all[id];
      if (!t) return null;
      Object.assign(t, patch, { updatedAt: Date.now() });
      if (patch.pos) {
        const last = t.trail[t.trail.length - 1];
        if (!last || U.distM(last[0], last[1], patch.pos[0], patch.pos[1]) > 4) t.trail.push(patch.pos);
        if (t.trail.length > 500) t.trail.splice(0, t.trail.length - 500);
      }
      lsSet(TRIPS_KEY, all);
      mirror(t, patch.status !== undefined);
      return t;
    },
    end(id, status) {
      return Trips.update(id, { status: status || "safe" });
    },
    // The address a contact opens. When the Rida server is connected the
    // address carries it, so the page knows where to fetch the trip from.
    link(id) {
      const Api = window.RidaApi;
      const base = location.href.split("#")[0].split("?")[0];
      return base + (Api && Api.online ? "?api=" + encodeURIComponent(Api.base) : "") + "#/trip/" + id;
    }
  };

  // ---------- heads-up alerts ----------
  function bearingDeg(a, b) {
    const r = Math.PI / 180;
    const y = Math.sin((b[1] - a[1]) * r) * Math.cos(b[0] * r);
    const x = Math.cos(a[0] * r) * Math.sin(b[0] * r) - Math.sin(a[0] * r) * Math.cos(b[0] * r) * Math.cos((b[1] - a[1]) * r);
    return (Math.atan2(y, x) * 180 / Math.PI + 360) % 360;
  }
  const AHEAD_STEPS = [40, 80, 120, 160, 200, 250, 300];
  function aheadFromHeading(pos, heading) {
    const rad = (heading * Math.PI) / 180;
    return AHEAD_STEPS.map((d) => ({ m: d, p: U.offsetM(pos[0], pos[1], Math.cos(rad) * d, Math.sin(rad) * d) }));
  }

  // opts: { getModel(), minLevel() -> 1|2, onEvent(ev) }
  // update(pos, { heading } or { aheadPts }) returns the current zone.
  // onEvent fires on every update; ev.changed is true only when the zone or
  // level changed, which is when sound and vibration should play.
  function createWatcher(opts) {
    let lastKey = "clear:0";
    let prev = null;
    let heading = null;
    return {
      reset() {
        lastKey = "clear:0";
        prev = null;
        heading = null;
      },
      update(pos, o) {
        const mdl = opts.getModel();
        const min = opts.minLevel ? opts.minLevel() : 2;
        if (prev && U.distM(prev[0], prev[1], pos[0], pos[1]) > 6) heading = bearingDeg(prev, pos);
        prev = pos;
        const here = M.riskAt(mdl, pos[0], pos[1]);
        let pts = o && o.aheadPts;
        if (!pts) pts = heading != null ? aheadFromHeading(pos, heading) : [];
        let hit = null;
        for (const a of pts) {
          const r = M.riskAt(mdl, a.p[0], a.p[1]);
          if (r.level >= min) {
            hit = { m: a.m, r };
            break;
          }
        }
        let zone = "clear";
        let level = here.level;
        let cell = here;
        let m = 0;
        if (here.level >= min) {
          zone = "inside";
        } else if (hit) {
          zone = "approach";
          level = hit.r.level;
          cell = hit.r;
          m = hit.m;
        }
        const key = zone + ":" + (zone === "clear" ? 0 : level);
        const changed = key !== lastKey;
        const wasAlert = lastKey !== "clear:0";
        lastKey = key;
        const ev = { zone, level, m, here, cell, changed, wasAlert, shift: mdl.shift };
        if (opts.onEvent) opts.onEvent(ev);
        if (changed && zone !== "clear") sounds.headsUp(level);
        return ev;
      }
    };
  }

  function chanceLine(cell, shift) {
    const P = (cell && cell.P) || {};
    const h = P.harassment || 0;
    const s = P.street || 0;
    if (!h && !s) return "";
    const pc = (x) => (x < 0.001 ? "under 0.1%" : U.pct(x, 1));
    return "Chance of at least one incident in this ~200 m area during the " + String(shift.label).replace(/ \(.*\)$/, "").toLowerCase() + " shift: street crime " + pc(s) + ", harassment " + pc(h) + ".";
  }

  function alertText(ev) {
    const nm = M.LEVEL_NAMES[ev.level].toLowerCase();
    if (ev.zone === "approach")
      return {
        title: "Heads up: a " + nm + " risk area starts about " + round10(ev.m) + " m ahead",
        body: "Stay on busy, well-lit roads. You can plan a way round: open Route and choose Safest."
      };
    if (ev.zone === "inside")
      return {
        title: "You are in a " + nm + " risk area",
        body: chanceLine(ev.here, ev.shift) || "Keep to busy, well-lit roads and let a friend know."
      };
    return { title: "You are out of the risk area", body: "Keep going. Rida keeps watching as you move." };
  }
  const FINE = "A shaded area is not a danger score, and an unshaded area is not guaranteed safe.";

  // A banner on top of the map. host: the element that holds the map.
  function createHud(host, o) {
    const el = document.createElement("div");
    el.className = "safety-hud";
    el.setAttribute("role", "status");
    el.setAttribute("aria-live", "polite");
    host.appendChild(el);
    let hideT = null;
    return {
      el,
      show(ev) {
        const t = alertText(ev);
        el.className = "safety-hud show " + (ev.zone === "clear" ? "lv-clear" : "lv-" + ev.zone + "-" + ev.level);
        el.innerHTML =
          "<strong>" + U.esc(t.title) + "</strong><span>" + U.esc(t.body) + '</span><span class="fine">' + U.esc(FINE) + "</span>" +
          (ev.zone !== "clear" && o && o.onReroute ? '<button class="btn btn-small btn-quiet" data-act="reroute">Plan a safer route</button>' : "");
        const b = el.querySelector('[data-act="reroute"]');
        if (b) b.addEventListener("click", o.onReroute);
        clearTimeout(hideT);
        if (ev.zone === "clear") hideT = setTimeout(() => this.hide(), 4000);
      },
      hide() {
        clearTimeout(hideT);
        el.className = "safety-hud";
        el.innerHTML = "";
      },
      destroy() {
        clearTimeout(hideT);
        el.remove();
      }
    };
  }

  // ---------- fake call ----------
  let activeCall = null;
  function fakeCall(o) {
    if (activeCall) activeCall.cancel();
    const name = (o && o.name ? String(o.name).trim().slice(0, 24) : "") || "Mom";
    const delay = Math.max(0, Number(o && o.delaySec) || 0);
    let overlay = null;
    let ringT = null;
    let tickT = null;
    let startT = null;

    function close() {
      clearTimeout(startT);
      clearInterval(ringT);
      clearInterval(tickT);
      if (overlay) overlay.remove();
      overlay = null;
      if (activeCall === ctl) activeCall = null;
    }
    function show() {
      overlay = document.createElement("div");
      overlay.className = "fc-back";
      overlay.setAttribute("role", "dialog");
      overlay.setAttribute("aria-label", "Incoming call from " + name);
      overlay.innerHTML =
        "<div><div class='who-av ring-pulse'>" + U.esc(name.charAt(0).toUpperCase()) + "</div><h2>" + U.esc(name) + "</h2><p id='fc-sub'>Mobile · Incoming call</p></div>" +
        "<div><div class='fc-btns' id='fc-btns'><button class='dec' id='fc-dec'><svg viewBox='0 0 24 24'><path d='M3 14c5-4 13-4 18 0l-2.4 2.8-3-1.6v-2.4a11 11 0 0 0-7.2 0v2.4l-3 1.6z'/></svg></button>" +
        "<button class='acc' id='fc-acc'><svg viewBox='0 0 24 24'><path d='M5 4h4l2 5-2.5 1.5a11 11 0 0 0 5 5L15 13l5 2v4a2 2 0 0 1-2 2A16 16 0 0 1 3 6a2 2 0 0 1 2-2z'/></svg></button></div>" +
        "<p class='fc-foot'>A pretend call from Rida. It needs no signal and no one is dialled.</p></div>";
      U.overlayHost().appendChild(overlay);
      sounds.ring();
      ringT = setInterval(sounds.ring, 2600);
      overlay.querySelector("#fc-dec").addEventListener("click", close);
      overlay.querySelector("#fc-acc").addEventListener("click", () => {
        clearInterval(ringT);
        const t0 = Date.now();
        overlay.querySelector(".who-av").classList.remove("ring-pulse");
        overlay.querySelector("#fc-btns").innerHTML = "<button class='dec' id='fc-end'><svg viewBox='0 0 24 24'><path d='M3 14c5-4 13-4 18 0l-2.4 2.8-3-1.6v-2.4a11 11 0 0 0-7.2 0v2.4l-3 1.6z'/></svg></button>";
        overlay.querySelector("#fc-end").addEventListener("click", close);
        const sub = overlay.querySelector("#fc-sub");
        const tick = () => {
          const s = Math.floor((Date.now() - t0) / 1000);
          sub.textContent = String(Math.floor(s / 60)).padStart(2, "0") + ":" + String(s % 60).padStart(2, "0");
        };
        tick();
        tickT = setInterval(tick, 500);
      });
      overlay.querySelector("#fc-acc").focus();
    }
    const ctl = { cancel: close };
    activeCall = ctl;
    if (delay) startT = setTimeout(show, delay * 1000);
    else show();
    return ctl;
  }

  // ---------- SOS ----------
  // One tap. In this test build SOS shares your live trip at once (no hold, no
  // second step). o: { role, name, getPos() -> [lat,lng]|null, getTrip() -> trip|null, makeTrip() -> trip }
  function openSOS(o) {
    const back = document.createElement("div");
    back.className = "sos-back";
    back.setAttribute("role", "dialog");
    back.setAttribute("aria-modal", "true");
    back.setAttribute("aria-label", "SOS");
    const sheet = document.createElement("div");
    sheet.className = "sos-sheet";
    back.appendChild(sheet);
    U.overlayHost().appendChild(back);
    let raf = null;
    let holdStart = 0;
    let timers = [];
    let recT = null;
    let done = false;

    function closeAll() {
      cancelAnimationFrame(raf);
      timers.forEach(clearTimeout);
      clearInterval(recT);
      back.remove();
      document.removeEventListener("keydown", onKey);
    }
    const onKey = (e) => {
      if (e.key === "Escape" && !done) closeAll();
    };
    document.addEventListener("keydown", onKey);
    back.addEventListener("click", (e) => {
      if (e.target === back && !done) closeAll();
    });

    function activate() {
      if (done) return;
      done = true;
      cancelAnimationFrame(raf);
      sounds.sos();
      const pos = o.getPos ? o.getPos() : null;
      let trip = o.getTrip ? o.getTrip() : null;
      if (!trip && o.makeTrip) trip = o.makeTrip();
      if (trip) Trips.update(trip.id, { status: "sos", pos: pos || trip.pos });
      let sosRec = null;
      const Store = window.RidaStore;
      if (Store && Store.sendSos) {
        Store.sendSos({ lat: pos ? pos[0] : null, lng: pos ? pos[1] : null, tripId: trip ? trip.id : null, who: o.name || null }).then((rec) => {
          sosRec = rec;
          const line = sheet.querySelector("#sos-sent");
          if (line) line.textContent = rec.delivery === "sent" ? "Sent to the Rida server. The police test console can see it." : rec.delivery === "failed" ? "Couldn't reach the server, so this SOS stayed on this device." : "Saved in this demo, on this device only.";
        });
      }
      const names = Contacts.all();
      const who = names.length ? names.join(", ") : "your trusted contacts";
      const link = trip ? Trips.link(trip.id) : "";
      sheet.innerHTML =
        '<h2 style="color:#a32a2f">SOS sent (test)</h2>' +
        '<p id="sos-sent" class="sos-sent">Sending…</p>' +
        "<p>Stay calm. Here is what the real app would be doing right now.</p>" +
        '<ul class="sos-steps">' +
        '<li data-i="0"><span class="tick">✓</span><span><b>Calling Dial 112</b><small>Simulated: no call is placed.</small></span></li>' +
        '<li data-i="1"><span class="tick">✓</span><span><b>Texting ' + U.esc(who) + '</b><small>With a link that shows your live trip in any browser.</small></span></li>' +
        '<li data-i="2"><span class="tick">✓</span><span><b>Saving audio as evidence</b><small id="rec-time">Simulated: your microphone is never used.</small><div class="wave" aria-hidden="true">' +
        "<i></i><i></i><i></i><i></i><i></i><i></i><i></i><i></i><i></i><i></i><i></i><i></i></div></span></li>" +
        '<li data-i="3"><span class="tick">✓</span><span><b>Sharing your live location</b><small>Updates every few seconds until you end SOS.</small></span></li>' +
        '<li data-i="4"><span class="tick">✓</span><span><b>No internet? Sends an SMS instead</b><small>An SMS with your last known spot goes to your contacts and 112.</small></span></li>' +
        "</ul>" +
        (link
          ? '<div class="linkbox"><code>' + U.esc(link) + '</code><button class="btn btn-small btn-quiet" id="sos-copy">Copy</button></div>' +
            '<p class="fine" style="font-size:12.5px">Open it in a new tab to see what a contact would see.</p>'
          : "") +
        '<div class="sos-actions">' +
        (link ? '<a class="btn btn-quiet" id="sos-open" href="' + U.esc(link) + '" target="_blank" rel="noopener">See what contacts see</a>' : "") +
        '<a class="btn btn-danger" href="tel:112">Call 112</a>' +
        '<button class="btn btn-quiet" id="sos-fake2">Fake call</button>' +
        '<button class="btn btn-safe" id="sos-safe">I\'m safe, end SOS</button></div>' +
        '<p class="fine" style="font-size:12.5px">In the real app, ending SOS asks for your PIN so no one else can switch it off.</p>';
      const items = Array.from(sheet.querySelectorAll(".sos-steps li"));
      items.forEach((li, i) => timers.push(setTimeout(() => li.classList.add("on"), 250 + i * 650)));
      const t0 = Date.now();
      timers.push(
        setTimeout(() => {
          const rt = sheet.querySelector("#rec-time");
          recT = setInterval(() => {
            const s = Math.floor((Date.now() - t0) / 1000);
            if (rt) rt.textContent = "Recording " + String(Math.floor(s / 60)).padStart(2, "0") + ":" + String(s % 60).padStart(2, "0") + " (simulated, microphone not used)";
          }, 500);
        }, 250 + 2 * 650)
      );
      const copy = sheet.querySelector("#sos-copy");
      if (copy)
        copy.addEventListener("click", () => {
          try {
            navigator.clipboard.writeText(link);
            U.toast("Link copied.", "ok");
          } catch (e) {
            U.toast("Select the link and copy it.", "warn");
          }
        });
      sheet.querySelector("#sos-fake2").addEventListener("click", () => {
        fakeCall({ name: "Mom", delaySec: 3 });
        U.toast("A fake call will ring in 3 seconds.", "ok");
      });
      sheet.querySelector("#sos-safe").addEventListener("click", () => {
        if (trip) Trips.end(trip.id, "safe");
        if (sosRec && Store && Store.updateSos) Store.updateSos(sosRec.id, { status: "resolved" });
        sounds.ok();
        closeAll();
        U.toast("SOS ended. Your contacts would be told you are safe.", "ok");
      });
    }

    activate();
    return { close: closeAll };
  }

  // ---------- the page a trusted contact opens: #/trip/<id> ----------
  const STATUS = {
    live: { label: "On the way", cls: "sp-live" },
    safe: { label: "Reached safely", cls: "sp-safe" },
    sos: { label: "SOS: needs help", cls: "sp-sos" }
  };

  function mountTrip(root, o) {
    const id = o.id;
    root.innerHTML =
      '<div class="trip"><header class="trip-top"><span style="display:flex;align-items:center;gap:9px">' + LOGO +
      '<span class="wordmark">Rida</span></span><span class="fine" style="font-size:13px;color:var(--f-mute)">Trip link (prototype)</span></header>' +
      '<div class="trip-map"><div class="map" id="t-map"></div><div class="trip-card" id="t-card"></div></div></div>';
    const card = U.$("#t-card", root);
    const map = RM.createMap(U.$("#t-map", root), { theme: "light" });
    const g = L.layerGroup().addTo(map);
    let marker = null;
    let fitted = false;
    let lastSig = "";
    let remote = null;
    let remoteTried = false;

    // A trip made on another phone is fetched from the Rida server.
    async function pull() {
      const Api = window.RidaApi;
      if (!Api || !Api.configured) return;
      try {
        if (!Api.online) await Api.connect(9000);
        if (!Api.online) return;
        const j = await Api.get("/trips/" + encodeURIComponent(id));
        remote = j.trip;
      } catch (e) {
        if (e.status === 404) remote = null;
      }
      remoteTried = true;
      draw();
    }

    function draw() {
      const t = Trips.get(id) || remote;
      if (!t) {
        g.clearLayers();
        lastSig = "";
        const Api = window.RidaApi;
        card.innerHTML =
          "<h1>This trip link isn't active</h1>" +
          (Api && Api.configured
            ? "<p class='fine'>" + (remoteTried ? "The server doesn't have this trip. It may have ended, or the link is wrong." : "Looking for this trip on the server…") + "</p>"
            : "<p class='fine'>This link was made in demo mode, where a trip stays on the phone that started it, so it only opens there.</p>") +
          '<a class="btn btn-lamp" href="#/">Back to Rida</a>';
        return;
      }
      const sig = [t.updatedAt, t.status].join("|");
      if (sig === lastSig) return;
      lastSig = sig;
      const st = STATUS[t.status] || STATUS.live;
      const ago = Math.max(0, Math.round((Date.now() - t.updatedAt) / 1000));
      card.innerHTML =
        '<span class="status-pill ' + st.cls + '" style="justify-self:start"><i></i>' + U.esc(st.label) + "</span>" +
        "<h1>" + U.esc(t.who) + (t.status === "safe" ? " got there safely" : t.status === "sos" ? " pressed SOS" : " is on a trip") + "</h1>" +
        (t.label ? "<p class='fine' style='font-size:14px'>" + U.esc(t.label) + "</p>" : "") +
        '<div class="bar" aria-label="Trip progress"><span style="width:' + Math.round((t.progress || 0) * 100) + '%"></span></div>' +
        "<p class='fine'>Last update " + (ago < 5 ? "just now" : ago + " seconds ago") + " · started " + new Date(t.startedAt).toLocaleTimeString("en-IN", { hour: "2-digit", minute: "2-digit" }) + "</p>" +
        (t.status === "sos" ? "<p style='color:#a32a2f;font-weight:700'>In the real app you could call " + U.esc(t.who) + " or Dial 112 from here.</p>" : "") +
        "<p class='fine'>Test build: no one is called or texted. This page just shows the trip.</p>";
      g.clearLayers();
      if (t.route && t.route.length > 1) L.polyline(t.route, { color: "#9a93b8", weight: 5, opacity: 0.7, dashArray: "2 9", lineCap: "round" }).addTo(g);
      if (t.trail && t.trail.length > 1) L.polyline(t.trail, { color: "#5a4bd8", weight: 6, opacity: 0.95 }).addTo(g);
      if (t.route && t.route.length > 1) {
        L.marker(t.route[0], { icon: RM.pinIcon("from", "A"), keyboard: false }).addTo(g);
        L.marker(t.route[t.route.length - 1], { icon: RM.pinIcon("to", "B"), keyboard: false }).addTo(g);
      }
      if (t.pos) {
        const cls = t.status === "sos" ? " alert" : "";
        marker = L.marker(t.pos, {
          icon: L.divIcon({ className: "rida-pin rida-pin-me" + cls, html: "<span></span>", iconSize: [26, 26], iconAnchor: [13, 13] }),
          keyboard: false,
          zIndexOffset: 1000
        }).addTo(g);
        if (!fitted) {
          const pts = (t.route && t.route.length ? t.route : []).concat([t.pos]);
          map.fitBounds(L.latLngBounds(pts).pad(0.3), { maxZoom: 17 });
          fitted = true;
        } else if (!map.getBounds().contains(t.pos)) map.panTo(t.pos);
      }
    }
    draw();
    pull();
    const timer = setInterval(draw, 1200);
    const pullTimer = setInterval(() => {
      if (!Trips.get(id) || (window.RidaApi && window.RidaApi.online)) pull();
    }, 3000);
    const onStore = (e) => {
      if (e.key === TRIPS_KEY) draw();
    };
    window.addEventListener("storage", onStore);
    setTimeout(() => map.invalidateSize(), 50);
    return {
      destroy() {
        clearInterval(timer);
        clearInterval(pullTimer);
        window.removeEventListener("storage", onStore);
        RM.removeMap(map);
      }
    };
  }

  window.RidaSafety = { ICONS, LOGO, AHEAD_STEPS, Contacts, Trips, createWatcher, createHud, alertText, fakeCall, openSOS, mountTrip, sounds, FINE, bearingDeg };
})();
