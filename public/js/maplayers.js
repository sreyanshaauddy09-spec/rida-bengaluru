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
    L.control.zoom({ position: (opts && opts.zoomPosition) || "topright" }).addTo(map);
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
          const next = map._ridaBasemap === "osm" ? "esri" : "osm";
          tileLayers.splice(0).forEach((l) => map.removeLayer(l));
          addTiles(tileSource(next));
          map._ridaBasemap = next;
          try {
            localStorage.setItem(BASEMAP_KEY, next);
          } catch (err) {
            /* ignore */
          }
          paint();
        });
        return box;
      }
    });
    new Switch().addTo(map);
    map.attributionControl.setPrefix(false);
    map.attributionControl.addAttribution('Bengaluru limits: <a href="https://projects.datameet.org/Municipal_Spatial_Data/" target="_blank" rel="noopener">DataMeet</a> (CC BY 4.0)');
    map._ridaTheme = theme;
    map._ridaRenderer = L.canvas({ padding: 0.3 });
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

  function incidentLayer(map, incidents, opts) {
    const theme = map._ridaTheme;
    const group = L.layerGroup();
    incidents.forEach((r) => {
      const col = GROUP_COLORS[theme][r.group] || "#999";
      const isApp = r.source === "app";
      const pending = isApp && (r.corroborations || 0) < 2;
      const m = L.circleMarker([r.lat, r.lng], {
        renderer: map._ridaRenderer,
        interactive: !!(opts && opts.popup),
        radius: (opts && opts.radius) || (r.source === "fir" ? 4.5 : 4),
        color: col,
        weight: pending ? 1.5 : 1,
        fillColor: col,
        fillOpacity: pending ? 0.05 : r.source === "call112" ? 0.35 : 0.85,
        dashArray: pending ? "2 2" : null
      });
      if (opts && opts.popup) m.bindPopup(opts.popup(r));
      group.addLayer(m);
    });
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

  window.RidaMap = { createMap, removeMap, hexLayer, incidentLayer, cellOutline, pinIcon, GROUP_COLORS, LEVEL_STYLE };
})();
