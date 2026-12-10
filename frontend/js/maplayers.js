/* Rida: Leaflet map helpers and layers. */
(function () {
  "use strict";
  const C = window.RidaCatalog;
  const U = window.RidaUtil;

  const LEVEL_STYLE = {
    dark: [null, { color: "#E8A33D", fill: 0.22 }, { color: "#F0703A", fill: 0.36 }, { color: "#FF4D4D", fill: 0.5 }],
    light: [null, { color: "#E8A33D", fill: 0.28 }, { color: "#DB6A33", fill: 0.4 }, { color: "#B8322C", fill: 0.55 }]
  };

  const GROUP_COLORS = {
    dark: { harassment: "#E58BD0", street: "#FF8A6B", violent: "#FF5A5A" },
    light: { harassment: "#9C3D86", street: "#C2413B", violent: "#6E1F2A" }
  };

  // Map backgrounds. Esri's gray canvas works with no key, including when
  // index.html is opened straight from a folder. CARTO needs a free key: without
  // one it sends blank "API key required" squares instead of streets.
  const ESRI = "https://server.arcgisonline.com/ArcGIS/rest/services/Canvas/";
  const CARTO = "https://basemaps.cartocdn.com/rastertiles/";
  const OSM = "https://tile.openstreetmap.org/{z}/{x}/{y}.png";
  const TILES = {
    osm: {
      base: { dark: OSM, light: OSM },
      labels: null,
      maxNativeZoom: 19,
      attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors'
    },
    esri: {
      base: { dark: ESRI + "World_Dark_Gray_Base/MapServer/tile/{z}/{y}/{x}", light: ESRI + "World_Light_Gray_Base/MapServer/tile/{z}/{y}/{x}" },
      labels: { dark: ESRI + "World_Dark_Gray_Reference/MapServer/tile/{z}/{y}/{x}", light: ESRI + "World_Light_Gray_Reference/MapServer/tile/{z}/{y}/{x}" },
      maxNativeZoom: 16,
      attribution:
        'Map &copy; <a href="https://www.esri.com">Esri</a>, HERE, Garmin, &copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors and the GIS user community'
    },
    carto: {
      base: { dark: CARTO + "dark_all/{z}/{x}/{y}.png?key={key}", light: CARTO + "light_all/{z}/{x}/{y}.png?key={key}" },
      labels: null,
      maxNativeZoom: 20,
      attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors &copy; <a href="https://carto.com/attributions">CARTO</a>'
    }
  };

  const BASEMAP_KEY = "rida.v1.basemap";

  // Which background is wanted: the person's last choice, else the setting.
  function wantedProvider() {
    let saved = null;
    try {
      saved = localStorage.getItem(BASEMAP_KEY);
    } catch (e) {
      /* ignore */
    }
    if (saved === "osm" || saved === "esri") return saved;
    const t = (window.RIDA_CONFIG && window.RIDA_CONFIG.tiles) || {};
    return t.provider || "osm";
  }

  function tileSource(forced) {
    const t = (window.RIDA_CONFIG && window.RIDA_CONFIG.tiles) || {};
    const p = forced || wantedProvider();
    if (p === "carto") {
      if (t.cartoKey) return { src: TILES.carto, key: t.cartoKey, name: "carto" };
      console.warn("Rida: tiles.provider is \"carto\" but cartoKey is empty, so the OpenStreetMap map is used instead.");
    }
    if (p === "esri") return { src: TILES.esri, key: "", name: "esri" };
    return { src: TILES.osm, key: "", name: "osm" };
  }

  function createMap(el, opts) {
    const cfg = window.RIDA_CONFIG;
    const theme = opts && opts.theme === "light" ? "light" : "dark";
    const map = L.map(el, {
      center: cfg.center,
      zoom: cfg.zoom,
      zoomControl: false,
      preferCanvas: true,
      // The map is of Bengaluru: keep it from being dragged to another city.
      maxBounds: cfg.maxBounds || null,
      maxBoundsViscosity: 0.85,
      minZoom: cfg.minZoom || 9,
      attributionControl: true
    });
    if (!(opts && opts.zoomControl === false)) L.control.zoom({ position: (opts && opts.zoomPosition) || "topright" }).addTo(map);
    const tileLayers = [];
    function addTiles(ts) {
      const base = L.tileLayer(ts.src.base[theme], {
        key: ts.key,
        attribution: ts.src.attribution,
        maxNativeZoom: ts.src.maxNativeZoom,
        maxZoom: 19,
        className: "rida-base rida-base-" + theme + " rida-tiles-" + ts.name
      }).addTo(map);
      tileLayers.push(base);
      // Place names sit above the risk cells so they stay readable.
      if (ts.src.labels) {
        if (!map.getPane("labels")) {
          const pane = map.createPane("labels");
          pane.style.zIndex = 450;
          pane.style.pointerEvents = "none";
        }
        tileLayers.push(
          L.tileLayer(ts.src.labels[theme], {
            pane: "labels",
            maxNativeZoom: ts.src.maxNativeZoom,
            maxZoom: 19,
            className: "rida-labels rida-labels-" + theme
          }).addTo(map)
        );
      }
      base.bringToBack();
    }
    addTiles(tileSource());
    map._ridaBasemap = tileSource().name;
    // Used by the citizen app's Layers menu (and by the little button below).
    map._ridaSetBasemap = function (name) {
      if (name !== "osm" && name !== "esri") return;
      tileLayers.splice(0).forEach((l) => map.removeLayer(l));
      addTiles(tileSource(name));
      map._ridaBasemap = name;
      try {
        localStorage.setItem(BASEMAP_KEY, name);
      } catch (err) {
        /* ignore */
      }
    };

    // A small button under the zoom buttons: streets (detailed) or clean (gray).
    const Switch = L.Control.extend({
      options: { position: (opts && opts.zoomPosition) || "topright" },
      onAdd() {
        const box = L.DomUtil.create("div", "leaflet-bar leaflet-control rida-basemap");
        const b = L.DomUtil.create("a", "rida-basemap-btn", box);
        b.href = "#";
        b.setAttribute("role", "button");
        const paint = () => {
          b.title = map._ridaBasemap === "osm" ? "Switch to the clean gray map" : "Switch to the detailed street map";
          b.setAttribute("aria-label", b.title);
          b.innerHTML =
            '<svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true"><path d="M12 3 2 8l10 5 10-5zM2 12l10 5 10-5M2 16l10 5 10-5" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"/></svg>';
        };
        paint();
        L.DomEvent.disableClickPropagation(box);
        L.DomEvent.on(b, "click", (e) => {
          L.DomEvent.preventDefault(e);
          map._ridaSetBasemap(map._ridaBasemap === "osm" ? "esri" : "osm");
          paint();
        });
        return box;
      }
    });
    if (!(opts && opts.basemapControl === false)) new Switch().addTo(map);
    map.attributionControl.setPrefix(false);
    map.attributionControl.addAttribution('Bengaluru limits: <a href="https://projects.datameet.org/Municipal_Spatial_Data/" target="_blank" rel="noopener">DataMeet</a> (CC BY 4.0)');
    map._ridaTheme = theme;
    // "tolerance" makes thin lines and small dots easier to hit with a finger.
    map._ridaRenderer = L.canvas({ padding: 0.3, tolerance: 10 });
    return map;
  }

  function hexLayer(map, cells, opts) {
    const theme = map._ridaTheme;
    const minLevel = (opts && opts.minLevel) || 1;
    const fillScale = (opts && opts.fillScale) || 1;
    const group = L.layerGroup();
    const levelOf = (opts && opts.levelOf) || ((v) => v.level);
    cells.forEach((v) => {
      const lv = levelOf(v);
      if (lv < minLevel) return;
      const st = LEVEL_STYLE[theme][lv];
      const poly = L.polygon(window.RidaModel.cellBoundary(v.cell), {
        renderer: map._ridaRenderer,
        color: st.color,
        weight: 0,
        fillColor: st.color,
        fillOpacity: st.fill * fillScale,
        interactive: !!(opts && opts.onClick)
      });
      if (opts && opts.tooltip) poly.bindTooltip(opts.tooltip(v), { sticky: true, className: "rida-tip" });
      if (opts && opts.onClick) poly.on("click", () => opts.onClick(v));
      group.addLayer(poly);
    });
    return group;
  }

  // How big a dot is at a zoom level, relative to its base size. Zoomed out
  // the dots stay small so a city isn't a blob; zoomed in they grow with the
  // streets instead of shrinking next to them.
  function zoomScale(z) {
    return Math.max(0.8, Math.min(2.6, 0.8 + (z - 11) * 0.24));
  }

  // Small dots for the police map (canvas, many at once).
  function incidentLayer(map, incidents, opts) {
    const theme = map._ridaTheme;
    const dots = [];
    const Group = L.LayerGroup.extend({
      onAdd(m) {
        L.LayerGroup.prototype.onAdd.call(this, m);
        this._rz = () => {
          const k = zoomScale(m.getZoom());
          dots.forEach((d) => d.m.setRadius(d.r * k));
        };
        m.on("zoomend", this._rz);
        this._rz();
      },
      onRemove(m) {
        m.off("zoomend", this._rz);
        L.LayerGroup.prototype.onRemove.call(this, m);
      }
    });
    const group = new Group();
    incidents.forEach((r) => {
      const col = GROUP_COLORS[theme][r.group] || "#999";
      const isApp = r.source === "app";
      const pending = isApp && (r.corroborations || 0) < 2;
      const base = (opts && opts.radius) || (r.source === "fir" ? 4.5 : 4);
      const m = L.circleMarker([r.lat, r.lng], {
        renderer: map._ridaRenderer,
        interactive: !!(opts && opts.popup),
        radius: base,
        color: col,
        weight: pending ? 1.5 : 1,
        fillColor: col,
        fillOpacity: pending ? 0.05 : r.source === "call112" ? 0.35 : 0.85,
        dashArray: pending ? "2 2" : null
      });
      if (opts && opts.popup) m.bindPopup(opts.popup(r));
      dots.push({ m, r: base });
      group.addLayer(m);
    });
    return group;
  }

  // Report markers for the citizen app. Each is a real element (not a canvas
  // dot) inside a 44 px tap area, so a finger can hit it, and it grows with
  // the zoom. Zoomed out, nearby reports merge into numbered clusters; tap a
  // cluster to zoom into it. Tapping a report calls opts.onSelect(report).
  function reportLayer(map, incidents, opts) {
    const theme = map._ridaTheme;
    const o = opts || {};
    const sizeAt = (z) => Math.round(Math.max(14, Math.min(30, 14 + (z - 12) * 3.2)));
    let markers = [];
    let selectedId = null;
    const Layer = L.LayerGroup.extend({
      onAdd(m) {
        L.LayerGroup.prototype.onAdd.call(this, m);
        this._draw = () => draw();
        m.on("zoomend moveend", this._draw);
        draw();
      },
      onRemove(m) {
        m.off("zoomend moveend", this._draw);
        L.LayerGroup.prototype.onRemove.call(this, m);
      }
    });
    const group = new Layer();

    function iconFor(r, size, selected) {
      const col = GROUP_COLORS[theme][r.group] || "#999";
      const pending = r.source === "app" && (r.corroborations || 0) < 2;
      return L.divIcon({
        className: "rp-wrap",
        html:
          '<span class="rp' + (selected ? " rp-sel" : "") + (pending ? " rp-pending" : "") + '" style="width:' + size + "px;height:" + size + "px;--c:" + col + '"></span>',
        iconSize: [44, 44],
        iconAnchor: [22, 22]
      });
    }

    function clusterIcon(n, size) {
      const s = Math.min(40, 26 + String(n).length * 4);
      return L.divIcon({
        className: "rp-wrap",
        html: '<span class="rp-cluster" style="width:' + s + "px;height:" + s + 'px">' + n + "</span>",
        iconSize: [44, 44],
        iconAnchor: [22, 22]
      });
    }

    function draw() {
      const m = group._map;
      if (!m) return;
      markers.forEach((x) => group.removeLayer(x));
      markers = [];
      const z = m.getZoom();
      const size = sizeAt(z);
      const bounds = m.getBounds().pad(0.2);
      const view = incidents.filter((r) => bounds.contains([r.lat, r.lng]));
      // Merge reports that would sit on top of each other at this zoom.
      const merge = z <= 13 ? 84 : z <= 14 ? 62 : z <= 15 ? 42 : z <= 16 ? 26 : 0;
      const cells = new Map();
      const singles = [];
      if (merge) {
        view.forEach((r) => {
          const p = m.latLngToContainerPoint([r.lat, r.lng]);
          const key = Math.floor(p.x / merge) + "," + Math.floor(p.y / merge);
          if (!cells.has(key)) cells.set(key, []);
          cells.get(key).push(r);
        });
      } else view.forEach((r) => singles.push(r));
      cells.forEach((list) => {
        if (list.length === 1) singles.push(list[0]);
        else {
          const lat = list.reduce((a, r) => a + r.lat, 0) / list.length;
          const lng = list.reduce((a, r) => a + r.lng, 0) / list.length;
          const mk = L.marker([lat, lng], { icon: clusterIcon(list.length, size), keyboard: false, riseOnHover: true });
          mk.on("click", () => {
            const b = L.latLngBounds(list.map((r) => [r.lat, r.lng]));
            m.flyToBounds(b.pad(0.4), { maxZoom: Math.min(17, z + 3), duration: 0.4, paddingBottomRight: o.padBottom ? [0, o.padBottom()] : undefined });
          });
          group.addLayer(mk);
          markers.push(mk);
        }
      });
      singles.forEach((r) => {
        const mk = L.marker([r.lat, r.lng], { icon: iconFor(r, size, r.id === selectedId), keyboard: false, riseOnHover: true, zIndexOffset: r.id === selectedId ? 800 : 0 });
        mk.on("click", () => {
          selectedId = r.id;
          if (o.onSelect) o.onSelect(r);
          draw();
        });
        group.addLayer(mk);
        markers.push(mk);
      });
    }
    group.select = (id) => {
      selectedId = id;
      draw();
    };
    group.redraw = draw;
    return group;
  }

  function cellOutline(map, cell, style) {
    return L.polygon(window.RidaModel.cellBoundary(cell), Object.assign({ renderer: map._ridaRenderer, weight: 2, fill: false }, style || {}));
  }

  function pinIcon(kind, label) {
    return L.divIcon({
      className: "rida-pin rida-pin-" + kind,
      html: "<span>" + U.esc(label || "") + "</span>",
      iconSize: [26, 26],
      iconAnchor: [13, 13]
    });
  }

  // Removing a map in the middle of a zoom animation makes Leaflet's
  // delayed end-of-zoom step run on a map that is gone; skip that step.
  function removeMap(map) {
    try {
      map._animatingZoom = false;
      map.stop();
      map.remove();
    } catch (e) {
      /* already gone */
    }
  }

  window.RidaMap = { createMap, removeMap, hexLayer, incidentLayer, reportLayer, cellOutline, pinIcon, zoomScale, GROUP_COLORS, LEVEL_STYLE };
})();
