/*
 * Rida: full-screen "where to?" search.
 * Opens over the app with two boxes (start and destination), the way maps
 * apps do. Matches on the device show as you type; online ones fill in a
 * moment later. Nothing is hidden by the phone keyboard because the list is
 * at the top of the screen.
 *
 *   RidaPlaceSearch.open(host, {
 *     kind: "from" | "to",           // which box starts active
 *     from, to,                      // { name, lat, lng } | null
 *     samples: [...],                // sample trips shown when the boxes are empty
 *     locate(kind) -> Promise<place|null>,  // "Your location"
 *     onPick(kind, place), onPickOnMap(kind), onSample(i), onSwap(), onClose()
 *   })
 */
(function () {
  "use strict";
  const U = window.RidaUtil;
  const Geo = window.RidaGeocode;

  const IC = {
    back: '<svg viewBox="0 0 24 24" width="22" height="22" aria-hidden="true"><path d="M15 5l-7 7 7 7" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"/></svg>',
    pin: '<svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true"><path d="M12 21s7-5.6 7-11a7 7 0 1 0-14 0c0 5.4 7 11 7 11z" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round"/><circle cx="12" cy="10" r="2.5" fill="none" stroke="currentColor" stroke-width="2"/></svg>',
    gps: '<svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true"><circle cx="12" cy="12" r="3.2" fill="none" stroke="currentColor" stroke-width="2"/><path d="M12 2v3M12 19v3M2 12h3M19 12h3" stroke="currentColor" stroke-width="2" stroke-linecap="round"/><circle cx="12" cy="12" r="7.5" fill="none" stroke="currentColor" stroke-width="2"/></svg>',
    map: '<svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true"><path d="M3 6l6-2 6 2 6-2v14l-6 2-6-2-6 2zM9 4v14M15 6v14" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round"/></svg>',
    clock: '<svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true"><circle cx="12" cy="12" r="8.5" fill="none" stroke="currentColor" stroke-width="2"/><path d="M12 7.5V12l3 2" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg>',
    swap: '<svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true"><path d="M8 4v14m0 0-3-3m3 3 3-3M16 20V6m0 0-3 3m3-3 3 3" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>',
    route: '<svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true"><circle cx="6" cy="18" r="2.4" fill="none" stroke="currentColor" stroke-width="2"/><circle cx="18" cy="6" r="2.4" fill="none" stroke="currentColor" stroke-width="2"/><path d="M8.2 16.8C13 14 9 10 15.8 7.2" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg>'
  };

  function open(host, o) {
    const state = {
      kind: o.kind === "from" ? "from" : "to",
      from: o.from || null,
      to: o.to || null,
      rows: [],
      active: -1,
      loading: false,
      offline: false,
      handle: null,
      timer: null,
      busy: null
    };
    const el = document.createElement("div");
    el.className = "ps";
    el.setAttribute("role", "dialog");
    el.setAttribute("aria-modal", "true");
    el.setAttribute("aria-label", "Search for a place");
    el.innerHTML =
      '<header class="ps-top">' +
      '<button type="button" class="ps-back" aria-label="Close search">' + IC.back + "</button>" +
      '<div class="ps-fields">' +
      '<label class="ps-field" data-kind="from"><span class="dot dot-from"></span><input id="ps-from" class="ps-input" type="text" inputmode="search" enterkeyhint="search" autocomplete="off" autocapitalize="off" spellcheck="false" placeholder="Choose start" aria-label="Starting point"><button type="button" class="ps-x" data-x="from" aria-label="Clear start" hidden>&times;</button></label>' +
      '<label class="ps-field" data-kind="to"><span class="dot dot-to"></span><input id="ps-to" class="ps-input" type="text" inputmode="search" enterkeyhint="search" autocomplete="off" autocapitalize="off" spellcheck="false" placeholder="Where to?" aria-label="Destination"><button type="button" class="ps-x" data-x="to" aria-label="Clear destination" hidden>&times;</button></label>' +
      "</div>" +
      '<button type="button" class="ps-swap" aria-label="Swap start and destination">' + IC.swap + "</button>" +
      "</header>" +
      '<div class="ps-progress" id="ps-progress" hidden></div>' +
      '<ul class="ps-list" id="ps-list" role="listbox" aria-label="Places"></ul>' +
      '<p class="ps-msg" id="ps-msg" role="status" aria-live="polite" hidden></p>';
    host.appendChild(el);
    const inputs = { from: el.querySelector("#ps-from"), to: el.querySelector("#ps-to") };
    const list = el.querySelector("#ps-list");
    const msg = el.querySelector("#ps-msg");
    const bar = el.querySelector("#ps-progress");

    const label = (k) => (state[k] ? state[k].name : "");
    inputs.from.value = label("from");
    inputs.to.value = label("to");

    function showMsg(t, tone) {
      msg.textContent = t || "";
      msg.hidden = !t;
      msg.className = "ps-msg" + (tone ? " " + tone : "");
    }
    function syncX() {
      ["from", "to"].forEach((k) => (el.querySelector('[data-x="' + k + '"]').hidden = !inputs[k].value));
    }

    function defaultRows() {
      const rows = [];
      rows.push({ type: "gps", title: "Your location", sub: state.kind === "from" ? "Use where you are now" : "Go to where you are now" });
      rows.push({ type: "map", title: "Choose on the map", sub: "Tap a spot on the map" });
      Geo.recentPlaces().forEach((p) => rows.push({ type: "place", place: p, recent: true }));
      (o.samples || []).forEach((t, i) => rows.push({ type: "sample", i, title: t.label, sub: "Sample trip, for testing" }));
      return rows;
    }

    function paint() {
      let html = "";
      state.rows.forEach((r, i) => {
        const on = i === state.active;
        let ic = IC.pin;
        let main = "";
        let sub = "";
        let tag = "";
        if (r.type === "gps") {
          ic = IC.gps;
          main = r.title;
          sub = r.sub;
        } else if (r.type === "map") {
          ic = IC.map;
          main = r.title;
          sub = r.sub;
        } else if (r.type === "sample") {
          ic = IC.route;
          main = r.title;
          sub = r.sub;
        } else {
          ic = r.recent ? IC.clock : IC.pin;
          main = r.place.name;
          sub = [r.place.sub, r.place.kind && r.place.kind !== "Area" ? r.place.kind : ""].filter(Boolean).join(" · ");
          if (r.place.inside === false) tag = '<span class="ps-tag" title="Outside the city limits Rida has risk data for">no risk data</span>';
        }
        html +=
          '<li class="ps-row' + (r.type === "gps" || r.type === "map" ? " ps-action" : "") + '" role="option" data-i="' + i + '" aria-selected="' + on + '">' +
          '<span class="ps-ic">' + (r.busy ? '<span class="spinner"></span>' : ic) + "</span>" +
          '<span class="ps-tx"><span class="ps-main">' + U.esc(main) + "</span>" + (sub ? '<span class="ps-sub">' + U.esc(sub) + "</span>" : "") + "</span>" + tag + "</li>";
      });
      list.innerHTML = html;
      bar.hidden = !state.loading;
    }

    function setRows(rows) {
      state.rows = rows;
      state.active = -1;
      paint();
    }

    function onType(kind) {
      state.kind = kind;
      clearTimeout(state.timer);
      if (state.handle) state.handle.cancel();
      syncX();
      const text = inputs[kind].value.trim();
      showMsg("");
      if (!text) {
        state.loading = false;
        return setRows(defaultRows());
      }
      state.timer = setTimeout(() => {
        state.handle = Geo.search(text, (res) => {
          if (inputs[kind].value.trim() !== text) return;
          state.loading = res.loading;
          state.offline = res.offline;
          setRows(res.places.map((p) => ({ type: "place", place: p })));
          if (!res.loading) {
            if (!res.places.length) showMsg(res.offline ? "Online search can't be reached right now. Try an area name like Indiranagar, or choose on the map." : "No match in Bengaluru. Try a nearby landmark, or choose on the map.", "");
            else if (res.offline) showMsg("Online search can't be reached, so only built-in places are shown.", "");
          }
        });
      }, 110);
    }

    function focus(kind) {
      state.kind = kind;
      el.querySelectorAll(".ps-field").forEach((f) => f.classList.toggle("on", f.dataset.kind === kind));
      const inp = inputs[kind];
      inp.focus();
      inp.select();
      if (!inp.value.trim()) setRows(defaultRows());
      else onType(kind);
    }

    function close(reason) {
      clearTimeout(state.timer);
      if (state.handle) state.handle.cancel();
      document.removeEventListener("keydown", onKey);
      if (window.visualViewport) window.visualViewport.removeEventListener("resize", fit);
      el.classList.add("closing");
      setTimeout(() => el.remove(), 120);
      if (o.onClose) o.onClose(reason);
    }

    // After a choice: go on to the other box, or finish when both are set.
    function next(kind, place) {
      state[kind] = place;
      inputs[kind].value = place.name;
      syncX();
      const other = kind === "from" ? "to" : "from";
      if (state[other]) return close("done");
      focus(other);
    }

    async function choose(row) {
      if (!row) return;
      const kind = state.kind;
      if (row.type === "map") {
        close("map");
        return o.onPickOnMap(kind);
      }
      if (row.type === "sample") {
        close("sample");
        return o.onSample(row.i);
      }
      if (row.type === "gps") {
        if (state.busy) return;
        state.busy = true;
        row.busy = true;
        paint();
        showMsg("Finding where you are…");
        let place = null;
        try {
          place = await o.locate(kind, (m) => showMsg(m));
        } catch (e) {
          place = null;
        }
        state.busy = false;
        row.busy = false;
        paint();
        if (!place) return showMsg("Couldn't use your location. Search for a place or choose on the map.", "warn");
        showMsg("");
        o.onPick(kind, place);
        return next(kind, place);
      }
      const p = row.place;
      Geo.remember(p);
      o.onPick(kind, p);
      next(kind, p);
    }

    function onKey(e) {
      if (e.key === "Escape") {
        e.stopPropagation();
        close("cancel");
      }
    }
    document.addEventListener("keydown", onKey);

    ["from", "to"].forEach((k) => {
      inputs[k].addEventListener("focus", () => {
        if (state.kind !== k || !state.rows.length) {
          state.kind = k;
          el.querySelectorAll(".ps-field").forEach((f) => f.classList.toggle("on", f.dataset.kind === k));
          if (!inputs[k].value.trim()) setRows(defaultRows());
          else onType(k);
        }
        inputs[k].select();
      });
      inputs[k].addEventListener("input", () => onType(k));
      inputs[k].addEventListener("keydown", (e) => {
        if (e.key === "ArrowDown" || e.key === "ArrowUp") {
          e.preventDefault();
          const n = state.rows.length;
          if (!n) return;
          state.active = e.key === "ArrowDown" ? (state.active + 1) % n : (state.active - 1 + n) % n;
          paint();
        } else if (e.key === "Enter") {
          e.preventDefault();
          const row = state.rows[state.active >= 0 ? state.active : state.rows.findIndex((r) => r.type === "place")];
          if (row) choose(row);
        }
      });
    });
    el.querySelectorAll("[data-x]").forEach((b) =>
      b.addEventListener("click", () => {
        const k = b.dataset.x;
        inputs[k].value = "";
        state[k] = null;
        if (o.onClear) o.onClear(k);
        focus(k);
      })
    );
    el.querySelector(".ps-back").addEventListener("click", () => close("cancel"));
    el.querySelector(".ps-swap").addEventListener("click", () => {
      const f = state.from;
      state.from = state.to;
      state.to = f;
      inputs.from.value = label("from");
      inputs.to.value = label("to");
      syncX();
      if (o.onSwap) o.onSwap();
      if (state.from && state.to) close("done");
    });
    // A tap on a row. mousedown keeps the keyboard up while choosing.
    list.addEventListener("mousedown", (e) => e.preventDefault());
    list.addEventListener("click", (e) => {
      const li = e.target.closest(".ps-row");
      if (li) choose(state.rows[Number(li.dataset.i)]);
    });

    // On a phone the keyboard shrinks the visible area: follow it so the
    // list is never under the keys.
    function fit() {
      if (!window.visualViewport || !window.matchMedia("(max-width: 520px)").matches) return;
      el.style.height = window.visualViewport.height + "px";
    }
    if (window.visualViewport) window.visualViewport.addEventListener("resize", fit);
    fit();

    syncX();
    el.querySelectorAll(".ps-field").forEach((f) => f.classList.toggle("on", f.dataset.kind === state.kind));
    setRows(defaultRows());
    setTimeout(() => {
      inputs[state.kind].focus();
      inputs[state.kind].select();
    }, 40);
    return { close };
  }

  window.RidaPlaceSearch = { open };
})();
