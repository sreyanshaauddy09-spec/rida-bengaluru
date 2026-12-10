/*
 * Rida: "Start" navigation, like a maps app.
 * Zooms in on you, follows you along the chosen route, shows the next turn,
 * the distance and time left, and warns you before risky stretches.
 *
 * Where your position comes from:
 *   - Live GPS, when you are at (or within 250 m of) the start of the route.
 *   - Otherwise a simulated walk along the route, so the whole thing can be
 *     tried from a desk. It says so on screen.
 */
(function () {
  "use strict";
  const U = window.RidaUtil;
  const Geo = window.RidaGeocode;
  const RM = window.RidaMap;
  const Safety = window.RidaSafety;

  const ARROWS = {
    straight: '<path d="M12 20V6M6 11l6-6 6 6" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"/>',
    left: '<path d="M18 20v-6a4 4 0 0 0-4-4H6M10 5 5 10l5 5" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"/>',
    right: '<path d="M6 20v-6a4 4 0 0 1 4-4h8M14 5l5 5-5 5" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"/>',
    slightleft: '<path d="M15 20v-5L8 8M8 14V8h6" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"/>',
    slightright: '<path d="M9 20v-5l7-7M16 14V8h-6" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"/>',
    uturn: '<path d="M8 20V9a4 4 0 0 1 8 0v4M12 10l4 4 4-4" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"/>',
    arrive: '<path d="M12 21s7-5.6 7-11a7 7 0 1 0-14 0c0 5.4 7 11 7 11z" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linejoin="round"/><circle cx="12" cy="10" r="2.6" fill="currentColor"/>'
  };
  const arrow = (t) => '<svg viewBox="0 0 24 24" width="30" height="30" aria-hidden="true">' + (ARROWS[t] || ARROWS.straight) + "</svg>";

  const COMPASS = ["north", "north-east", "east", "south-east", "south", "south-west", "west", "north-west"];
  const compass = (deg) => COMPASS[Math.round(((deg % 360) + 360) % 360 / 45) % 8];

  function bearing(a, b) {
    return Safety.bearingDeg(a, b);
  }
  function angDiff(a, b) {
    return ((b - a + 540) % 360) - 180;
  }

  // Cumulative distance along the route for every vertex.
  function prepare(route) {
    const cum = [0];
    for (let i = 1; i < route.length; i++) cum.push(cum[i - 1] + U.distM(route[i - 1][0], route[i - 1][1], route[i][0], route[i][1]));
    return { cum, total: cum[cum.length - 1] };
  }

  // Turns worked out from the shape of the line: wherever the direction of
  // travel changes by 35 degrees or more over about 20 m.
  function maneuvers(route, cum, total, destName) {
    const out = [];
    const bearAt = (i, back) => {
      // Direction over the stretch of about 20 m before or after vertex i.
      let j = i;
      const target = cum[i] + (back ? -22 : 22);
      while (j > 0 && j < route.length - 1 && (back ? cum[j] > target : cum[j] < target)) j += back ? -1 : 1;
      if (j === i) j = Math.max(0, Math.min(route.length - 1, i + (back ? -1 : 1)));
      return back ? bearing(route[j], route[i]) : bearing(route[i], route[j]);
    };
    const first = route.find((p, i) => i > 0 && U.distM(route[0][0], route[0][1], p[0], p[1]) > 8) || route[route.length - 1];
    out.push({ at: 0, type: "straight", text: "Head " + compass(bearing(route[0], first)) });
    for (let i = 1; i < route.length - 1; i++) {
      if (cum[i] < 12 || total - cum[i] < 12) continue;
      const turn = angDiff(bearAt(i, true), bearAt(i, false));
      const a = Math.abs(turn);
      if (a < 35) continue;
      const last = out[out.length - 1];
      if (last && cum[i] - last.at < 18) continue;
      let type = turn > 0 ? "right" : "left";
      let text = turn > 0 ? "Turn right" : "Turn left";
      if (a < 60) {
        type = turn > 0 ? "slightright" : "slightleft";
        text = turn > 0 ? "Bear right" : "Bear left";
      } else if (a > 150) {
        type = "uturn";
        text = "Make a U-turn";
      } else if (a > 120) text = turn > 0 ? "Sharp right" : "Sharp left";
      out.push({ at: cum[i], type, text });
    }
    out.push({ at: total, type: "arrive", text: destName ? "Arrive at " + destName : "You have arrived" });
    return out;
  }

  // The closest point on the route to a position: distance along it and how
  // far off it is.
  function snap(route, cum, pos, fromIdx) {
    let best = { off: Infinity, s: 0, i: 0 };
    const lo = Math.max(0, (fromIdx || 0) - 3);
    for (let i = lo; i < route.length - 1; i++) {
      const a = route[i];
      const b = route[i + 1];
      // flat-earth projection, fine over a block
      const k = Math.cos((a[0] * Math.PI) / 180);
      const bx = (b[1] - a[1]) * k * 111320, by = (b[0] - a[0]) * 110540;
      const px = (pos[1] - a[1]) * k * 111320, py = (pos[0] - a[0]) * 110540;
      const len2 = bx * bx + by * by;
      let t = len2 > 0 ? (px * bx + py * by) / len2 : 0;
      t = Math.max(0, Math.min(1, t));
      const dx = px - t * bx, dy = py - t * by;
      const off = Math.hypot(dx, dy);
      if (off < best.off) best = { off, s: cum[i] + t * (cum[i + 1] - cum[i]), i };
      // Don't scan the whole route once we are clearly past the closest bit.
      if (best.off < 25 && cum[i] > best.s + 400) break;
    }
    return best;
  }

  function fmtDist(m) {
    if (m < 950) return Math.max(10, Math.round(m / 10) * 10) + " m";
    return (m / 1000).toFixed(m < 9950 ? 1 : 0) + " km";
  }
  function fmtClock(ms) {
    return new Date(ms).toLocaleTimeString("en-IN", { hour: "numeric", minute: "2-digit" }).toLowerCase();
  }

  function create(ctx) {
    const { map, host } = ctx;
    const layer = L.layerGroup().addTo(map);
    let run = null;

    function ui() {
      const top = document.createElement("div");
      top.className = "nav-top";
      top.setAttribute("role", "status");
      top.setAttribute("aria-live", "polite");
      const bottom = document.createElement("div");
      bottom.className = "nav-bottom";
      const recenter = document.createElement("button");
      recenter.className = "nav-recenter";
      recenter.type = "button";
      recenter.hidden = true;
      recenter.textContent = "Re-centre";
      host.appendChild(top);
      host.appendChild(bottom);
      host.appendChild(recenter);
      return { top, bottom, recenter };
    }

    function meIcon(deg, cls) {
      return L.divIcon({
        className: "nav-me " + (cls || ""),
        html: '<span class="nav-me-halo"></span><span class="nav-me-dot"><svg viewBox="0 0 24 24" width="26" height="26" style="transform:rotate(' + Math.round(deg) + 'deg)"><path d="M12 3l6.5 16L12 15.5 5.5 19z" fill="#fff"/></svg></span>',
        iconSize: [44, 44],
        iconAnchor: [22, 22]
      });
    }

    async function start(route, o) {
      stop(true);
      if (!route || route.length < 2) return;
      const opt = o || {};
      const { cum, total } = prepare(route);
      const dur = opt.durationS || Math.max(60, total / 1.3);
      const mans = maneuvers(route, cum, total, opt.destName);
      const els = ui();
      const r = {
        route, cum, total, dur, mans, els,
        s: 0, idx: 0, following: true, heading: bearing(route[0], route[Math.min(3, route.length - 1)]),
        lastPos: route[0], mode: "sim", watchId: null, timer: null, lastShare: 0, arrived: false, off: 0,
        wake: null, opt, startedAt: Date.now()
      };
      run = r;
      ctx.onStart && ctx.onStart();

      // Route drawn big, with the part already walked greyed out.
      r.done = L.polyline([route[0]], { color: "#b9b4d6", weight: 9, opacity: 0.95, interactive: false, lineCap: "round" }).addTo(layer);
      r.glow = L.polyline(route, { color: "#5a4bd8", weight: 18, opacity: 0.2, interactive: false }).addTo(layer);
      r.line = L.polyline(route, { color: "#5a4bd8", weight: 8, opacity: 1, interactive: false, lineCap: "round" }).addTo(layer);
      r.done.bringToFront();
      const end = route[route.length - 1];
      r.dest = L.marker(end, { icon: RM.pinIcon("to", "B"), keyboard: false, interactive: false }).addTo(layer);
      r.me = L.marker(route[0], { icon: meIcon(r.heading), keyboard: false, interactive: false, zIndexOffset: 2000 }).addTo(layer);

      // Choose where the position comes from.
      let fix = null;
      if (!opt.forceSim && navigator.geolocation) {
        try {
          fix = await Promise.race([Geo.locate(), new Promise((res) => setTimeout(() => res(null), 4500))]);
        } catch (e) {
          fix = null;
        }
        if (run !== r) return; // stopped while waiting
      }
      const near = fix && U.distM(fix.lat, fix.lng, route[0][0], route[0][1]) <= 250;
      r.mode = near ? "live" : "sim";
      r.reason = opt.forceSim ? "Playing the route without moving, so you can see how Start works." : near ? "" : fix ? "You're not at the start of this route, so this is a simulated walk." : "Couldn't get your location, so this is a simulated walk.";
      paintBottom();
      paintTop();

      // Zoom in on the start, the way maps apps do.
      const pad = ctx.padding ? ctx.padding() : { bottom: 120 };
      const startPos = r.mode === "live" ? [fix.lat, fix.lng] : route[0];
      map.setView(startPos, 18, { animate: true, duration: 0.7 });
      setTimeout(() => follow(startPos, true), 780);

      map.on("dragstart", onDrag);
      els.recenter.addEventListener("click", () => {
        r.following = true;
        els.recenter.hidden = true;
        follow(r.lastPos, true);
      });
      try {
        if (navigator.wakeLock) navigator.wakeLock.request("screen").then((l) => (r.wake = l), () => {});
      } catch (e) {
        /* optional */
      }

      if (r.mode === "live") {
        r.watchId = navigator.geolocation.watchPosition(
          (p) => onPos([p.coords.latitude, p.coords.longitude], p.coords.heading, p.coords.accuracy),
          () => {
            if (run === r && !r.warnedGps) {
              r.warnedGps = true;
              U.toast("Lost your GPS signal for a moment.", "warn");
            }
          },
          { enableHighAccuracy: true, maximumAge: 1000, timeout: 20000 }
        );
        onPos([fix.lat, fix.lng], null, fix.accuracy);
      } else {
        // About 40 s for the whole route however long it is; short routes
        // go at walking pace x 8 at the quickest.
        const demoMs = Math.min(70000, Math.max(30000, total * 14));
        const TICK = 120;
        r.timer = setInterval(() => {
          r.sim = Math.min(total, (r.sim || 0) + (total * TICK) / demoMs);
          const f = total ? r.sim / total : 1;
          onPos(U.pointAlong(route, f), null, 5);
        }, TICK);
      }
    }

    function onDrag() {
      if (!run) return;
      run.following = false;
      run.els.recenter.hidden = false;
    }

    function follow(pos, force) {
      if (!run || (!run.following && !force)) return;
      // Keep the person in the lower third of the visible map, with the road ahead above.
      const size = map.getSize();
      const pad = ctx.padding ? ctx.padding() : { bottom: 120 };
      const targetY = (size.y - pad.bottom) * 0.62 + (pad.top || 0) * 0.2;
      const pt = map.latLngToContainerPoint(pos);
      const delta = pt.subtract(L.point(size.x / 2, targetY));
      if (Math.abs(delta.x) + Math.abs(delta.y) < 6 && !force) return;
      map.panBy(delta, { animate: true, duration: 0.45, easeLinearity: 0.5, noMoveStart: true });
    }

    function onPos(pos, gpsHeading, accuracy) {
      const r = run;
      if (!r || r.arrived) return;
      const sn = snap(r.route, r.cum, pos, r.idx);
      // On the route (within 60 m) we show the snapped position; off it, the real one.
      const onRoute = sn.off <= 60;
      const shown = onRoute ? U.pointAlong(r.route, r.total ? sn.s / r.total : 0) : pos;
      if (onRoute) {
        r.s = Math.max(r.s, sn.s);
        r.idx = sn.i;
      }
      r.off = sn.off;
      // Heading: from the GPS, else from our own movement, else the road.
      let deg = r.heading;
      if (gpsHeading != null && isFinite(gpsHeading)) deg = gpsHeading;
      else if (U.distM(r.lastPos[0], r.lastPos[1], shown[0], shown[1]) > 2.5) deg = bearing(r.lastPos, shown);
      r.heading = deg;
      r.lastPos = shown;
      r.me.setLatLng(shown);
      r.me.setIcon(meIcon(deg, r.off > 60 ? "off" : ""));
      r.done.setLatLngs(r.route.slice(0, r.idx + 1).concat([shown]));
      follow(shown);

      // Risk watcher: same warnings as the "area alerts".
      if (ctx.watcher) {
        const aheadPts = Safety.AHEAD_STEPS.filter((d) => r.s + d <= r.total).map((d) => ({ m: d, p: U.pointAlong(r.route, Math.min(1, (r.s + d) / r.total)) }));
        ctx.watcher.update(shown, { aheadPts });
      }
      if (ctx.onProgress && Date.now() - r.lastShare > 600) {
        r.lastShare = Date.now();
        ctx.onProgress(shown, r.total ? r.s / r.total : 1);
      }
      paintTop();
      paintBottom();
      const left = r.total - r.s;
      if (left < 25 || (r.mode === "sim" && r.sim >= r.total)) arrive();
    }

    function nextMan() {
      const r = run;
      for (let i = 0; i < r.mans.length; i++) if (r.mans[i].at > r.s + 6 || i === r.mans.length - 1) return { m: r.mans[i], i };
      return { m: r.mans[r.mans.length - 1], i: r.mans.length - 1 };
    }

    function paintTop() {
      const r = run;
      if (!r) return;
      if (r.arrived) return;
      if (r.off > 60) {
        r.els.top.className = "nav-top off";
        r.els.top.innerHTML =
          '<span class="nav-ic">' + arrow("uturn") + "</span>" +
          '<span class="nav-tx"><strong>You\'re off the route</strong><small>About ' + fmtDist(r.off) + " away</small></span>" +
          '<button type="button" class="btn btn-small btn-lamp" data-act="reroute">Find a new route</button>';
        r.els.top.querySelector("[data-act]").onclick = () => {
          const pos = r.lastPos;
          stop();
          ctx.onReroute && ctx.onReroute(pos);
        };
        return;
      }
      const { m, i } = nextMan();
      const d = Math.max(0, m.at - r.s);
      const then = r.mans[i + 1];
      r.els.top.className = "nav-top" + (m.type === "arrive" ? " arrive" : "");
      r.els.top.innerHTML =
        '<span class="nav-ic">' + arrow(m.type) + "</span>" +
        '<span class="nav-tx"><strong>' + (m.type === "straight" && i === 0 ? m.text : m.type === "arrive" ? (d < 40 ? "Arriving" : "Go straight") : d < 25 ? m.text + " now" : "In " + fmtDist(d)) + "</strong>" +
        "<small>" + (m.type === "arrive" ? U.esc(m.text) + " in " + fmtDist(d) : m.type === "straight" && i === 0 ? "then " + (r.mans[1] ? U.esc(r.mans[1].text.toLowerCase()) + " in " + fmtDist(Math.max(0, r.mans[1].at)) : "continue") : U.esc(m.text) + (then && then.type !== "arrive" ? " · then in " + fmtDist(Math.max(0, then.at - m.at)) : "")) + "</small></span>";
    }

    function paintBottom() {
      const r = run;
      if (!r || r.arrived) return;
      const left = Math.max(0, r.total - r.s);
      const sec = Math.round((r.dur * left) / Math.max(1, r.total));
      const mins = Math.max(1, Math.round(sec / 60));
      r.els.bottom.innerHTML =
        '<div class="nav-stats"><strong>' + mins + " min</strong><span>" + fmtDist(left) + " · arrive " + fmtClock(Date.now() + sec * 1000) + "</span></div>" +
        '<span class="nav-mode ' + r.mode + '">' + (r.mode === "live" ? "Live GPS" : r.opt.forceSim ? "Preview" : "Simulated") + "</span>" +
        '<button type="button" class="btn btn-danger btn-small" data-act="end">End</button>' +
        (r.reason ? '<p class="nav-note">' + U.esc(r.reason) + "</p>" : "");
      r.els.bottom.querySelector('[data-act="end"]').onclick = () => stop();
    }

    function arrive() {
      const r = run;
      if (!r || r.arrived) return;
      r.arrived = true;
      clearInterval(r.timer);
      if (r.watchId != null) navigator.geolocation.clearWatch(r.watchId);
      Safety.sounds.ok && Safety.sounds.ok();
      r.els.top.className = "nav-top arrive";
      r.els.top.innerHTML = '<span class="nav-ic">' + arrow("arrive") + '</span><span class="nav-tx"><strong>You have arrived</strong><small>' + U.esc(r.opt.destName || "Destination") + "</small></span>";
      r.els.bottom.innerHTML =
        '<div class="nav-stats"><strong>Arrived</strong><span>' + fmtDist(r.total) + " in " + Math.max(1, Math.round((Date.now() - r.startedAt) / 60000)) + " min</span></div>" +
        (ctx.hasTrip && ctx.hasTrip() ? '<button type="button" class="btn btn-safe btn-small" data-act="safe">I reached safely</button>' : "") +
        '<button type="button" class="btn btn-lamp btn-small" data-act="done">Done</button>';
      const safe = r.els.bottom.querySelector('[data-act="safe"]');
      if (safe)
        safe.onclick = () => {
          ctx.onArrived && ctx.onArrived();
          safe.remove();
          U.toast("Your contacts can see that you reached safely.", "ok");
        };
      r.els.bottom.querySelector('[data-act="done"]').onclick = () => stop();
    }

    function stop(silent) {
      const r = run;
      if (!r) return;
      run = null;
      clearInterval(r.timer);
      if (r.watchId != null) navigator.geolocation.clearWatch(r.watchId);
      map.off("dragstart", onDrag);
      try {
        if (r.wake) r.wake.release();
      } catch (e) {
        /* ignore */
      }
      layer.clearLayers();
      r.els.top.remove();
      r.els.bottom.remove();
      r.els.recenter.remove();
      if (ctx.watcher) ctx.watcher.reset();
      if (!silent) ctx.onStop && ctx.onStop(r.arrived);
    }

    return {
      start,
      stop,
      get active() {
        return !!run;
      },
      destroy() {
        stop(true);
        map.removeLayer(layer);
      }
    };
  }

  window.RidaNav = { create, maneuvers, prepare, snap };
})();
