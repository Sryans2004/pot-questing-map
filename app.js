/* J694 offline quest map UI. Plain JS, no internet. Data: data/*.js (built by build_data.py: Gondwa TLC from the
 * game files, the old maps from the Potservers backup).
 * Map units: 0..500 both axes, origin top-left (same as the backup's points and regions). */
(function () {
  "use strict";
  var QS = window.QuestState, DATA = window.OQM_DATA || {}, CAT = window.OQM_CATALOG || {};
  var LIVE_PORT = 8765;
  var PREFS_KEY = "oqm-prefs-v1";
  var PINS_KEY = "oqm-pins-v1";
  var $ = function (id) { return document.getElementById(id); };
  var canvas = $("map"), ctx = canvas.getContext("2d");
  var cur = "", md = null, st = null, replaceOld = null;
  var view = { scale: 1, ox: 0, oy: 0 };
  var panTarget = null;           // smooth auto-center target {x, y} in map units
  var images = {}, icons = {}, areaCache = {};
  var players = {};               // map -> {x, y, heading, t, trail: [[x,y]], source, worldX, worldY, poiName}
  var live = { on: false, timer: null, fails: 0, locked: false };
  var autoQuest = { on: false, timer: null, meta: {} };
  var pinsByMap = {};             // map -> [{id, x, y, label}]
  var dropPinMode = false;
  var prefs = { autoQuests: false, syncSpeed: 6, trailMode: "25", autoCenter: true, autoStartLive: false, coloredDots: false, highVis: false, markerSize: 1.2 };
  var DISC = window.OQMDiscovery;
  var discovered = {};            // poi id -> true, for the open map (localStorage oqm_discovered_pois_<map>)
  // TT-86 marker sizing: real icons from full-island view up; only huge clutter layers may shrink to dots when zoomed way out.
  var ICON_MIN_SCALE = 1.15, DENSE_LAYER = 400;
  var ALWAYS_ICON = { water: 1, water_minerals: 1, home_caves: 1, home_cave_exits: 1, home_cave_parts: 1, burrow_caves: 1,
                      waystones: 1, waystone_stars: 1, scenic_views: 1, scratch_trees: 1 };
  var markerIcons = {}, svgIcons = null;
  var dirty = true;
  var filters = {}, resultLimit = 30, openGroups = {}, nestMounted = false;

  // ------------------------------------------------------------------ helpers
  function esc(s) { return String(s == null ? "" : s).replace(/[&<>"]/g, function (c) { return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]; }); }
  function status(msg, warn) { var e = $("status"); e.textContent = msg || ""; e.className = "status" + (warn ? " warn" : ""); }
  function icon(path) {
    if (!icons[path]) { var im = new Image(); im.onload = redraw; im.src = "data/" + path; icons[path] = im; }
    return icons[path];
  }
  function regionOf(id) { return md && id ? md.regions.filter(function (r) { return r.id === id; })[0] || null : null; }
  function pip(x, y, poly) {
    var inside = false;
    for (var i = 0, j = poly.length - 1; i < poly.length; j = i++) {
      var xi = poly[i][0], yi = poly[i][1], xj = poly[j][0], yj = poly[j][1];
      if ((yi > y) !== (yj > y) && x < (xj - xi) * (y - yi) / ((yj - yi) || 1e-12) + xi) inside = !inside;
    }
    return inside;
  }
  function polysOf(r) { return r.polygons || [r.polygon]; }        // Sanctuary Isle and Stego Mountain have two parts
  function pathPolys(r) {
    ctx.beginPath();
    polysOf(r).forEach(function (poly) {
      poly.forEach(function (p, i) { var X = view.ox + p[0] * view.scale, Y = view.oy + p[1] * view.scale; i ? ctx.lineTo(X, Y) : ctx.moveTo(X, Y); });
      ctx.closePath();
    });
  }
  // Icon picture of a layer: its own, else shared artwork from the catalog, else null (a coloured dot with letters is drawn).
  function artOf(key) { return md.layers[key].icon || ((CAT.layer_art || {})[cur] || {})[key] || null; }
  // TT-86: crisp vector icon for a Gondwa TLC layer (assets/icons/<key>.svg), or null.
  function svgOf(key) {
    if (cur !== "gondwa_tlc") return null;
    if (!svgIcons) {
      svgIcons = {};
      // every TLC layer has assets/icons/<key>.svg (tools/make_marker_icons.py)
      Object.keys((DATA.gondwa_tlc && DATA.gondwa_tlc.layers) || {}).forEach(function (k) { svgIcons[k] = "assets/icons/" + k + ".svg"; });
    }
    return svgIcons[key] || null;
  }
  function markerIcon(key) {
    var src = svgOf(key);
    if (src) {
      if (!markerIcons[src]) { var im = new Image(); im.onload = redraw; im.src = src; markerIcons[src] = im; }
      return markerIcons[src];
    }
    var art = artOf(key);
    return art ? icon(art) : null;
  }
  function initials(name) { return name.replace(/[^A-Za-z ]/g, "").split(" ").filter(Boolean).slice(0, 2).map(function (w) { return w[0]; }).join("").toUpperCase(); }
  function iconHtml(key) {
    var L = md.layers[key], svg = svgOf(key), art = artOf(key), ring = esc(L.ring || "transparent");
    if (svg) return '<img class="mk" src="' + esc(svg) + '" alt="" loading="lazy" style="border-color:' + ring + '">';
    return art ? '<img src="data/' + esc(art) + '" alt="" loading="lazy" style="border-color:' + ring + '">'
      : '<span class="glyph" style="border-color:' + ring + '">' + esc(initials(L.name)) + '</span>';
  }
  function badgesHtml(q, warnOnly) {
    return QS.badges(q).filter(function (b) { return b.warn || !warnOnly; }).map(function (b) {
      return '<span class="badge' + (b.warn ? " warn" : "") + '" title="' + esc(b.title) + '">' + esc(b.label) + '</span>';
    }).join("");
  }
  function pretty(t) { t = String(t || "").replace(/_/g, " "); return t.charAt(0).toUpperCase() + t.slice(1); }
  function metaOf(q) { return [q.detail, q.location, q.share === "group" ? "Group" : "Solo", pretty(q.type)].filter(Boolean).join(" · "); }
  function inArea(kind, regionId) {
    var key = cur + "|" + kind + "|" + regionId;
    if (areaCache[key]) return areaCache[key];
    var r = regionOf(regionId), L = md.layers[kind], flags = [];
    if (L) L.points.forEach(function (p) { flags.push(r ? polysOf(r).some(function (poly) { return pip(p[0], p[1], poly); }) : false); });
    return (areaCache[key] = { flags: flags, n: flags.filter(Boolean).length, has: !!r });
  }
  function saveState() {
    try {
      var all = JSON.parse(QS.save(st, localStorage.getItem(QS.STORAGE_KEY)));
      all.lastMap = cur; all.defaultMap = QS.DEFAULT_MAP;
      localStorage.setItem(QS.STORAGE_KEY, JSON.stringify(all));
    } catch (e) { /* private mode */ }
  }
  function readSaved() { try { return localStorage.getItem(QS.STORAGE_KEY); } catch (e) { return null; } }
  function loadPrefs() {
    try {
      var p = JSON.parse(localStorage.getItem(PREFS_KEY) || "null");
      if (p && typeof p === "object") Object.assign(prefs, p);
    } catch (e) { /* ignore */ }
    prefs.syncSpeed = Math.max(1, Math.min(15, parseInt(prefs.syncSpeed, 10) || 6));
    prefs.markerSize = clampMarkerSize(prefs.markerSize);
  }
  function clampMarkerSize(v) { v = parseFloat(v); if (!isFinite(v)) v = 1.2; return Math.max(0.75, Math.min(1.75, Math.round(v * 20) / 20)); }
  function savePrefs() { try { localStorage.setItem(PREFS_KEY, JSON.stringify(prefs)); } catch (e) { /* ignore */ } }
  function loadPins() {
    try {
      var p = JSON.parse(localStorage.getItem(PINS_KEY) || "null");
      if (p && typeof p === "object") pinsByMap = p;
    } catch (e) { pinsByMap = {}; }
  }
  function savePins() { try { localStorage.setItem(PINS_KEY, JSON.stringify(pinsByMap)); } catch (e) { /* ignore */ } }
  function curPins() { return pinsByMap[cur] || (pinsByMap[cur] = []); }
  function findPoiAt(x, y) {
    if (!md || !md.regions) return null;
    for (var i = 0; i < md.regions.length; i++) {
      var r = md.regions[i];
      if (polysOf(r).some(function (poly) { return pip(x, y, poly); })) return r;
    }
    return null;
  }
  function toWorld(x, y) {
    if (!md || !md.bounds) return null;
    var b = md.bounds;
    return [b.min_x + (x / 500) * (b.max_x - b.min_x), b.min_y + (y / 500) * (b.max_y - b.min_y)];
  }
  function colorForKey(key) {
    var L = md && md.layers && md.layers[key];
    if (L && L.ring) return L.ring;
    var h = 0;
    for (var i = 0; i < key.length; i++) h = (h * 31 + key.charCodeAt(i)) % 360;
    return "hsl(" + h + ", 72%, 60%)";
  }
  function redraw() { dirty = true; }

  // ------------------------------------------------------------------ map switching
  function setMap(id, opts) {
    if (!DATA[id]) { status("No data for " + id + ". Run build_data.py first.", true); return; }
    cur = id; md = DATA[id]; areaCache = {};
    loadDiscovered();
    $("map-select").value = id;
    st = QS.refresh(QS.load(readSaved(), id, md), md);
    $("source").textContent = md.source || "offline backup";
    fillFilters();
    if (!images[id]) {
      $("loading").hidden = false;
      var im = new Image();
      im.onload = function () { $("loading").hidden = true; redraw(); };
      im.onerror = function () { $("loading").textContent = "Map image missing: data/" + md.image + " (run build_data.py)"; };
      im.src = "data/" + md.image;
      images[id] = im;
    } else { $("loading").hidden = images[id].complete; }
    if (!(opts && opts.keepView)) fitAll();
    renderPanel();
    renderPins();
    updatePlayerReadout();
    if (window.OQMTerrain) OQMTerrain.onMap(md);
    if (window.OQMNesting && OQMNesting.onMap && nestMounted) OQMNesting.onMap();
    if (window.OQMGPS && OQMGPS.onMap) OQMGPS.onMap();          // TT-94: GPS target is per map
    if (st.active.length) fitQuest(st.active[0]);
    saveState();
    redraw();
  }

  // ------------------------------------------------------------------ view
  function size() { return { w: canvas.clientWidth, h: canvas.clientHeight }; }
  function fitBox(x0, y0, x1, y1, pad) {
    var s = size(); pad = pad || 40;
    var sc = Math.min((s.w - 2 * pad) / Math.max(1, x1 - x0), (s.h - 2 * pad) / Math.max(1, y1 - y0));
    view.scale = Math.max(0.5, Math.min(60, sc));
    view.ox = s.w / 2 - (x0 + x1) / 2 * view.scale;
    view.oy = s.h / 2 - (y0 + y1) / 2 * view.scale;
    redraw();
  }
  function fitAll() { fitBox(0, 0, 500, 500, 10); }
  function fitQuest(qid) {
    var q = md.quests.filter(function (x) { return x.id === qid; })[0];
    if (!q) return;
    var r = regionOf(q.region_id);
    if (r) {
      var all = [].concat.apply([], polysOf(r));
      var xs = all.map(function (p) { return p[0]; }), ys = all.map(function (p) { return p[1]; });
      var x0 = Math.min.apply(null, xs), x1 = Math.max.apply(null, xs), y0 = Math.min.apply(null, ys), y1 = Math.max.apply(null, ys);
      var m = Math.max(x1 - x0, y1 - y0) * 0.35 + 4;
      fitBox(x0 - m, y0 - m, x1 + m, y1 + m);
    } else if (q.spots && q.spots.length === 1) fitBox(q.spots[0].x - 25, q.spots[0].y - 25, q.spots[0].x + 25, q.spots[0].y + 25);
    else fitAll();
  }
  function centerOn(x, y) { var s = size(); view.ox = s.w / 2 - x * view.scale; view.oy = s.h / 2 - y * view.scale; redraw(); }
  function toUnits(px, py) { return [(px - view.ox) / view.scale, (py - view.oy) / view.scale]; }

  // ------------------------------------------------------------------ drawing
  function resize() {
    var dpr = window.devicePixelRatio || 1, s = size();
    canvas.width = Math.round(s.w * dpr); canvas.height = Math.round(s.h * dpr);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    redraw();
  }
  function draw() {
    var s = size();
    ctx.clearRect(0, 0, s.w, s.h);
    ctx.fillStyle = "#0d1014"; ctx.fillRect(0, 0, s.w, s.h);
    if (!md) return;
    var im = images[cur];
    var drewTerrain = !!(window.OQMTerrain && OQMTerrain.drawBase(ctx, cur, md, view, im, s, redraw, window.devicePixelRatio || 1));
    if (!drewTerrain && im && im.complete && im.naturalWidth) {
      ctx.imageSmoothingQuality = "high";
      ctx.drawImage(im, view.ox, view.oy, 500 * view.scale, 500 * view.scale);
    }
    if (window.OQMTerrain && OQMTerrain.drawWater) OQMTerrain.drawWater(ctx, cur, view);   // TT-90: above terrain, below markers + labels
    if (window.OQMTerrain) OQMTerrain.drawPois(ctx, md, view, discovered, "bounds");
    var w = QS.wanted(st, md);
    var quests = md.quests.filter(function (q) { return st.active.indexOf(q.id) >= 0; });
    // quest areas (also for quests with no spawn layer, like exploration and group meet)
    var seenRegion = {};
    quests.forEach(function (q) {
      if (seenRegion[q.region_id]) return; seenRegion[q.region_id] = 1;
      var r = regionOf(q.region_id); if (!r) return;
      pathPolys(r);
      ctx.fillStyle = "rgba(243,211,139,0.08)"; ctx.fill();
      ctx.setLineDash([8, 6]); ctx.lineWidth = 2; ctx.strokeStyle = "rgba(243,211,139,0.9)"; ctx.stroke(); ctx.setLineDash([]);
      ctx.font = "600 14px Segoe UI"; ctx.fillStyle = "#f3d38b"; ctx.textAlign = "center";
      ctx.strokeStyle = "rgba(0,0,0,.8)"; ctx.lineWidth = 3;
      var cx = view.ox + r.center[0] * view.scale, cy = view.oy + r.center[1] * view.scale;
      ctx.strokeText(r.name, cx, cy); ctx.fillText(r.name, cx, cy);
    });
    var questKinds = {};
    w.forEach(function (x) { if (x.shown) questKinds[x.kind] = 1; });
    drawLayers(s, questKinds);
    // spawn markers (one pass per kind; same kind used by two quests drawn once)
    var drawn = {};
    var sz = markerPx(true);
    w.forEach(function (x) {
      if (!x.shown || drawn[x.kind]) return; drawn[x.kind] = 1;
      var L = md.layers[x.kind], area = inArea(x.kind, x.region);
      var shownPts = prefs.coloredDots ? null : thinned(L.points, sz, s), keepSet = null;
      if (shownPts && shownPts !== L.points) { keepSet = []; shownPts.forEach(function (p) { keepSet.push(p); }); }
      for (var pass = 0; pass < 2; pass++) {               // outside the quest area first (faded), inside on top
        L.points.forEach(function (p, i) {
          if (keepSet && keepSet.indexOf(p) < 0) return;
          var inside = area.flags[i];
          if (area.has && (pass === 0) === inside) return;
          if (!area.has && pass === 0) return;
          var X = view.ox + p[0] * view.scale, Y = view.oy + p[1] * view.scale;
          if (X < -sz || Y < -sz || X > s.w + sz || Y > s.h + sz) return;
          var z = inside || !area.has ? sz : sz * 0.72;
          ctx.globalAlpha = inside || !area.has ? 1 : 0.5;
          drawMarker(x.kind, X, Y, z);
        });
      }
      ctx.globalAlpha = 1;
    });
    quests.forEach(function (q) { (q.spots || []).forEach(drawSpot); });
    drawPins();
    if (window.OQMTerrain) OQMTerrain.drawPois(ctx, md, view, discovered, "names");   // TT-86: POI names on top of markers
    if (window.OQMNesting && OQMNesting.draw) OQMNesting.draw(ctx, view);   // TT-91: numbered nesting spot rings, above markers + labels
    if (window.OQMRoute && OQMRoute.draw) OQMRoute.draw(ctx, view);   // nearest spawn + collect route, under the player dot
    drawPlayer();                                  // TT-90: player arrow on top of POI labels so it is never hidden
    if (window.OQMGPS && OQMGPS.draw) OQMGPS.draw(ctx, view);   // TT-94: GPS route line + pulsing target beacon on top
  }

  // TT-94: what is under a screen point, for the "GPS here" popup. Pins, nesting spots, then visible markers / quest spots.
  function hitAt(px, py) {
    if (!md) return null;
    var pin = curPins().filter(function (q) {
      var X = view.ox + q.x * view.scale, Y = view.oy + q.y * view.scale;
      return Math.hypot(px - X, py - (Y - 14)) <= 16;
    })[0];
    if (pin) return { x: pin.x, y: pin.y, label: pin.label || "Pin", pinId: pin.id, kind: "pin" };
    if (window.OQMNesting && OQMNesting.hitAt) { var ns = OQMNesting.hitAt(px, py, view); if (ns) return ns; }
    var best = null, bestD = 1e9;
    function scan(key, z) {
      var L = md.layers[key]; if (!L) return;
      var rad = Math.max(10, z / 2 + 4);
      L.points.forEach(function (q) {
        var X = view.ox + q[0] * view.scale, Y = view.oy + q[1] * view.scale;
        var d = Math.hypot(px - X, py - Y);
        if (d <= rad && d < bestD) { bestD = d; best = { key: key, p: q }; }
      });
    }
    var questKinds = {};
    QS.wanted(st, md).forEach(function (x) { if (x.shown) { questKinds[x.kind] = 1; scan(x.kind, markerPx(true)); } });
    (st.layers || []).forEach(function (k) { if (!questKinds[k]) scan(k, markerPx(false)); });
    if (best) {
      var L = md.layers[best.key], poi = findPoiAt(best.p[0], best.p[1]);
      return { x: best.p[0], y: best.p[1], label: L.name + (poi ? " \u00b7 " + poi.name : ""), kind: best.key };
    }
    var qs = null;
    md.quests.filter(function (q) { return st.active.indexOf(q.id) >= 0; }).forEach(function (q) {
      (q.spots || []).forEach(function (sp) {
        if (Math.hypot(px - (view.ox + sp.x * view.scale), py - (view.oy + sp.y * view.scale)) <= 22) qs = { x: sp.x, y: sp.y, label: sp.label || q.title, kind: "quest" };
      });
    });
    return qs;
  }
  function drawMarker(key, X, Y, z) {
    var L = md.layers[key], im = markerIcon(key);
    var col = colorForKey(key);
    if (prefs.highVis) {                                   // TT-90: crisp dark backing circle so icons pop over detailed terrain
      var hr = prefs.coloredDots ? Math.max(7, z * 0.38) + 5 : z / 2 + 7;
      ctx.beginPath(); ctx.arc(X, Y, hr, 0, Math.PI * 2);
      ctx.fillStyle = "rgba(6,8,11,0.88)"; ctx.fill();
      ctx.lineWidth = 1.5; ctx.strokeStyle = "rgba(255,255,255,0.85)"; ctx.stroke();
    }
    if (prefs.coloredDots) {
      var dr = Math.max(5.5, Math.min(11, z * 0.34));
      ctx.beginPath(); ctx.arc(X, Y, dr, 0, Math.PI * 2);
      ctx.fillStyle = col; ctx.fill();
      ctx.lineWidth = 2; ctx.strokeStyle = "rgba(10,12,15,0.92)"; ctx.stroke();
      return;
    }
    // dark badge + colour ring + soft shadow so every icon pops over the detailed terrain
    ctx.save();
    ctx.shadowColor = "rgba(0,0,0,0.75)"; ctx.shadowBlur = Math.max(3, z * 0.18); ctx.shadowOffsetY = 1;
    ctx.beginPath(); ctx.arc(X, Y, z / 2 + 2, 0, Math.PI * 2);
    ctx.fillStyle = "rgba(12,15,19,.88)"; ctx.fill();
    ctx.restore();
    ctx.beginPath(); ctx.arc(X, Y, z / 2 + 2, 0, Math.PI * 2);
    ctx.lineWidth = Math.max(2.5, z * 0.1); ctx.strokeStyle = col; ctx.stroke();
    ctx.beginPath(); ctx.arc(X, Y, z / 2 + 2 + ctx.lineWidth / 2, 0, Math.PI * 2);
    ctx.lineWidth = 1.2; ctx.strokeStyle = "rgba(0,0,0,0.85)"; ctx.stroke();
    if (im) { if (im.complete && im.naturalWidth) { var iz = z * 0.92; ctx.drawImage(im, X - iz / 2, Y - iz / 2, iz, iz); } return; }
    ctx.font = "700 " + Math.round(z * 0.55) + "px Segoe UI"; ctx.textAlign = "center"; ctx.textBaseline = "middle";
    ctx.fillStyle = "#fff"; ctx.fillText(initials(L.name), X, Y + 1); ctx.textBaseline = "alphabetic";
  }
  // Marker diameter in CSS px. Base ~26-32 px, x Marker size slider (default 1.2x), bigger with Increased visibility.
  function markerPx(quest) {
    var mul = prefs.markerSize || 1.2;
    var grow = Math.max(0, Math.min(6, (view.scale - 1) * 1.0));
    var base = (quest ? 28 : 26) + grow;
    if (prefs.highVis) base = Math.max(quest ? 38 : 36, base + 9);
    return Math.max(10, base * mul);
  }
  function alwaysIcon(key, questKinds) {
    if (questKinds && questKinds[key]) return true;                 // active quest items
    if (ALWAYS_ICON[key]) return true;
    var L = md.layers[key];
    return !!(L && L.category === "Key Structures");
  }
  // Plain dots only for dense secondary clutter, zoomed way out (full-island view), and never for key structures / quest items.
  function layerAsDots(key, questKinds) {
    return !!prefs.coloredDots;          // TT-90: real icons at every zoom unless the user picks Colored dots
  }
  // TT-90: zoomed out, same-type icons that would pile on top of each other keep one icon (no numbered cluster circles).
  var THIN_BELOW_SCALE = 3;
  function thinned(points, z, s) {
    if (view.scale >= THIN_BELOW_SCALE || points.length < 2) return points;
    var cell = Math.max(8, z * 0.8), grid = {}, keep = [];
    points.forEach(function (p) {
      var X = view.ox + p[0] * view.scale, Y = view.oy + p[1] * view.scale;
      if (X < -z || Y < -z || X > s.w + z || Y > s.h + z) { keep.push(p); return; }
      var gx = Math.floor(X / cell), gy = Math.floor(Y / cell), clash = false;
      for (var ix = gx - 1; ix <= gx + 1 && !clash; ix++) for (var iy = gy - 1; iy <= gy + 1 && !clash; iy++) {
        var bucket = grid[ix + "," + iy];
        if (bucket) for (var b = 0; b < bucket.length; b++) if (Math.hypot(bucket[b][0] - X, bucket[b][1] - Y) < cell) { clash = true; break; }
      }
      if (clash) return;
      (grid[gx + "," + gy] || (grid[gx + "," + gy] = [])).push([X, Y]);
      keep.push(p);
    });
    return keep;
  }
  // Layers switched on by hand.
  function drawLayers(s, skip) {
    var sz = markerPx(false);
    st.layers.forEach(function (key) {
      if (skip[key]) return;
      if (window.OQMTerrain && !OQMTerrain.layerVisible(key)) return;   // J1003 quick toggles
      if (key === "water") return;             // TT-90: drinkable water is the polygon highlight, never water-drop icons
      var L = md.layers[key];
      var dots = layerAsDots(key, skip);
      var pts = dots ? L.points : thinned(L.points, sz, s);
      if (dots) ctx.beginPath();
      pts.forEach(function (p) {
        var X = view.ox + p[0] * view.scale, Y = view.oy + p[1] * view.scale;
        if (X < -sz || Y < -sz || X > s.w + sz || Y > s.h + sz) return;
        if (dots) { ctx.moveTo(X + 5, Y); ctx.arc(X, Y, 5, 0, Math.PI * 2); } else drawMarker(key, X, Y, sz);
      });
      if (dots) { ctx.fillStyle = colorForKey(key); ctx.fill(); ctx.lineWidth = 1.5; ctx.strokeStyle = "rgba(0,0,0,.85)"; ctx.stroke(); }
    });
  }
  // TT-92: one-line "what it looks like in game" for nest materials people mix up (Ryan followed Roots and thought it was wood).
  var LAYER_HINT = {
    roots: "Orange root clump on the ground (nest material + Forager food). Not sticks or wood.",
    branches: "Sticks / wood (some float in water). Not roots.",
    reeds: "Cattail reeds at the water's edge.",
    rocks: "Land rock pile you can pick up (nest material)."
  };
  // TT-86: hover tooltip with item name + category + POI for the nearest visible marker.
  function hideMarkerTip() { var t = $("marker-tip"); if (t) t.hidden = true; }
  function showMarkerTip(px, py) {
    var tip = $("marker-tip");
    if (!tip || !md) return;
    var questKinds = {};
    QS.wanted(st, md).forEach(function (x) { if (x.shown) questKinds[x.kind] = 1; });
    var best = null, bestD = 1e9;
    function scan(key, z) {
      var L = md.layers[key]; if (!L) return;
      var rad = Math.max(10, z / 2 + 4);
      L.points.forEach(function (p) {
        var X = view.ox + p[0] * view.scale, Y = view.oy + p[1] * view.scale;
        var d = Math.hypot(px - X, py - Y);
        if (d <= rad && d < bestD) { bestD = d; best = { key: key, p: p }; }
      });
    }
    Object.keys(questKinds).forEach(function (k) { scan(k, markerPx(true)); });
    (st.layers || []).forEach(function (k) { if (!questKinds[k]) scan(k, markerPx(false)); });
    var facts = function (x, y) { return window.OQMRoute && OQMRoute.tipHtml ? OQMRoute.tipHtml(x, y) : ""; };
    var s = size();
    if (!best) {                                   // no marker here: name the area under the pointer
      var u = toUnits(px, py), onCanvas = px >= 0 && py >= 0 && px <= s.w && py <= s.h;   // not while the pointer is over the side panel
      var area = onCanvas && u[0] >= 0 && u[0] <= 500 && u[1] >= 0 && u[1] <= 500 ? findPoiAt(u[0], u[1]) : null;
      canvas.style.cursor = "";
      if (!area) { tip.hidden = true; return; }
      tip.innerHTML = '<div><b>' + esc(area.name) + '</b><span>Area</span>' + facts(u[0], u[1]) + '</div>';
      tip.hidden = false;
      tip.style.left = Math.min(px + 16, s.w - tip.offsetWidth - 6) + "px";
      tip.style.top = Math.max(4, py - tip.offsetHeight - 12) + "px";
      return;
    }
    var L = md.layers[best.key], poi = findPoiAt(best.p[0], best.p[1]);
    var svg = svgOf(best.key);
    tip.innerHTML = (svg ? '<img src="' + esc(svg) + '" alt="">' : "") + '<div><b>' + esc(L.name) + '</b><span>' + esc(L.category || "") +
      (poi ? " · " + esc(poi.name) : "") + '</span>' +
      (LAYER_HINT[best.key] ? '<span class="hint">' + esc(LAYER_HINT[best.key]) + '</span>' : "") + facts(best.p[0], best.p[1]) + '</div>';
    tip.hidden = false;
    tip.style.left = Math.min(px + 16, s.w - tip.offsetWidth - 6) + "px";
    tip.style.top = Math.max(4, py - tip.offsetHeight - 12) + "px";
  }
  canvas.addEventListener("mouseleave", hideMarkerTip);

  function drawPins() {
    var pins = curPins();
    pins.forEach(function (pin) {
      var X = view.ox + pin.x * view.scale, Y = view.oy + pin.y * view.scale;
      ctx.beginPath();
      ctx.moveTo(X, Y);
      ctx.lineTo(X - 8, Y - 18);
      ctx.arc(X, Y - 20, 8, Math.PI * 0.8, Math.PI * 0.2, false);
      ctx.closePath();
      ctx.fillStyle = "#ff6b6b"; ctx.fill();
      ctx.lineWidth = 2; ctx.strokeStyle = "#111"; ctx.stroke();
      ctx.beginPath(); ctx.arc(X, Y - 20, 3, 0, Math.PI * 2); ctx.fillStyle = "#fff"; ctx.fill();
      if (pin.label) {
        ctx.font = "600 12px Segoe UI"; ctx.textAlign = "center";
        ctx.lineWidth = 3; ctx.strokeStyle = "rgba(0,0,0,.85)"; ctx.fillStyle = "#ffe58f";
        ctx.strokeText(pin.label, X, Y - 32); ctx.fillText(pin.label, X, Y - 32);
      }
    });
  }
  function drawSpot(p) {                                       // the exact place a quest names: a gold target with its name
    var X = view.ox + p.x * view.scale, Y = view.oy + p.y * view.scale;
    [["rgba(0,0,0,.8)", 6], ["#ffd54a", 3]].forEach(function (c) {
      ctx.strokeStyle = c[0]; ctx.lineWidth = c[1];
      ctx.beginPath(); ctx.arc(X, Y, 20, 0, Math.PI * 2); ctx.stroke();
      [[0, -1], [0, 1], [-1, 0], [1, 0]].forEach(function (d) {
        ctx.beginPath(); ctx.moveTo(X + d[0] * 15, Y + d[1] * 15); ctx.lineTo(X + d[0] * 27, Y + d[1] * 27); ctx.stroke();
      });
    });
    ctx.font = "600 13px Segoe UI"; ctx.textAlign = "center"; ctx.lineWidth = 3; ctx.strokeStyle = "rgba(0,0,0,.85)"; ctx.fillStyle = "#ffd54a";
    ctx.strokeText(p.label, X, Y + 42); ctx.fillText(p.label, X, Y + 42);
  }
  // TT-90: big high-contrast facing arrow, like potservers.net's notched dart but larger.
  // Fill ~27 px long, ~36 px with the cream + near-black casing. Drawn in screen px, so zoom never shrinks it.
  var ARROW = [[15.5, 0], [-11.5, 10.2], [-5.2, 0], [-11.5, -10.2]];   // tip, wing, back notch, wing (heading = +x)
  function arrowPath(a) {
    ctx.beginPath();
    ARROW.forEach(function (q, i) {
      var x = q[0] * Math.cos(a) - q[1] * Math.sin(a), y = q[0] * Math.sin(a) + q[1] * Math.cos(a);
      if (i) ctx.lineTo(x, y); else ctx.moveTo(x, y);
    });
    ctx.closePath();
  }
  function drawArrow(X, Y, deg, stale) {
    var a = deg * Math.PI / 180;
    ctx.save();
    ctx.translate(X, Y);
    ctx.lineJoin = "round";
    arrowPath(a);
    ctx.lineWidth = 9; ctx.strokeStyle = "#0a0d12"; ctx.stroke();
    ctx.fillStyle = "#0a0d12"; ctx.fill();
    arrowPath(a);
    ctx.lineWidth = 5; ctx.strokeStyle = "#f8fafc"; ctx.stroke();
    ctx.fillStyle = "#f8fafc"; ctx.fill();
    arrowPath(a);
    ctx.fillStyle = stale ? "#7fb8c9" : "#00d4ff"; ctx.fill();
    ctx.restore();
  }
  function drawPlayerDot(X, Y, stale) {
    ctx.beginPath(); ctx.arc(X, Y, 13, 0, Math.PI * 2); ctx.fillStyle = "#0a0d12"; ctx.fill();
    ctx.beginPath(); ctx.arc(X, Y, 10.5, 0, Math.PI * 2); ctx.fillStyle = "#f8fafc"; ctx.fill();
    ctx.beginPath(); ctx.arc(X, Y, 8, 0, Math.PI * 2); ctx.fillStyle = stale ? "#7fb8c9" : "#00d4ff"; ctx.fill();
    ctx.beginPath(); ctx.arc(X, Y, 3, 0, Math.PI * 2); ctx.fillStyle = "#f8fafc"; ctx.fill();
  }
  function angDelta(from, to) {
    var d = (to - from) % 360;
    if (d > 180) d -= 360;
    if (d <= -180) d += 360;
    return d;
  }
  function drawPlayer() {
    var p = players[cur]; if (!p) return;
    var tr = p.trail || [];
    var mode = prefs.trailMode || "25";
    var showTr = mode === "0" ? [] : (mode === "all" ? tr : tr.slice(-parseInt(mode, 10)));
    if (showTr.length > 1) {
      ctx.beginPath();
      showTr.forEach(function (q, i) { var X = view.ox + q[0] * view.scale, Y = view.oy + q[1] * view.scale; i ? ctx.lineTo(X, Y) : ctx.moveTo(X, Y); });
      ctx.lineWidth = 3; ctx.lineCap = "round"; ctx.lineJoin = "round";
      ctx.strokeStyle = "rgba(79,195,247,.72)"; ctx.stroke();
    }
    var dx = p.dx != null ? p.dx : p.x, dy = p.dy != null ? p.dy : p.y;
    var X = view.ox + dx * view.scale, Y = view.oy + dy * view.scale;
    var h = p.dh != null ? p.dh : p.heading;
    if (h != null && isFinite(h)) drawArrow(X, Y, h, p.stale);
    else drawPlayerDot(X, Y, p.stale);
  }
  function easePlayer() {
    var p = players[cur]; if (!p || p.x == null) return false;
    var moving = false, k = 0.28;
    if (p.dx == null || Math.hypot(p.x - p.dx, p.y - p.dy) > 25) { p.dx = p.x; p.dy = p.y; }
    else {
      var ex = p.x - p.dx, ey = p.y - p.dy;
      if (Math.hypot(ex, ey) > 0.01) { p.dx += ex * k; p.dy += ey * k; moving = true; }
      else { p.dx = p.x; p.dy = p.y; }
    }
    var has = p.heading != null && isFinite(p.heading);
    if (!has) p.dh = null;
    else if (p.dh == null || !isFinite(p.dh)) p.dh = p.heading;
    else {
      var d = angDelta(p.dh, p.heading);
      if (Math.abs(d) > 0.3) { p.dh = (p.dh + d * k + 360) % 360; moving = true; }
      else p.dh = p.heading;
    }
    return moving;
  }
  function loop() {
    if (panTarget && $("auto-center").checked) {
      var s = size();
      var tx = s.w / 2 - panTarget.x * view.scale;
      var ty = s.h / 2 - panTarget.y * view.scale;
      var dx = tx - view.ox, dy = ty - view.oy;
      if (Math.hypot(dx, dy) < 0.5) { view.ox = tx; view.oy = ty; panTarget = null; }
      else { view.ox += dx * 0.22; view.oy += dy * 0.22; dirty = true; }
    }
    if (easePlayer()) dirty = true;
    if (window.OQMGPS && OQMGPS.animating && OQMGPS.animating()) dirty = true;   // TT-94: pulsing beacon + marching dashes
    if (dirty) { dirty = false; draw(); }
    requestAnimationFrame(loop);
  }

  // ------------------------------------------------------------------ panel
  function kindRow(x, area, extra) {
    var L = md.layers[x.kind];
    var cnt = L.points.length + " on map" + (area && area.has ? " · " + area.n + " in quest area" : "");
    return '<div class="kind' + (x.shown ? "" : " off") + '" data-kind="' + esc(x.kind) + '" title="Show / hide ' + esc(L.name) + '">' +
      iconHtml(x.kind) + '<span class="k-name">' + esc(L.name) + (extra || "") + '</span><span class="k-count">' + cnt + '</span></div>';
  }
  function renderPanel() {
    var w = QS.wanted(st, md), html = "";
    st.active.forEach(function (qid) {
      var q = md.quests.filter(function (x) { return x.id === qid; })[0]; if (!q) return;
      var isAuto = QS.isAuto(st, qid);
      var am = autoQuest.meta[qid] || null;
      var autoBadge = isAuto ? '<span class="badge auto" title="Auto-detected from game HUD' + (am && am.disambiguated_by_poi ? ' (POI disambiguated)' : '') + '">Auto' + (am && am.progress ? ' ' + esc(am.progress) : '') + '</span>' : '';
      html += '<div class="quest-card" data-q="' + esc(qid) + '"><div class="q-title">' + esc(q.name) + ' ' + autoBadge + '</div>' +
        '<div class="q-meta">' + esc(metaOf(q)) + '</div>' + badgesHtml(q);
      if (q.system) {                                            // Gondwa TLC quests carry more facts
        if (q.description) html += '<div class="q-meta">' + esc(q.description) + '</div>';
        var facts = [q.reward_marks != null ? q.reward_marks + " marks" : "", q.time_limit_s ? Math.round(q.time_limit_s / 60) + " min limit" : ""].filter(Boolean);
        if (facts.length) html += '<div class="q-meta">' + esc(facts.join(" · ")) + '</div>';
        if (!q.tasks.some(function (t) { return t.items.some(function (it) { return it.kinds.length; }); })) {
          html += '<div class="note">' + (q.spots.length ? "Go to the gold target on the map." : "No fixed spawn points for this quest.") + '</div>';
        }
      }
      q.tasks.forEach(function (t) {
        t.items.forEach(function (it) {
          var rows = w.filter(function (x) { return x.questId === qid && x.itemId === it.id; });
          if (!rows.length && !it.kinds.length && !q.system) return;
          html += '<div class="item"><div class="item-name">' + esc((it.count ? it.count + " " : "") + it.name) +
            (t.type === "water_restore" ? " (water restore)" : t.type === "deliver" ? " (deliver)" : "") + '</div>';
          if (!rows.length && it.kinds.length) html += '<div class="note">Not on this map.</div>';
          rows.forEach(function (x) { html += kindRow(x, inArea(x.kind, q.region_id)); });
          if (rows.length && window.OQMRoute && OQMRoute.itemSlot) html += OQMRoute.itemSlot(qid, it.id);
          html += "</div>";
        });
      });
      html += '<div class="q-actions"><button class="small" data-act="refresh">&#x21bb; Refresh</button>' +
        '<button class="small quiet" data-act="replace">Replace</button><button class="small quiet" data-act="remove">Remove</button>' +
        '<button class="small quiet" data-act="zoom">Zoom to</button></div></div>';
    });
    $("active").innerHTML = html || '<div class="note">No active quest. Search below and click a quest.</div>';
    if (window.OQMRoute && OQMRoute.refresh) OQMRoute.refresh();          // nearest + route follow the quests and shown kinds
    var b = $("replace-banner");
    if (replaceOld) {
      var oq = md.quests.filter(function (x) { return x.id === replaceOld; })[0];
      b.hidden = false;
      b.innerHTML = "<span>Pick the quest that replaces <b>" + esc(oq ? oq.name + " (" + (oq.location || "") + ")" : "the old quest") +
        "</b></span><button class=\"small quiet\" id=\"cancel-replace\">Cancel</button>";
      $("cancel-replace").onclick = function () { replaceOld = null; renderPanel(); };
    } else b.hidden = true;
    renderSearch();
    renderLayers();
    renderLegend();
  }
  function fillFilters() {
    var types = {}, who = {};
    md.quests.forEach(function (q) {
      types[q.type] = (types[q.type] || 0) + 1;
      (q.audience || []).forEach(function (a) { if (["any", "group", "quest_giver"].indexOf(a) < 0) who[a] = (who[a] || 0) + 1; });
    });
    function opts(first, n) {
      return '<option value="">' + first + '</option>' + Object.keys(n).sort().map(function (k) {
        return '<option value="' + esc(k) + '">' + esc(pretty(k)) + " (" + n[k] + ")</option>"; }).join("");
    }
    $("f-type").innerHTML = opts("All quest types", types);
    $("f-who").innerHTML = opts("For any dino", who);
    $("f-share").value = ""; $("f-avail").value = "";
    $("f-who").hidden = $("f-avail").hidden = !Object.keys(who).length;     // the old maps do not have these facts
    filters = {}; resultLimit = 30;
  }
  function renderLayers() {
    var text = $("layer-search").value, groups = QS.layerGroups(md, text), on = {}, html = "";
    st.layers.forEach(function (k) { on[k] = 1; });
    groups.forEach(function (g) {
      var n = g.keys.filter(function (k) { return on[k]; }).length;
      html += '<details data-group="' + esc(g.name) + '"' + (text.trim() || openGroups[g.name] ? " open" : "") + '><summary>' +
        '<input type="checkbox" data-all="1" title="Show / hide all of ' + esc(g.name) + '"' + (n === g.keys.length ? " checked" : "") +
        (n && n < g.keys.length ? ' data-some="1"' : "") + '><span class="k-name">' + esc(g.name) + '</span><span class="k-count">' +
        (n ? n + " of " : "") + g.keys.length + '</span></summary>';
      g.keys.forEach(function (k) {
        html += '<label class="kind"><input type="checkbox" data-layer="' + esc(k) + '"' + (on[k] ? " checked" : "") + '>' + iconHtml(k) +
          '<span class="k-name">' + esc(md.layers[k].name) + '</span><span class="k-count">' + md.layers[k].points.length + '</span></label>';
      });
      html += "</details>";
    });
    $("layer-groups").innerHTML = html;
    Array.prototype.forEach.call($("layer-groups").querySelectorAll("[data-some]"), function (e) { e.indeterminate = true; });
    $("layer-count").textContent = !groups.length ? "No item matches." : st.layers.length ? st.layers.length + " layers on" : "";
    if (window.OQMTerrain && OQMTerrain.syncPanel) OQMTerrain.syncPanel(md);
    if (window.OQMRoute && OQMRoute.decorateLayers) OQMRoute.decorateLayers();   // zoom-to-all button on every item
  }
  function renderSearch() {
    var text = $("quest-search").value, r = QS.search(md, text, resultLimit, filters), html = "";
    r.shown.forEach(function (q) {
      var items = [];
      q.tasks.forEach(function (t) { t.items.forEach(function (it) { if (it.kinds.length) items.push((it.count ? it.count + " " : q.system ? "" : "? ") + it.name); }); });
      html += '<div class="result" data-q="' + esc(q.id) + '"><strong>' + esc(q.name) + '</strong> ' + badgesHtml(q, true) + '<span>' +
        esc(metaOf(q)) + '</span><small>' +
        esc(items.join(" · ")) + '</small><div class="r-actions"><button class="small" data-act="set">' +
        (replaceOld ? "Replace with this" : "Show this quest") + '</button>' +
        (replaceOld ? "" : '<button class="small quiet" data-act="add">+ Add quest</button>') + '</div></div>';
    });
    $("search-results").innerHTML = html;
    var searching = text.trim() || Object.keys(filters).some(function (k) { return filters[k]; });
    $("search-count").textContent = searching ? r.total + " quests" + (r.total > r.shown.length ? " (first " + r.shown.length + " shown)" : "") : "";
    $("search-more").hidden = r.total <= r.shown.length;
  }
  function renderLegend() {
    var html = "";
    Object.keys(CAT.shell_kinds || {}).forEach(function (k) {
      var L = md.layers[(md.shell_layers || {})[k] || k], st2 = CAT.shell_kinds[k], kd = (CAT.kinds || {})[k];
      var svgKey = (md.shell_layers || {})[k] || k;
      if (cur === "gondwa_tlc" && md.layers[svgKey]) {
        html += '<div class="kind"><img class="mk" src="assets/icons/' + esc(svgKey) + '.svg" alt="" style="border-color:' + esc(st2.ring) + '">'
          + '<span class="k-name">' + esc(st2.label) + '</span><span class="k-count">' + (L ? L.points.length + " on " + md.name : "not on " + md.name) + "</span></div>";
        return;
      }
      var iconPath = (L && L.icon) || (kd && kd.icon);
      if (!iconPath) return;
      html += '<div class="kind"><img src="data/' + esc(iconPath) + '" alt="" style="border-color:' + esc(st2.ring) + '"><span class="k-name">' +
        esc(st2.label) + '</span><span class="k-count">' + (L ? L.points.length + " on " + md.name : "not on " + md.name) + "</span></div>";
    });
    $("legend").innerHTML = html;
  }

  function apply(newState, msg) {
    st = newState; areaCache = {}; saveState(); renderPanel(); redraw();
    if (msg) status(msg);
  }
  function doRefresh(qid) {
    var before = st.active.slice();
    var fresh = QS.refresh(st, md);
    var dropped = before.filter(function (x) { return fresh.active.indexOf(x) < 0; }).length;
    apply(fresh, "Refreshed " + fresh.active.length + " quest" + (fresh.active.length === 1 ? "" : "s") +
      (dropped ? " (" + dropped + " no longer in the quest data, removed)" : "") + " at " + new Date().toLocaleTimeString() + ".");
    if (qid && fresh.active.indexOf(qid) >= 0) fitQuest(qid); else if (fresh.active.length) fitQuest(fresh.active[0]);
  }
  function setQuest(qid, add) {
    var q = md.quests.filter(function (x) { return x.id === qid; })[0]; if (!q) return;
    var ns;
    if (replaceOld) ns = QS.refresh(st, md, { replaceWith: qid, replaceOld: replaceOld });
    else if (add) ns = QS.add(st, qid);
    else ns = QS.refresh(st, md, { replaceWith: qid });
    replaceOld = null;
    $("quest-search").value = "";
    apply(ns, "Showing " + q.name + (q.location ? " (" + q.location + ")" : "") + ".");
    fitQuest(qid);
  }

  function setLayerKeys(keys, on) { st = QS.setLayers(st, keys, on); saveState(); renderLayers(); redraw(); }

  // ------------------------------------------------------------------ discovered POIs (TT-86)
  function loadDiscovered() { discovered = DISC ? DISC.load(safeStorage(), cur) : {}; updateDiscoveredCount(); }
  function safeStorage() { try { return window.localStorage; } catch (e) { return null; } }
  function saveDiscovered() { if (DISC) DISC.save(safeStorage(), cur, discovered); updateDiscoveredCount(); }
  function discoveredCount() {
    if (!md || !md.regions) return "";
    var n = md.regions.filter(function (r) { return discovered[r.id]; }).length;
    return "Discovered POIs: " + n + " of " + md.regions.length;
  }
  function updateDiscoveredCount() {
    var e = $("discovered-count"); if (e) e.textContent = discoveredCount();
    if (window.OQMTerrain && OQMTerrain.syncPanel) OQMTerrain.syncPanel(md);
  }
  // Auto-discover: a live position / quest report that names the POI (or a locked position inside it) marks it discovered.
  function autoDiscover(poiId, poiName, x, y) {
    if (!DISC || !md || !md.regions) return;
    var r = DISC.resolve(md.regions, poiId, poiName);
    if (!r && isFinite(x) && isFinite(y)) r = findPoiAt(x, y);
    if (r && DISC.mark(discovered, r)) { saveDiscovered(); redraw(); }
  }

  // ------------------------------------------------------------------ live dot (launcher /api/position), /api/quests, pins, and /mapbug paste
  function liveBase() { return location.protocol.indexOf("http") === 0 ? "" : "http://127.0.0.1:" + LIVE_PORT; }
  function updatePlayerReadout() {
    var p = players[cur];
    if (!p) {
      $("player-poi").textContent = "\u2014";
      $("player-world-xy").textContent = "\u2014";
      return;
    }
    var poi = p.poiName || (findPoiAt(p.x, p.y) || {}).name || "Outside POI";
    var w = (p.worldX != null && p.worldY != null) ? [p.worldX, p.worldY] : toWorld(p.x, p.y);
    $("player-poi").textContent = poi;
    $("player-world-xy").textContent = w ? (Math.round(w[0]) + ", " + Math.round(w[1])) : (p.x.toFixed(1) + ", " + p.y.toFixed(1));
  }
  // TT-91: heading in degrees, 0 = east / screen right, clockwise (screen y grows downward) = UE yaw, which is what
  // /api/position sends. atan2(dy, dx) gives exactly that convention for a movement vector.
  var MOVE_HEADING_MIN = 0.25;                                    // map units (~4 m) before movement sets the facing
  function resolveHeading(p, x, y, heading) {
    if (heading != null && isFinite(heading)) return { heading: Number(heading), from: "minimap" };
    if (p && p.x != null) {
      var dx = x - p.x, dy = y - p.y, moved = Math.hypot(dx, dy);
      if (moved >= MOVE_HEADING_MIN && moved <= 25) return { heading: Math.atan2(dy, dx) * 180 / Math.PI, from: "movement" };
    }
    if (p && p.heading != null && isFinite(p.heading)) return { heading: p.heading, from: "last" };
    return { heading: null, from: "none" };
  }
  function setPlayer(x, y, heading, source, extra) {
    var p = players[cur] || (players[cur] = { trail: [] });
    var jump = p.x != null ? Math.hypot(p.x - x, p.y - y) : 0;
    if (jump > 25) p.trail = [];                                 // teleport / new map: start a new trail
    var rh = resolveHeading(p, x, y, heading);
    p.headingFrom = rh.from;
    p.x = x; p.y = y; p.heading = rh.heading; p.t = Date.now(); p.source = source; p.stale = false;
    p.worldX = extra && extra.world_x != null ? extra.world_x : null;
    p.worldY = extra && extra.world_y != null ? extra.world_y : null;
    p.poiName = extra && extra.poi_name ? extra.poi_name : null;
    p.poiId = extra && extra.poi_id ? extra.poi_id : null;
    if (source === "minimap" || (extra && (extra.poi_id || extra.poi_name))) autoDiscover(p.poiId, p.poiName, x, y);
    var lastPt = p.trail.length ? p.trail[p.trail.length - 1] : null;
    if (!lastPt || Math.hypot(lastPt[0] - x, lastPt[1] - y) >= 0.15) {
      p.trail.push([x, y]);
      if (p.trail.length > 5000) p.trail.shift();
    }
    updatePlayerReadout();
    if (window.OQMGPS && OQMGPS.updateHud) OQMGPS.updateHud();   // TT-94: live distance / turn cue every position tick
    if (window.OQMRoute && OQMRoute.tick) OQMRoute.tick();       // nearest + route from the new position
    if ($("auto-center").checked) { panTarget = { x: x, y: y }; redraw(); } else redraw();
  }
  function poll() {
    if (!live.on) return;
    var started = Date.now();
    fetch(liveBase() + "/api/position?map=" + encodeURIComponent(cur), { cache: "no-store" })
      .then(function (r) { return r.json(); })
      .then(function (j) {
        live.fails = 0;
        if (j.map && j.map !== cur) return;                      // answer for the map that was open before a switch
        live.locked = !!j.locked;
        if (j.ok && isFinite(j.x) && isFinite(j.y)) {
          setPlayer(j.x, j.y, j.heading, "minimap", j);
          var msTxt = j.ms != null ? " · " + j.ms + " ms" : "";
          $("live-status").textContent = "Live (" + Math.round((j.score || 0) * 100) + "% match" + msTxt + ")";
        } else {
          if (players[cur]) { players[cur].stale = true; redraw(); }
          $("live-status").textContent = j.message || "Waiting for Path of Titans...";
        }
      })
      .catch(function () {
        live.fails++;
        live.locked = false;
        $("live-status").textContent = "Waiting for launcher (\"Open Quest Map.bat\")." + (live.fails > 2 ? " Not reachable yet." : "");
      })
      .then(function () {
        if (!live.on) return;
        var targetMs = live.locked ? Math.max(40, Math.round(1000 / prefs.syncSpeed)) : 1000;
        live.timer = setTimeout(poll, Math.max(25, targetMs - (Date.now() - started)));
      });
  }
  function setLive(on) {
    live.on = on; clearTimeout(live.timer);
    if (!on) live.locked = false;
    $("live-toggle").textContent = on ? "Stop live dot" : "Start live dot";
    $("live-toggle").className = on ? "live-on" : "";
    $("live-status").textContent = on ? "Waiting for Path of Titans..." : "Live dot is off.";
    if (on) poll();
  }

  function pollQuests(force) {
    if (!autoQuest.on && !force) return;
    var started = Date.now();
    var url = liveBase() + "/api/quests?map=" + encodeURIComponent(cur) + (force ? "&force=1" : "");
    fetch(url, { cache: "no-store" })
      .then(function (r) { return r.json(); })
      .then(function (j) {
        if (j.map && j.map !== cur) return;
        if (!j.ok) {
          $("auto-quest-status").textContent = j.message || "Quest OCR unavailable.";
          return;
        }
        if (j.poi_id || j.poi_name) autoDiscover(j.poi_id, j.poi_name);
        var nextMeta = {};
        (j.quests || []).forEach(function (q) {
          nextMeta[q.id] = q;
          // Hoard quests have no items in the catalog; the HUD list names the collectibles.
          if (q.marker_kinds && q.marker_kinds.length && md && md.quests) {
            var cat = md.quests.filter(function (x) { return x.id === q.id; })[0];
            if (cat) {
              var hasKinds = (cat.tasks || []).some(function (t) { return (t.items || []).some(function (it) { return it.kinds && it.kinds.length; }); });
              if (!hasKinds) {
                cat.tasks = [{ type: cat.type || "hoard", name: cat.name, count: null, items: q.marker_kinds.map(function (k) {
                  var L = (md.layers || {})[k] || {};
                  return { id: k, name: L.name || k, count: null, diets: [], kinds: [k], kinds_from: "hud" };
                }) }];
              }
            }
          }
        });
        var prevActive = JSON.stringify(st.active);
        var prevAuto = JSON.stringify(st.auto || []);
        var prevMeta = JSON.stringify(autoQuest.meta);
        autoQuest.meta = nextMeta;
        if (j.hud_visible !== false || force) {
          var ns = QS.syncAuto(st, j.active_ids || [], md);
          if (JSON.stringify(ns.active) !== prevActive || JSON.stringify(ns.auto) !== prevAuto) {
            st = ns; areaCache = {}; saveState(); renderPanel(); redraw();
          } else if (JSON.stringify(nextMeta) !== prevMeta) {
            renderPanel();
          }
        }
        var names = (j.quests || []).map(function (q) { return q.name + (q.progress ? " (" + q.progress + ")" : ""); });
        if (j.hud_visible === false) {
          $("auto-quest-status").textContent = "HUD hidden (menu/map); keeping " + names.length + " quest" + (names.length === 1 ? "" : "s") + ".";
        } else if (names.length) {
          $("auto-quest-status").textContent = "Detected (" + (j.ms || 0) + " ms): " + names.join(" · ");
        } else {
          $("auto-quest-status").textContent = "Scanning HUD (" + (j.ms || 0) + " ms): no active quests found.";
        }
      })
      .catch(function () {
        $("auto-quest-status").textContent = "Quest OCR needs the launcher (\"Open Quest Map.bat\").";
      })
      .then(function () {
        if (autoQuest.on && !force) {
          autoQuest.timer = setTimeout(function () { pollQuests(false); }, Math.max(500, 1500 - (Date.now() - started)));
        }
      });
  }
  function setAutoQuests(on) {
    autoQuest.on = !!on;
    prefs.autoQuests = autoQuest.on;
    savePrefs();
    clearTimeout(autoQuest.timer);
    var btn = $("auto-quest-toggle");
    btn.textContent = "Auto-detect quests: " + (autoQuest.on ? "On" : "Off");
    btn.className = "auto-btn" + (autoQuest.on ? " on" : "");
    $("auto-quest-status").textContent = autoQuest.on ? "Starting quest OCR..." : "Auto-detect is off.";
    if (autoQuest.on) pollQuests(false);
  }

  function renderPins() {
    var pins = curPins(), html = "";
    pins.forEach(function (pin) {
      html += '<div class="pin-row" data-pin="' + esc(pin.id) + '"><span class="pin-go" title="Zoom to pin">' +
        esc(pin.label) + ' (' + pin.x.toFixed(0) + ', ' + pin.y.toFixed(0) + ')</span>' +
        '<button class="small quiet" data-rm-pin="' + esc(pin.id) + '" title="Remove pin">&times;</button></div>';
    });
    $("pins-list").innerHTML = html;
  }
  function addPinAt(ux, uy) {
    var pins = curPins();
    var def = "Pin " + (pins.length + 1);
    var label = window.prompt("Label for personal pin:", def);
    if (label === null) return;
    pins.push({ id: "p" + Date.now() + "_" + Math.floor(Math.random() * 1000), x: +ux.toFixed(2), y: +uy.toFixed(2), label: label.trim() || def });
    savePins(); renderPins(); redraw();
  }
  function removePinById(id) {
    pinsByMap[cur] = curPins().filter(function (p) { return p.id !== id; });
    savePins(); renderPins(); redraw();
  }
  function setDropPinMode(on) {
    dropPinMode = !!on;
    $("drop-pin-btn").className = "small " + (dropPinMode ? "pin-active" : "quiet");
    $("drop-pin-btn").textContent = dropPinMode ? "Click map..." : "+ Drop pin";
    canvas.classList.toggle("pin-mode", dropPinMode);
  }
  function parseMapbug(text) {
    var num = "([-+]?(?:\\d+(?:\\.\\d*)?|\\.\\d+))";
    var m = new RegExp("x\\s*=\\s*" + num + "\\s*,?\\s*y\\s*=\\s*" + num, "i").exec(text || "");
    if (!m) return null;
    var b = md.bounds, wx = +m[1], wy = +m[2];
    return [(wx - b.min_x) / (b.max_x - b.min_x) * 500, (wy - b.min_y) / (b.max_y - b.min_y) * 500];
  }

  // ------------------------------------------------------------------ events
  function bind() {
    $("map-select").onchange = function () { replaceOld = null; setMap(this.value); };
    $("refresh-all").onclick = function () { doRefresh(); };
    $("clear-all").onclick = function () { replaceOld = null; apply(QS.clear(st), "Cleared."); };
    $("quest-search").oninput = function () { resultLimit = 30; renderSearch(); };
    [["f-type", "type"], ["f-share", "share"], ["f-who", "who"], ["f-avail", "avail"]].forEach(function (f) {
      $(f[0]).onchange = function () { filters[f[1]] = this.value; resultLimit = 30; renderSearch(); };
    });
    $("search-more").onclick = function () { resultLimit += 60; renderSearch(); };
    $("layer-search").oninput = renderLayers;
    $("layers-off").onclick = function () { setLayerKeys(st.layers.slice(), false); };
    $("layer-groups").onchange = function (e) {
      var key = e.target.getAttribute("data-layer"), box = e.target.closest("details");
      if (key) { setLayerKeys([key], e.target.checked); return; }
      if (e.target.getAttribute("data-all")) {
        setLayerKeys(Array.prototype.map.call(box.querySelectorAll("[data-layer]"), function (x) { return x.getAttribute("data-layer"); }), e.target.checked);
      }
    };
    $("layer-groups").addEventListener("toggle", function (e) {
      if (!$("layer-search").value.trim()) openGroups[e.target.getAttribute("data-group")] = e.target.open;
    }, true);
    $("active").onclick = function (e) {
      var kind = e.target.closest(".kind"), btn = e.target.closest("button"), card = e.target.closest(".quest-card");
      if (kind) { apply(QS.toggleKind(st, kind.getAttribute("data-kind"))); return; }
      if (!btn || !card) return;
      var qid = card.getAttribute("data-q"), act = btn.getAttribute("data-act");
      if (act === "refresh") doRefresh(qid);
      else if (act === "remove") apply(QS.remove(st, qid), "Removed.");
      else if (act === "zoom") fitQuest(qid);
      else if (act === "replace") { replaceOld = qid; renderPanel(); $("quest-search").focus(); status("Search for the new quest and click \"Replace with this\"."); }
    };
    $("search-results").onclick = function (e) {
      var btn = e.target.closest("button"), card = e.target.closest(".result"); if (!card) return;
      setQuest(card.getAttribute("data-q"), btn && btn.getAttribute("data-act") === "add");
    };
    $("auto-quest-toggle").onclick = function () { setAutoQuests(!autoQuest.on); };
    $("detect-quests-now").onclick = function () { pollQuests(true); };
    $("live-toggle").onclick = function () { setLive(!live.on); };
    $("center-me").onclick = function () { var p = players[cur]; if (p) { panTarget = null; centerOn(p.x, p.y); } };
    $("recenter-btn").onclick = function () {
      $("auto-center").checked = true; prefs.autoCenter = true; savePrefs();
      $("recenter-btn").hidden = true;
      var p = players[cur]; if (p) { panTarget = { x: p.x, y: p.y }; redraw(); }
    };
    $("auto-center").onchange = function () {
      prefs.autoCenter = this.checked; savePrefs();
      if (this.checked) { $("recenter-btn").hidden = true; var p = players[cur]; if (p) { panTarget = { x: p.x, y: p.y }; redraw(); } }
      else panTarget = null;
    };
    $("sync-speed").oninput = function () {
      prefs.syncSpeed = Math.max(1, Math.min(15, parseInt(this.value, 10) || 6));
      $("sync-speed-val").textContent = prefs.syncSpeed + "/s";
      savePrefs();
    };
    $("trail-mode").onchange = function () { prefs.trailMode = this.value; savePrefs(); redraw(); };
    $("auto-start-live").onchange = function () { prefs.autoStartLive = this.checked; savePrefs(); };
    $("colored-dots").onchange = function () { prefs.coloredDots = this.checked; savePrefs(); redraw(); };
    $("high-vis").onchange = function () { prefs.highVis = this.checked; savePrefs(); redraw(); };
    if ($("marker-size")) $("marker-size").oninput = function () {
      prefs.markerSize = clampMarkerSize(this.value);
      $("marker-size-val").textContent = prefs.markerSize.toFixed(2).replace(/0$/, "") + "x";
      savePrefs(); redraw();
    };
    $("drop-pin-btn").onclick = function () { setDropPinMode(!dropPinMode); };
    $("clear-pins-btn").onclick = function () { pinsByMap[cur] = []; savePins(); renderPins(); redraw(); };
    $("pins-list").onclick = function (e) {
      var rm = e.target.getAttribute("data-rm-pin");
      if (rm) { removePinById(rm); return; }
      var row = e.target.closest(".pin-row");
      if (!row) return;
      var pin = curPins().filter(function (p) { return p.id === row.getAttribute("data-pin"); })[0];
      if (pin) { panTarget = null; centerOn(pin.x, pin.y); }
    };
    $("mapbug").onkeydown = function (e) {
      if (e.key !== "Enter") return;
      var u = parseMapbug(this.value);
      if (!u) { $("live-status").textContent = "Paste a /mapbug value like (X=-47380,Y=21623,Z=-13228)."; return; }
      setPlayer(u[0], u[1], null, "mapbug"); $("live-status").textContent = "Plotted /mapbug at " + u[0].toFixed(1) + ", " + u[1].toFixed(1) + ".";
    };
    $("mapbug").onpaste = function () { var el = this; setTimeout(function () { el.onkeydown({ key: "Enter" }); }, 0); };

    var drag = null;
    canvas.onmousedown = function (e) {
      if (e.button !== 0) return;
      if (e.shiftKey || dropPinMode) {
        var r = canvas.getBoundingClientRect(), u = toUnits(e.clientX - r.left, e.clientY - r.top);
        if (u[0] >= 0 && u[0] <= 500 && u[1] >= 0 && u[1] <= 500) { addPinAt(u[0], u[1]); setDropPinMode(false); }
        return;
      }
      drag = { x: e.clientX, y: e.clientY, ox: view.ox, oy: view.oy, moved: false };
      canvas.classList.add("dragging");
    };
    window.addEventListener("mouseup", function (e) {
      if (drag && !drag.moved) {
        var r = canvas.getBoundingClientRect(), px = e.clientX - r.left, py = e.clientY - r.top;
        var hit = curPins().filter(function (pin) {
          var X = view.ox + pin.x * view.scale, Y = view.oy + pin.y * view.scale;
          return Math.hypot(px - X, py - (Y - 14)) <= 16;
        })[0];
        if (hit) { removePinById(hit.id); status("Removed pin \"" + hit.label + "\"."); }
        else if (window.OQMGPS && OQMGPS.showPopup) {          // TT-94: click a marker / nesting spot -> popup with "GPS here"
          var r2 = canvas.getBoundingClientRect(), cx = e.clientX - r2.left, cy = e.clientY - r2.top;
          var mh = hitAt(cx, cy);
          if (mh && !mh.pinId) { hideMarkerTip(); OQMGPS.showPopup(cx, cy, mh); }
        }
        else if (DISC && window.OQMTerrain && OQMTerrain.poiLabelAt) {
          var poiHit = OQMTerrain.poiLabelAt(px, py);
          if (poiHit && poiHit.id) {
            var now = DISC.toggle(discovered, poiHit.id);
            saveDiscovered(); redraw();
            status(poiHit.name + (now ? " marked discovered." : " marked undiscovered."));
          }
        }
      }
      drag = null; canvas.classList.remove("dragging");
    });
    window.addEventListener("mousemove", function (e) {
      var r = canvas.getBoundingClientRect(), u = toUnits(e.clientX - r.left, e.clientY - r.top);
      if (u[0] >= 0 && u[0] <= 500 && u[1] >= 0 && u[1] <= 500) {
        var poi = findPoiAt(u[0], u[1]);
        $("coords").textContent = u[0].toFixed(1) + ", " + u[1].toFixed(1) + (poi ? " · " + poi.name : "");
      }
      // buttons and panels sitting on top of the map (#map-tools, popups, GPS bar) are not the map: no hover box behind them
      var overMap = !e.target || e.target === canvas;
      if (!drag && overMap) showMarkerTip(e.clientX - r.left, e.clientY - r.top);
      else hideMarkerTip();
      if (!drag) return;
      var dist = Math.hypot(e.clientX - drag.x, e.clientY - drag.y);
      if (dist > 4) drag.moved = true;
      view.ox = drag.ox + e.clientX - drag.x; view.oy = drag.oy + e.clientY - drag.y;
      if ($("auto-center").checked && live.on && dist > 5) {
        $("auto-center").checked = false;
        panTarget = null;
        $("recenter-btn").hidden = false;
      }
      redraw();
    });
    canvas.addEventListener("wheel", function (e) {
      e.preventDefault();
      var r = canvas.getBoundingClientRect(), px = e.clientX - r.left, py = e.clientY - r.top, u = toUnits(px, py);
      view.scale = Math.max(0.5, Math.min(60, view.scale * Math.pow(1.0015, -e.deltaY)));
      view.ox = px - u[0] * view.scale; view.oy = py - u[1] * view.scale; redraw();
    }, { passive: false });
    window.addEventListener("resize", resize);
    window.addEventListener("storage", function (e) { if (e.key === QS.STORAGE_KEY) { st = QS.refresh(QS.load(e.newValue, cur, md), md); renderPanel(); redraw(); } });
  }

  // ------------------------------------------------------------------ start (URL hash: #map=gondwa_tlc&quest=<id>&layers=clams,kelp&player=x,y,yaw)
  function start() {
    if (window.OQMTerrain) OQMTerrain.mount(redraw, function () { return md; }, {
      layersOn: function () { return (st && st.layers) || []; },
      setLayers: function (keys, on) { setLayerKeys(keys.filter(function (k) { return md.layers[k]; }), on); OQMTerrain.syncPanel(md); },
      resetDiscovered: function () { if (DISC) DISC.reset(discovered); saveDiscovered(); redraw(); status("Discovered POIs reset."); },
      discoveredCount: discoveredCount
    });
    if (!QS || !DATA || !Object.keys(DATA).length) {
      $("loading").textContent = "Map data not built yet. Double-click \"Open Quest Map.bat\" (or run build_data.py)."; return;
    }
    loadPrefs(); loadPins();
    $("sync-speed").value = String(prefs.syncSpeed);
    $("sync-speed-val").textContent = prefs.syncSpeed + "/s";
    $("trail-mode").value = prefs.trailMode;
    $("auto-center").checked = !!prefs.autoCenter;
    $("auto-start-live").checked = !!prefs.autoStartLive;
    $("colored-dots").checked = !!prefs.coloredDots;
    $("high-vis").checked = !!prefs.highVis;
    if ($("marker-size")) {
      $("marker-size").value = String(prefs.markerSize);
      $("marker-size-val").textContent = prefs.markerSize.toFixed(2).replace(/0$/, "") + "x";
    }
    bind(); resize();
    var h = {};
    location.hash.replace(/^#/, "").split("&").forEach(function (kv) { var p = kv.split("="); if (p[0]) h[p[0]] = decodeURIComponent(p[1] || ""); });
    var saved = null; try { saved = JSON.parse(readSaved() || "null"); } catch (e) { saved = null; }
    setMap(QS.startMap(h.map, saved, DATA));
    if (h.layers) setLayerKeys(h.layers.split(",").filter(function (k) { return md.layers[k]; }), true);
    if (h.quest) setQuest(h.quest);
    if (h.player) { var p = h.player.split(",").map(Number); if (p.length >= 2) setPlayer(p[0], p[1], p.length > 2 ? p[2] : null, "url"); }
    if (h.view) {                                   // TT-90: #view=scale,cx,cy (map units) for screenshots / shared views
      var v = h.view.split(",").map(Number);
      if (v.length >= 3 && v.every(isFinite)) { panTarget = null; $("auto-center").checked = false; view.scale = Math.max(0.5, Math.min(60, v[0])); centerOn(v[1], v[2]); }
    }
    if (h.player && h.quest) { $("auto-center").checked = false; panTarget = null; fitQuest(h.quest); }
    if (h.live === "1" || prefs.autoStartLive) setLive(true);
    if (prefs.autoQuests) setAutoQuests(true);
    window.__oqm = { state: function () { return st; }, wanted: function () { return QS.wanted(st, md); }, setMap: setMap, setQuest: setQuest,
                     refresh: doRefresh, discovered: function () { return Object.keys(discovered); }, view: function () { return { scale: view.scale, ox: view.ox, oy: view.oy }; }, setPlayer: setPlayer,
                     setView: function (scale, cx, cy) { panTarget = null; view.scale = Math.max(0.5, Math.min(60, scale)); centerOn(cx, cy); },
                     player: function () { return players[cur] || null; }, resolveHeading: resolveHeading,
                     nesting: function () { return window.OQMNesting || null; }, ready: function () { var im = images[cur]; return !!(im && im.complete && im.naturalWidth); } };
    requestAnimationFrame(loop);
  }
  if (window.OQMNesting && OQMNesting.mount) {
    OQMNesting.mount({
      mapData: function () { return md; }, current: function () { return cur; },
      layersOn: function () { return (st && st.layers) || []; },
      setLayers: function (keys, on) { setLayerKeys(keys.filter(function (k) { return md.layers[k]; }), on); },
      player: function () { return players[cur] || null; },
      poiAt: function (x, y) { var r = findPoiAt(x, y); return r ? r.name : null; },
      focus: function (x, y, scale) {
        $("auto-center").checked = false; panTarget = null;
        if (live.on) $("recenter-btn").hidden = false;
        view.scale = Math.max(0.5, Math.min(60, scale)); centerOn(x, y);
      },
      viewScale: function () { return view.scale; }, redraw: redraw
    });
    nestMounted = true;
  }
  if (window.OQMRoute && OQMRoute.mount) {
    OQMRoute.mount({
      current: function () { return cur; },
      bounds: function () { return md && md.bounds; },
      player: function () { return players[cur] || null; },
      wanted: function () { return md && st ? QS.wanted(st, md) : []; },
      layerPoints: function (k) { return md && md.layers[k] ? md.layers[k].points : []; },
      inArea: inArea,
      redraw: redraw,
      resize: resize,
      fit: function (x0, y0, x1, y1) { panTarget = null; fitBox(x0, y0, x1, y1); },
      showLayer: function (k) { if (md.layers[k] && st.layers.indexOf(k) < 0) setLayerKeys([k], true); },
      status: status
    });
    OQMRoute.refresh();
  }
  if (window.OQMGPS && OQMGPS.mount) {
    OQMGPS.mount({
      current: function () { return cur; },
      player: function () { return players[cur] || null; },
      bounds: function () { return md && md.bounds; },
      poiAt: function (x, y) { var r = findPoiAt(x, y); return r ? r.name : null; },
      toUnits: toUnits,
      size: size,
      viewScale: function () { return view.scale; },
      redraw: redraw,
      resize: resize,
      hideTip: hideMarkerTip,
      hitAt: hitAt,
      dropPin: addPinAt,
      removePin: removePinById,
      focus: function (x, y, scale) {
        $("auto-center").checked = false; panTarget = null;
        if (live.on) $("recenter-btn").hidden = false;
        view.scale = Math.max(0.5, Math.min(60, scale)); centerOn(x, y);
      },
      fitBox: function (x0, y0, x1, y1) {
        $("auto-center").checked = false; panTarget = null;
        if (live.on) $("recenter-btn").hidden = false;
        fitBox(x0 - 6, y0 - 6, x1 + 6, y1 + 6, 90);
      }
    });
  }
  start();
})();
