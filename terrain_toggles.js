/* J1003: Detailed Terrain + Map Display & Quick Toggles for the offline quest map.
 * Loaded before app.js. app.js calls the small hooks below; everything else lives here.
 * Plain JS, no internet. Works in the browser and under node (tests). */
(function (root) {
  "use strict";
  var KEY = "oqm-display-v1";
  var OPTIONS = [
    { id: "terrain", label: "Detailed Terrain", def: true, terrainOnly: true },
    { id: "poiNames", label: "POI Names", def: true },
    { id: "poiBounds", label: "POI Boundaries", def: true },
    { id: "water", label: "Drinkable Water", def: true, highlight: true,
      hint: "Highlights drinkable lakes & rivers (darker where covered)" },   // TT-90: polygon highlight, no icons
    { id: "caves", label: "Caves", def: true, layers: ["home_caves", "home_cave_exits", "burrow_caves"] },
    { id: "landmarks", label: "Landmarks & Key Structures", def: true,
      layers: ["waystones", "waystone_stars", "quest_givers", "delivery_points", "geode_delivery_points", "scenic_views", "location_discovery", "rest_spots"] },
    { id: "food", label: "Fruits, Berries & Food", def: true,
      layers: ["berries", "melons", "lychee", "cactus", "carcasses", "fish_spawners", "critter_burrows", "ant_hills", "termite_mounds", "salt_rocks"] }
  ];

  // TT-86: Food / Metabolism groups. Every key below is a real Gondwa TLC marker layer (checked by tests).
  var METABOLISM = [
    { id: "m_fruit", label: "Berry / Fruit (Herbivore)",
      layers: ["berries", "melons", "lychee", "cactus"] },
    { id: "m_forager", label: "Forager (Roots, Nuts, Mushrooms, Flowers)",
      layers: ["roots", "acorns", "pinecones", "nypa_seeds", "amanita", "armillaria", "cave_mushrooms", "death_caps",
               "mushrooms_other", "shelf_mushrooms", "canna_flowers", "coneflowers", "daisies", "lilies", "rafflesia",
               "red_ginger", "yarrow", "algae", "kelp", "lakeweed", "reeds", "moss_balls", "snake_weed", "branches",
               "peeling_bark", "sky_moss", "waterlogged_moss", "coastal_lichen"] },
    { id: "m_meat", label: "Meat / Carcasses (Carnivore)",
      layers: ["carcasses", "critter_burrows", "albino_critters", "curious_dens", "bones"] },
    { id: "m_scavenger", label: "Scavenger (Carrion & Bones)",
      layers: ["carcasses", "bones", "shark_jaws", "diseased_fish", "salt_rocks"] },
    { id: "m_fish", label: "Fisher / Piscivore (Fish & Aquatic)",
      layers: ["fish_spawners", "fish_targets", "krill", "diseased_fish", "jellyfish", "cuttlefish", "frog_eggs",
               "shark_eggs", "lake_sponge", "coral", "barnacles", "starfish", "turtle_shell", "clams", "seashells",
               "spiny_conch", "limpets", "periwinkles", "colorful_shells", "pearlescent_shells", "pearls", "sand_dollars",
               "crayfish_molts"] },
    { id: "m_insect", label: "Insectivore (Insects & Burrows)",
      layers: ["ant_hills", "termite_mounds", "beetles", "cicadas", "dragonfly_sheds", "fire_moths", "mosquito_swarms",
               "cocoons", "grubby_logs", "butterfly_rocks", "snake_sheds", "critter_burrows"] },
    { id: "m_salt", label: "Salt & Minerals",
      layers: ["salt_rocks", "water_minerals", "clay", "mud"] }
  ];
  // "Fruits, Berries & Food" = every food layer of every metabolism group.
  (function () {
    var food = OPTIONS.filter(function (o) { return o.id === "food"; })[0], seen = {};
    food.layers = [];
    METABOLISM.forEach(function (m) { m.layers.forEach(function (k) { if (!seen[k]) { seen[k] = 1; food.layers.push(k); } }); });
  })();
  function optionById(id) {
    return OPTIONS.concat(METABOLISM).filter(function (o) { return o.id === id; })[0] || null;
  }
  // Layers a quick toggle / metabolism button switches. Only keys that exist on the open map.
  function layersFor(id, md) {
    var o = optionById(id);
    if (!o || !o.layers) return [];
    var known = md && md.layers;
    return o.layers.filter(function (k) { return !known || known[k]; });
  }
  // A group toggle reads as ON only when every one of its layers is really switched on in the layer list.
  function groupOn(id, md, onLayers) {
    var keys = layersFor(id, md);
    if (!keys.length) return false;
    var on = {};
    (onLayers || []).forEach(function (k) { on[k] = 1; });
    return keys.every(function (k) { return on[k]; });
  }

  function defaults() {
    var s = {};
    OPTIONS.forEach(function (o) { s[o.id] = o.def; });
    return s;
  }
  function load(storage) {
    var s = defaults();
    try {
      var raw = storage && storage.getItem(KEY);
      var p = raw ? JSON.parse(raw) : null;
      if (p && typeof p === "object") OPTIONS.forEach(function (o) { if (typeof p[o.id] === "boolean") s[o.id] = p[o.id]; });
    } catch (e) { /* bad or blocked storage: defaults */ }
    return s;
  }
  function save(storage, state) {
    try { storage && storage.setItem(KEY, JSON.stringify(state)); } catch (e) { /* ignore */ }
  }
  function set(state, id, on) {
    if (OPTIONS.some(function (o) { return o.id === id; })) state[id] = !!on;
    return state;
  }
  function groupOf(key) {
    for (var i = 0; i < OPTIONS.length; i++) if (OPTIONS[i].layers && OPTIONS[i].layers.indexOf(key) >= 0) return OPTIONS[i].id;
    return null;
  }
  // TT-86: quick toggles now switch the real layer checkboxes on/off (see mount), so a layer that is on always draws.
  // Before, an unchecked quick toggle silently hid layers and a checked one never turned anything on.
  function layerVisible(state, key) {
    return true;
  }
  function hasTerrain(md) { return !!(md && md.terrain_image); }

  // Which z1 tiles touch the visible part of the map. Map units are 0..500.
  function visibleTiles(view, size, grid) {
    grid = grid || 8;
    var span = 500 / grid, out = [];
    var x0 = Math.max(0, (0 - view.ox) / view.scale), y0 = Math.max(0, (0 - view.oy) / view.scale);
    var x1 = Math.min(500, (size.w - view.ox) / view.scale), y1 = Math.min(500, (size.h - view.oy) / view.scale);
    if (x1 <= x0 || y1 <= y0) return out;
    var tx0 = Math.max(0, Math.floor(x0 / span)), ty0 = Math.max(0, Math.floor(y0 / span));
    var tx1 = Math.min(grid - 1, Math.ceil(x1 / span) - 1), ty1 = Math.min(grid - 1, Math.ceil(y1 / span) - 1);
    for (var ty = ty0; ty <= ty1; ty++) for (var tx = tx0; tx <= tx1; tx++) out.push({ x: tx, y: ty });
    return out;
  }
  function tileUrl(md, x, y) {
    var t = md && md.terrain_tiles && md.terrain_tiles.template;
    return t ? t.replace("{x}", x).replace("{y}", y) : null;
  }
  // Tiles help once the 4096 base is stretched past about 1 screen pixel per image pixel.
  function wantTiles(md, view, dpr) {
    if (!md || !md.terrain_tiles) return false;
    return 500 * view.scale * (dpr || 1) > 4096 * 0.75;
  }

  var api = { KEY: KEY, OPTIONS: OPTIONS, METABOLISM: METABOLISM, layersFor: layersFor, groupOn: groupOn, optionById: optionById, defaults: defaults, load: load, save: save, set: set, groupOf: groupOf,
              layerVisible: layerVisible, hasTerrain: hasTerrain, visibleTiles: visibleTiles, tileUrl: tileUrl, wantTiles: wantTiles };

  // ---------------------------------------------------------------- browser wiring
  if (typeof document !== "undefined") {
    var storage = null;
    try { storage = root.localStorage; } catch (e) { storage = null; }
    var state = load(storage);
    var terrainImgs = {};   // map -> Image (terrain base)
    var tiles = {};         // url -> Image
    var panel = null;

    function img(cache, key, url, redraw) {
      var im = cache[key];
      if (!im) {
        im = new Image();
        im.onload = function () { if (redraw) redraw(); };
        im.onerror = function () { im.failed = true; if (redraw) redraw(); };
        im.src = url;
        cache[key] = im;
      }
      return im;
    }
    function ready(im) { return !!(im && im.complete && im.naturalWidth && !im.failed); }

    api.state = function () { return state; };
    api.layerVisible = function (key) { return layerVisible(state, key); };

    // Draw the map background. Returns true when it drew the detailed terrain.
    api.drawBase = function (ctx, cur, md, view, clean, s, redraw, dpr) {
      if (!state.terrain || !hasTerrain(md)) return false;
      var base = img(terrainImgs, cur, "data/" + md.terrain_image, redraw);
      if (!ready(base)) {
        if (base.failed && ready(clean)) ctx.drawImage(clean, view.ox, view.oy, 500 * view.scale, 500 * view.scale);
        return !base.failed ? false : false;
      }
      ctx.imageSmoothingQuality = "high";
      ctx.drawImage(base, view.ox, view.oy, 500 * view.scale, 500 * view.scale);
      if (wantTiles(md, view, dpr)) {
        var grid = md.terrain_tiles.grid || 8, span = 500 / grid;
        visibleTiles(view, s, grid).forEach(function (t) {
          var url = tileUrl(md, t.x, t.y);
          var im = img(tiles, url, url, redraw);
          if (!ready(im)) return;
          var X = view.ox + t.x * span * view.scale, Y = view.oy + t.y * span * view.scale;
          var W = span * view.scale;
          ctx.drawImage(im, X, Y, W + 0.5, W + 0.5);
        });
      }
      return true;
    };

    function polysOf(r) { return r.polygons || (r.polygon ? [r.polygon] : []); }

    // TT-90: drinkable water = potservers-style polygon highlight (no icons). Bodies: light-blue fill + crisp outline,
    // even-odd so island holes stay dry. Covered parts (cave pools, water under rock) get a dark wash on top.
    var WATER_MAPS = { gondwa_tlc: 1, gondwa: 1 };
    var WATER_FILL = "rgba(108, 196, 240, 0.24)", WATER_LINE = "rgba(108, 196, 240, 0.95)", WATER_COVERED = "rgba(0, 0, 0, 0.30)";
    function waterPath(ctx, pieces, view) {
      ctx.beginPath();
      pieces.forEach(function (b) {
        (b.rings || []).forEach(function (ring) {
          var n = ring.length >> 1;
          if (n < 3) return;
          for (var i = 0; i < n; i++) {
            var X = view.ox + ring[2 * i] * view.scale, Y = view.oy + ring[2 * i + 1] * view.scale;
            if (i) ctx.lineTo(X, Y); else ctx.moveTo(X, Y);
          }
          ctx.closePath();
        });
      });
    }
    // TT-95: Gondwa TLC must not use the old-Gondwa potservers export (it marks Twisted Shallows salt as drinkable).
    api.waterData = function (cur) {
      if (cur === "gondwa_tlc") return root.OQM_WATER_TLC || null;
      return root.OQM_WATER || null;
    };
    api.waterOn = function (cur) { var W = api.waterData(cur); return !!WATER_MAPS[cur] && state.water !== false && !!(W && W.bodies); };
    api.drawWater = function (ctx, cur, view) {
      if (!api.waterOn(cur)) return false;
      var W = api.waterData(cur);
      ctx.save();
      ctx.lineJoin = "round";
      (W.bodies || []).forEach(function (b) {          // one path per body: even-odd only punches that body's own islands
        waterPath(ctx, [b], view);
        ctx.fillStyle = WATER_FILL; ctx.fill("evenodd");
        ctx.lineWidth = 1.5; ctx.strokeStyle = WATER_LINE; ctx.stroke();
      });
      if (W.covered && W.covered.length) {
        waterPath(ctx, W.covered, view);
        ctx.fillStyle = WATER_COVERED; ctx.fill("evenodd");
      }
      ctx.restore();
      return true;
    };

    var labelBoxes = [];          // POI label hit boxes from the last draw (canvas px)
    api.poiLabelAt = function (px, py) {
      for (var i = labelBoxes.length - 1; i >= 0; i--) {
        var b = labelBoxes[i];
        if (px >= b.x && px <= b.x + b.w && py >= b.y && py <= b.y + b.h) return b.region;
      }
      return null;
    };
    function roundRect(ctx, x, y, w, h, rr) {
      ctx.beginPath();
      ctx.moveTo(x + rr, y); ctx.lineTo(x + w - rr, y); ctx.arc(x + w - rr, y + rr, rr, -Math.PI / 2, Math.PI / 2);
      ctx.lineTo(x + rr, y + h); ctx.arc(x + rr, y + rr, rr, Math.PI / 2, -Math.PI / 2); ctx.closePath();
    }
    // TT-86: sharp POI names. Undiscovered = bold italic golden-amber + amber pill + star badge.
    // Discovered = calm silver-white + dark pill + check badge.
    api.drawPois = function (ctx, md, view, discovered, part) {
      labelBoxes = [];
      if (!md || !md.regions) return;
      var D = root.OQMDiscovery;
      if (state.poiBounds && part !== "names") {
        ctx.save();
        md.regions.forEach(function (r) {
          ctx.beginPath();
          polysOf(r).forEach(function (poly) {
            poly.forEach(function (p, i) {
              var X = view.ox + p[0] * view.scale, Y = view.oy + p[1] * view.scale;
              if (i) ctx.lineTo(X, Y); else ctx.moveTo(X, Y);
            });
            ctx.closePath();
          });
          ctx.fillStyle = "rgba(120,190,255,0.06)"; ctx.fill();
          ctx.lineWidth = 1.5; ctx.strokeStyle = "rgba(150,205,255,0.55)"; ctx.stroke();
        });
        ctx.restore();
      }
      if (state.poiNames && part !== "bounds") {
        ctx.save();
        var fs = Math.max(14, Math.min(21, 12 + view.scale * 0.9));
        // GitHub Pages copy: on a phone-width map the 14 px minimum makes POI names overlap and run off screen.
        var cw = ctx.canvas.clientWidth || 0;
        if (cw && cw < 700) fs = Math.max(8, fs * cw / 700);
        ctx.textBaseline = "middle";
        md.regions.forEach(function (r) {
          if (!r.center || !r.name) return;
          var found = !!(discovered && r.id && discovered[r.id]);
          var stl = D ? D.style(found) : { fill: "#ffd166", border: "#ffb703", pill: "rgba(28,18,4,0.86)", badge: "\u2726", badgeFill: "#ffb703", font: "italic 800 " };
          var cx = view.ox + r.center[0] * view.scale, cy = view.oy + r.center[1] * view.scale;
          var name = found ? r.name : r.name.toUpperCase();
          ctx.font = stl.font + Math.round(fs) + "px Segoe UI, Arial, sans-serif";
          var w = ctx.measureText(name).width;
          var badge = fs * 0.95, gap = 5, px = 8;
          var total = w + gap + badge;
          var h = fs + 9, x = cx - total / 2 - px, y = cy - h / 2, bw = total + 2 * px;
          ctx.save();
          ctx.shadowColor = found ? "rgba(0,0,0,0.55)" : "rgba(255,183,3,0.55)";
          ctx.shadowBlur = found ? 4 : 9;
          roundRect(ctx, x, y, bw, h, h / 2);
          ctx.fillStyle = stl.pill; ctx.fill();
          ctx.restore();
          roundRect(ctx, x, y, bw, h, h / 2);
          ctx.lineWidth = found ? 1.4 : 2.2; ctx.strokeStyle = stl.border; ctx.stroke();
          var tx = x + px + w / 2;
          ctx.textAlign = "center";
          ctx.lineJoin = "round";
          ctx.lineWidth = found ? 3 : 4; ctx.strokeStyle = "rgba(0,0,0,0.95)"; ctx.strokeText(name, tx, cy + 0.5);
          ctx.fillStyle = stl.fill; ctx.fillText(name, tx, cy + 0.5);
          ctx.font = "800 " + Math.round(badge) + "px Segoe UI Symbol, Segoe UI, Arial, sans-serif";
          var bx = x + px + w + gap + badge / 2;
          ctx.lineWidth = 3; ctx.strokeStyle = "rgba(0,0,0,0.9)"; ctx.strokeText(stl.badge, bx, cy + 0.5);
          ctx.fillStyle = stl.badgeFill; ctx.fillText(stl.badge, bx, cy + 0.5);
          labelBoxes.push({ x: x, y: y, w: bw, h: h, region: r });
        });
        ctx.restore();
      }
    };

    var hooks = {};
    function onLayers() { return hooks.layersOn ? hooks.layersOn() : []; }
    function renderPanel(md) {
      if (!panel) return;
      var on = onLayers();
      Array.prototype.forEach.call(panel.querySelectorAll("input[data-opt]"), function (inp) {
        var id = inp.getAttribute("data-opt");
        var opt = OPTIONS.filter(function (o) { return o.id === id; })[0];
        // Layer groups show ON only when their real layers are on (TT-86).
        inp.checked = opt && opt.layers ? groupOn(id, md, on) : state[id] !== false;
        if (opt && opt.terrainOnly) inp.parentNode.hidden = !hasTerrain(md);
      });
      Array.prototype.forEach.call(document.querySelectorAll("button[data-metab]"), function (btn) {
        var id = btn.getAttribute("data-metab");
        var isOn = groupOn(id, md, on);
        btn.className = "metab-btn" + (isOn ? " on" : "");
        btn.setAttribute("aria-pressed", isOn ? "true" : "false");
        var keys = layersFor(id, md), set = {};
        on.forEach(function (k) { set[k] = 1; });
        btn.querySelector(".metab-count").textContent = keys.filter(function (k) { return set[k]; }).length + "/" + keys.length;
      });
      var dc = panel.querySelector("#discovered-count");
      if (dc && hooks.discoveredCount) dc.textContent = hooks.discoveredCount();
    }
    api.onMap = function (md) { renderPanel(md); };
    api.syncPanel = function (md) { renderPanel(md); };

    api.mount = function (redraw, getMd, h) {
      hooks = h || {};
      var sec = document.getElementById("layers-section");
      if (!sec || panel) return;
      panel = document.createElement("div");
      panel.id = "display-quick";
      panel.className = "display-quick";
      var html = '<div class="dq-title">Map Display &amp; Quick Toggles</div><div class="dq-grid">';
      OPTIONS.forEach(function (o) {
        html += '<label class="dq-item"><input type="checkbox" data-opt="' + o.id + '"' + (state[o.id] ? " checked" : "") + '><span>' +
          o.label.replace(/&/g, "&amp;") + '</span></label>';
        if (o.hint) html += '<div class="dq-hint" data-hint="' + o.id + '">' + o.hint.replace(/&/g, "&amp;") + '</div>';
      });
      html += '</div><div class="dq-discovered"><span id="discovered-count" class="note"></span>' +
        '<button type="button" id="reset-discovered" class="small quiet" title="Mark every POI undiscovered again (for a new dinosaur)">Reset discovered POIs</button></div>';
      panel.innerHTML = html;
      var head = sec.querySelector(".section-head");
      if (head && head.nextSibling) sec.insertBefore(panel, head.nextSibling); else sec.appendChild(panel);

      // TT-86: Food / Metabolism section, one button per diet.
      var metab = document.createElement("div");
      metab.id = "metabolism";
      metab.className = "display-quick metabolism";
      var mh = '<div class="dq-title">Food / Metabolism</div><div class="metab-grid">';
      METABOLISM.forEach(function (m) {
        mh += '<button type="button" class="metab-btn" data-metab="' + m.id + '" aria-pressed="false" title="Show / hide: ' +
          layersFor(m.id, null).join(", ").replace(/"/g, "") + '"><span>' + m.label.replace(/&/g, "&amp;") +
          '</span> <span class="metab-count"></span></button>';
      });
      mh += "</div>";
      metab.innerHTML = mh;
      sec.insertBefore(metab, panel.nextSibling);

      function mdNow() { return getMd ? getMd() : null; }
      panel.addEventListener("change", function (e) {
        var id = e.target && e.target.getAttribute && e.target.getAttribute("data-opt");
        if (!id) return;
        var opt = OPTIONS.filter(function (o) { return o.id === id; })[0];
        set(state, id, e.target.checked);
        save(storage, state);
        if (opt && opt.layers && hooks.setLayers) hooks.setLayers(layersFor(id, mdNow()), e.target.checked);
        renderPanel(mdNow());
        if (redraw) redraw();
      });
      panel.addEventListener("click", function (e) {
        var btn = e.target && e.target.closest && e.target.closest("#reset-discovered");
        if (btn && hooks.resetDiscovered) { hooks.resetDiscovered(); renderPanel(mdNow()); if (redraw) redraw(); }
      });
      metab.addEventListener("click", function (e) {
        var btn = e.target && e.target.closest && e.target.closest("button[data-metab]");
        if (!btn) return;
        var id = btn.getAttribute("data-metab"), md = mdNow();
        var turnOn = !groupOn(id, md, onLayers());
        if (hooks.setLayers) hooks.setLayers(layersFor(id, md), turnOn);
        renderPanel(md);
        if (redraw) redraw();
      });
      renderPanel(mdNow());
    };
  }

  if (typeof module !== "undefined" && module.exports) module.exports = api;
  root.OQMTerrain = api;
})(typeof window !== "undefined" ? window : globalThis);
