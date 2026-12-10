/*
 * Rida: the bottom sheet of the citizen app.
 * Drag the handle (or the top of the sheet, or pull the content down when it
 * is scrolled to the top) to move it between three heights:
 *   peek  - only the tab bar and a hint of the content, the map is clear
 *   half  - about half the screen
 *   full  - nearly the whole screen
 * It also sets --sheet-h on the app so the buttons on the map stay above it.
 */
(function () {
  "use strict";

  function create(host, sheet, opts) {
    const o = opts || {};
    const grab = sheet.querySelector(".sheet-grab");
    const scroller = sheet.querySelector(".c-body");
    const NAMES = ["peek", "half", "full"];
    let snaps = { peek: 150, half: 360, full: 600 };
    let cur = o.start || "half";
    let height = 0;
    let hidden = false;
    let listeners = [];
    let drag = null;

    function measure() {
      const H = host.clientHeight || 700;
      snaps = {
        peek: Math.min(156, Math.round(H * 0.28)),
        half: Math.round(Math.max(300, Math.min(H * 0.5, H - 200))),
        full: Math.round(H - 58)
      };
    }

    function apply(h, animate) {
      height = Math.max(0, Math.round(h));
      sheet.style.transition = animate ? "height 0.28s cubic-bezier(.2,.8,.2,1)" : "none";
      sheet.style.height = height + "px";
      host.style.setProperty("--sheet-h", (hidden ? 0 : height) + "px");
      listeners.forEach((fn) => fn(height, cur));
    }

    function nearest(h) {
      let best = "half";
      let bd = Infinity;
      NAMES.forEach((n) => {
        const d = Math.abs(snaps[n] - h);
        if (d < bd) {
          bd = d;
          best = n;
        }
      });
      return best;
    }

    function set(name, animate) {
      if (!snaps[name]) name = "half";
      cur = name;
      sheet.dataset.snap = name;
      grab.setAttribute("aria-valuenow", String(NAMES.indexOf(name)));
      apply(snaps[name], animate !== false);
    }

    function onDown(e, fromScroller) {
      if (hidden) return;
      const y = e.touches ? e.touches[0].clientY : e.clientY;
      drag = { y0: y, h0: height, last: y, t0: performance.now(), v: 0, active: !fromScroller, fromScroller };
      if (!fromScroller) {
        sheet.style.transition = "none";
        if (e.pointerId != null && grab.setPointerCapture) {
          try {
            grab.setPointerCapture(e.pointerId);
          } catch (err) {
            /* ignore */
          }
        }
      }
    }

    function onMove(e) {
      if (!drag) return;
      const y = e.touches ? e.touches[0].clientY : e.clientY;
      const dy = y - drag.y0;
      if (!drag.active) {
        // Content drag: only takes over when the sheet should move instead of scroll.
        const up = dy < -6 && cur !== "full";
        const down = dy > 6 && scroller.scrollTop <= 0;
        if (!up && !down) return;
        drag.active = true;
        drag.y0 = y;
        drag.h0 = height;
        sheet.style.transition = "none";
        return;
      }
      if (e.cancelable) e.preventDefault();
      const now = performance.now();
      drag.v = (y - drag.last) / Math.max(1, now - drag.t0 || 1);
      drag.last = y;
      drag.t0 = now;
      const h = Math.max(snaps.peek - 40, Math.min(snaps.full + 8, drag.h0 - (y - drag.y0)));
      apply(h, false);
    }

    function onUp() {
      if (!drag) return;
      const d = drag;
      drag = null;
      if (!d.active) return;
      // Throw it a little in the direction it was moving.
      const projected = height - d.v * 160;
      set(nearest(projected), true);
    }

    grab.addEventListener("pointerdown", (e) => onDown(e, false));
    grab.addEventListener("pointermove", onMove);
    grab.addEventListener("pointerup", onUp);
    grab.addEventListener("pointercancel", onUp);
    // A tap on the handle steps to the next height.
    grab.addEventListener("click", () => {
      if (grab._moved) return;
      const i = NAMES.indexOf(cur);
      set(NAMES[(i + 1) % 3]);
    });
    grab.addEventListener("pointermove", (e) => {
      if (drag && Math.abs((e.clientY || 0) - drag.y0) > 4) grab._moved = true;
    });
    grab.addEventListener("pointerdown", () => (grab._moved = false));
    grab.addEventListener("keydown", (e) => {
      const i = NAMES.indexOf(cur);
      if (e.key === "ArrowUp" && i < 2) {
        e.preventDefault();
        set(NAMES[i + 1]);
      } else if (e.key === "ArrowDown" && i > 0) {
        e.preventDefault();
        set(NAMES[i - 1]);
      }
    });
    // Dragging the content (touch) and mouse dragging on the header area.
    const head = sheet.querySelector(".sheet-head");
    if (head) {
      head.addEventListener("pointerdown", (e) => {
        if (e.target.closest("button, a, input, select, textarea")) return;
        onDown(e, false);
        head.setPointerCapture && e.pointerId != null && head.setPointerCapture(e.pointerId);
      });
      head.addEventListener("pointermove", onMove);
      head.addEventListener("pointerup", onUp);
      head.addEventListener("pointercancel", onUp);
    }
    scroller.addEventListener("touchstart", (e) => onDown(e, true), { passive: true });
    scroller.addEventListener("touchmove", onMove, { passive: false });
    scroller.addEventListener("touchend", onUp);
    scroller.addEventListener("touchcancel", onUp);

    const onResize = () => {
      measure();
      set(cur, false);
    };
    window.addEventListener("resize", onResize);
    let ro = null;
    if (window.ResizeObserver) {
      ro = new ResizeObserver(onResize);
      ro.observe(host);
    }

    measure();
    set(cur, false);

    return {
      set,
      get snap() {
        return cur;
      },
      get height() {
        return hidden ? 0 : height;
      },
      // Move up to at least this height (never down).
      atLeast(name) {
        if (NAMES.indexOf(name) > NAMES.indexOf(cur)) set(name);
      },
      hide(on) {
        hidden = !!on;
        sheet.classList.toggle("is-hidden", hidden);
        host.style.setProperty("--sheet-h", (hidden ? 0 : height) + "px");
        listeners.forEach((fn) => fn(hidden ? 0 : height, cur));
      },
      onChange(fn) {
        listeners.push(fn);
      },
      remeasure: onResize,
      destroy() {
        window.removeEventListener("resize", onResize);
        if (ro) ro.disconnect();
        listeners = [];
      }
    };
  }

  window.RidaSheet = { create };
})();
