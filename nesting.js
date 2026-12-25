/* TT-91: Nesting Spot Finder for the PoT Questing Map.
 * Pick an Official playable -> its real nest materials (potservers.net /api/dinos nestItems, cross-checked with the
 * Potservers creature dumps nest_materials, 2026-12-24) -> the tightest spots where all of them are close together.
 * Plain JS, no internet. Works in the browser and under node (tests use the pure functions). */
(function (root) {
  "use strict";

  // id, name, materials (as the game names them), aquatic = fully aquatic (species tag "Aquatic"): no drinkable-water rule.
  var PLAYABLES = [
    ["achillobator", "Achillobator", ["Bones", "Rocks", "Mud"], false],
    ["albertaceratops", "Albertaceratops", ["Reeds", "Branches", "Roots"], false],
    ["alioramus", "Alioramus", ["Reeds", "Mud", "Roots"], false],
    ["allosaurus", "Allosaurus", ["Reeds", "Branches", "Roots"], false],
    ["amargasaurus", "Amargasaurus", ["Rocks", "Mud"], false],
    ["anodontosaurus", "Anodontosaurus", ["Rocks", "Reeds", "Roots"], false],
    ["barsboldia", "Barsboldia", ["Rocks", "Mud"], false],
    ["camptosaurus", "Camptosaurus", ["Reeds", "Mud", "Roots"], false],
    ["ceratosaurus", "Ceratosaurus", ["Bones", "Rocks", "Mud"], false],
    ["concavenator", "Concavenator", ["Roots", "Mud", "Branches"], false],
    ["daspletosaurus", "Daspletosaurus", ["Rocks", "Mud"], false],
    ["deinocheirus", "Deinocheirus", ["Roots", "Mud", "Branches"], false],
    ["deinonychus", "Deinonychus", ["Rocks", "Reeds", "Roots"], false],
    ["eotriceratops", "Eotriceratops", ["Reeds", "Branches", "Roots"], false],
    ["eurhinosaurus", "Eurhinosaurus", ["Kelp", "Rocks", "Branches"], true],
    ["hatzegopteryx", "Hatzegopteryx", ["Bones", "Rocks", "Mud"], false],
    ["iguanodon", "Iguanodon", ["Rocks", "Mud"], false],
    ["kaiwhekea", "Kaiwhekea", ["Kelp", "Rocks", "Branches"], true],
    ["kentrosaurus", "Kentrosaurus", ["Branches", "Reeds", "Roots"], false],
    ["lambeosaurus", "Lambeosaurus", ["Rocks", "Mud"], false],
    ["latenivenatrix", "Latenivenatrix", ["Reeds", "Mud", "Roots"], false],
    ["leedsichthys", "Leedsichthys", ["Kelp", "Rocks", "Branches"], true],
    ["megalania", "Megalania", ["Rocks", "Reeds", "Roots"], false],
    ["metriacanthosaurus", "Metriacanthosaurus", ["Reeds", "Branches", "Roots"], false],
    ["microraptor", "Microraptor", ["Branches", "Reeds"], false],
    ["miragaia", "Miragaia", ["Rocks", "Reeds", "Roots"], false],
    ["pachycephalosaurus", "Pachycephalosaurus", ["Rocks", "Reeds", "Roots"], false],
    ["pycnonemosaurus", "Pycnonemosaurus", ["Rocks", "Reeds", "Roots"], false],
    ["rhamphorhynchus", "Rhamphorhynchus", ["Branches", "Reeds"], false],
    ["sarcosuchus", "Sarcosuchus", ["Roots", "Mud", "Branches"], false],
    ["spinosaurus", "Spinosaurus", ["Rocks", "Mud"], false],
    ["stegosaurus", "Stegosaurus", ["Rocks", "Reeds", "Roots"], false],
    ["struthiomimus", "Struthiomimus", ["Branches", "Reeds"], false],
    ["styracosaurus", "Styracosaurus", ["Reeds", "Branches", "Roots"], false],
    ["suchomimus", "Suchomimus", ["Roots", "Mud", "Branches"], false],
    ["thalassodromeus", "Thalassodromeus", ["Branches", "Reeds"], false],
    ["tylosaurus", "Tylosaurus", ["Kelp", "Rocks", "Branches"], true],
    ["tyrannosaurus", "Tyrannosaurus", ["Bones", "Rocks", "Mud"], false],
    ["tyrannotitan", "Tyrannotitan", ["Bones", "Rocks", "Mud"], false]
  ].map(function (r) { return { id: r[0], name: r[1], materials: r[2], aquatic: r[3] }; });

  // Material name -> layer keys, first key that exists on the open map wins ("rocks" = Gondwa TLC land nesting rocks
  // and the old maps' Rock layer; "rock_piles" = Gondwa TLC data built before the TT-91 split).
  var MATERIAL_LAYERS = {
    rocks: ["rocks", "rock_piles"], underwater_rocks: ["underwater_rocks"], reeds: ["reeds"], roots: ["roots"],
    branches: ["branches"], mud: ["mud"], bones: ["bones"], kelp: ["kelp"]
  };
  var MATERIAL_NAMES = { rocks: "Rocks", underwater_rocks: "Underwater Rocks", reeds: "Reeds", roots: "Roots",
                         branches: "Branches", mud: "Mud", bones: "Bones", kelp: "Kelp" };

  function layerFor(material, layers) {
    var keys = MATERIAL_LAYERS[material] || [material];
    for (var i = 0; i < keys.length; i++) if (layers && layers[keys[i]] && layers[keys[i]].points) return keys[i];
    return null;
  }
  function playable(id) {
    id = String(id || "").toLowerCase();
    return PLAYABLES.filter(function (p) { return p.id === id; })[0] || null;
  }
  function searchPlayables(text) {
    var t = String(text || "").toLowerCase().replace(/[^a-z]/g, "");
    if (!t) return PLAYABLES.slice();
    return PLAYABLES.filter(function (p) { return p.name.toLowerCase().indexOf(t) >= 0 || p.id.indexOf(t) >= 0; });
  }
  // Materials of a playable -> [{material, key, name, count, aquaticRocks}] on this map.
  function materialsFor(p, layers, opts) {
    opts = opts || {};
    return (p ? p.materials : []).map(function (m) {
      var id = m.toLowerCase();
      if (id === "rocks" && p.aquatic && opts.aquaticUnderwater !== false && layers && layers.underwater_rocks) id = "underwater_rocks";
      var key = layerFor(id, layers);
      return { material: m, id: id, key: key, name: MATERIAL_NAMES[id] || m, count: key ? layers[key].points.length : 0 };
    });
  }

  // ------------------------------------------------------------------ geometry
  function Grid(points, cell) {
    this.cell = cell || 8; this.pts = points || []; this.b = {};
    for (var i = 0; i < this.pts.length; i++) {
      var k = Math.floor(this.pts[i][0] / this.cell) + "," + Math.floor(this.pts[i][1] / this.cell);
      (this.b[k] || (this.b[k] = [])).push(i);
    }
  }
  Grid.prototype.nearest = function (x, y) {          // {d, p} or null
    if (!this.pts.length) return null;
    var cx = Math.floor(x / this.cell), cy = Math.floor(y / this.cell), best = Infinity, bp = null;
    for (var r = 0; r < 200; r++) {
      // any point in ring r is at least (r-1)*cell away
      if (bp && (r - 1) * this.cell > best) break;
      for (var gx = cx - r; gx <= cx + r; gx++) {
        for (var gy = cy - r; gy <= cy + r; gy++) {
          if (Math.max(Math.abs(gx - cx), Math.abs(gy - cy)) !== r) continue;
          var arr = this.b[gx + "," + gy];
          if (!arr) continue;
          for (var j = 0; j < arr.length; j++) {
            var p = this.pts[arr[j]], d = Math.hypot(p[0] - x, p[1] - y);
            if (d < best) { best = d; bp = p; }
          }
        }
      }
    }
    return bp ? { d: best, p: bp } : null;
  };

  function pointInRing(x, y, ring) {
    var inside = false, n = ring.length >> 1;
    for (var i = 0, j = n - 1; i < n; j = i++) {
      var xi = ring[2 * i], yi = ring[2 * i + 1], xj = ring[2 * j], yj = ring[2 * j + 1];
      if ((yi > y) !== (yj > y) && x < (xj - xi) * (y - yi) / ((yj - yi) || 1e-12) + xi) inside = !inside;
    }
    return inside;
  }
  function segDist(px, py, ax, ay, bx, by) {
    var vx = bx - ax, vy = by - ay, L = vx * vx + vy * vy;
    var t = L ? Math.max(0, Math.min(1, ((px - ax) * vx + (py - ay) * vy) / L)) : 0;
    return Math.hypot(px - (ax + t * vx), py - (ay + t * vy));
  }
  // Distance from (x, y) to drinkable water: 0 inside a water body, else distance to the nearest shore (map units).
  // Exact polygon test, sped up by a coarse grid of shore segments (built once per map).
  function WaterIndex(water) {
    this.bodies = [];
    this.cell = 4;
    this.segs = {};
    var self = this;
    ((water && water.bodies) || []).forEach(function (b) {
      var rings = b.rings || [];
      var minx = Infinity, miny = Infinity, maxx = -Infinity, maxy = -Infinity;
      rings.forEach(function (r) {
        for (var i = 0; i < r.length; i += 2) {
          minx = Math.min(minx, r[i]); maxx = Math.max(maxx, r[i]); miny = Math.min(miny, r[i + 1]); maxy = Math.max(maxy, r[i + 1]);
        }
        var n = r.length >> 1;
        for (var j = 0; j < n; j++) {
          var k2 = (j + 1) % n;
          self.addSeg(r[2 * j], r[2 * j + 1], r[2 * k2], r[2 * k2 + 1]);
        }
      });
      if (rings.length) self.bodies.push({ rings: rings, minx: minx, miny: miny, maxx: maxx, maxy: maxy });
    });
  }
  WaterIndex.prototype.addSeg = function (ax, ay, bx, by) {
    var c = this.cell;
    var x0 = Math.floor(Math.min(ax, bx) / c), x1 = Math.floor(Math.max(ax, bx) / c);
    var y0 = Math.floor(Math.min(ay, by) / c), y1 = Math.floor(Math.max(ay, by) / c);
    for (var gx = x0; gx <= x1; gx++) for (var gy = y0; gy <= y1; gy++) {
      var k = gx + "," + gy;
      (this.segs[k] || (this.segs[k] = [])).push([ax, ay, bx, by]);
    }
  };
  WaterIndex.prototype.inside = function (x, y) {
    for (var b = 0; b < this.bodies.length; b++) {
      var B = this.bodies[b];
      if (x < B.minx || x > B.maxx || y < B.miny || y > B.maxy) continue;
      var inside = false;
      for (var r = 0; r < B.rings.length; r++) if (pointInRing(x, y, B.rings[r])) inside = !inside;
      if (inside) return true;
    }
    return false;
  };
  // Distance to the nearest shore, searched ring by ring out to maxR; returns maxR + 1 when nothing is closer.
  WaterIndex.prototype.shoreDistance = function (x, y, maxR) {
    var c = this.cell, cx = Math.floor(x / c), cy = Math.floor(y / c), best = Infinity;
    var maxRing = Math.ceil(maxR / c) + 1;
    for (var r = 0; r <= maxRing; r++) {
      if (best <= Math.max(0, r - 1) * c) break;
      for (var gx = cx - r; gx <= cx + r; gx++) {
        for (var gy = cy - r; gy <= cy + r; gy++) {
          if (Math.max(Math.abs(gx - cx), Math.abs(gy - cy)) !== r) continue;
          var arr = this.segs[gx + "," + gy];
          if (!arr) continue;
          for (var i = 0; i < arr.length; i++) {
            var s = arr[i], d = segDist(x, y, s[0], s[1], s[2], s[3]);
            if (d < best) best = d;
          }
        }
      }
    }
    return best === Infinity ? maxR + 1 : best;
  };
  WaterIndex.prototype.distance = function (x, y, maxR) {
    if (this.inside(x, y)) return 0;
    return this.shoreDistance(x, y, maxR == null ? 50 : maxR);
  };
  // Near water within maxR: inside, or shore within maxR.
  WaterIndex.prototype.near = function (x, y, maxR) {
    if (this.shoreDistance(x, y, maxR) <= maxR) return { ok: true, d: this.shoreDistance(x, y, maxR) };
    return { ok: this.inside(x, y), d: 0 };
  };

  /* Best nesting spots.
   * sets: [{key, name, points}] (1-3 material layers). opts: {top=10, separate=20, water=WaterIndex|null, waterMax=6,
   * player={x,y}|null, sort="best"|"closest", maxRadius=25}
   * A spot is anchored on a point of the rarest material; its radius = the farthest of its nearest points of each
   * material from the centre of those points. Ranked by radius (tightest first). */
  function findSpots(sets, opts) {
    opts = opts || {};
    var top = opts.top || 10, separate = opts.separate == null ? 20 : opts.separate;
    sets = (sets || []).filter(function (s) { return s && s.points && s.points.length; });
    if (!sets.length) return [];
    var grids = sets.map(function (s) { return new Grid(s.points, 8); });
    var anchor = 0;
    sets.forEach(function (s, i) { if (s.points.length < sets[anchor].points.length) anchor = i; });
    var cands = [];
    sets[anchor].points.forEach(function (a) {
      var near = [], sx = 0, sy = 0;
      for (var i = 0; i < sets.length; i++) {
        var n = i === anchor ? { d: 0, p: a } : grids[i].nearest(a[0], a[1]);
        if (!n) return;
        near.push(n.p); sx += n.p[0]; sy += n.p[1];
      }
      var cx = sx / near.length, cy = sy / near.length, radius = 0;
      var dists = near.map(function (p) { var d = Math.hypot(p[0] - cx, p[1] - cy); radius = Math.max(radius, d); return d; });
      // tighten: radius measured from the anchor itself can be smaller
      var r2 = 0;
      near.forEach(function (p) { r2 = Math.max(r2, Math.hypot(p[0] - a[0], p[1] - a[1])); });
      if (r2 < radius) { cx = a[0]; cy = a[1]; radius = r2; }
      if (opts.maxRadius && radius > opts.maxRadius) return;
      var wd = null;
      if (opts.water) {
        var wmax = opts.waterMax == null ? 6 : opts.waterMax;
        var nr = opts.water.near(cx, cy, wmax);
        if (!nr.ok) return;
        wd = nr.d;
      }
      cands.push({ x: cx, y: cy, radius: radius, near: near, water: wd });
    });
    cands.sort(function (p, q) { return p.radius - q.radius; });
    var picked = [];
    for (var c = 0; c < cands.length && picked.length < Math.max(top * 3, 30); c++) {
      var s = cands[c];
      if (picked.some(function (o) { return Math.hypot(o.x - s.x, o.y - s.y) < separate; })) continue;
      picked.push(s);
    }
    picked.forEach(function (s, i) { s.rank = i + 1; });
    if (opts.player && opts.player.x != null) {
      picked.forEach(function (s) { s.fromPlayer = Math.hypot(s.x - opts.player.x, s.y - opts.player.y); });
    }
    var shown = picked.slice(0, top);
    if (opts.sort === "closest" && opts.player && opts.player.x != null) {
      shown = picked.slice().sort(function (p, q) { return p.fromPlayer - q.fromPlayer; }).slice(0, top);
    }
    shown.forEach(function (s) {
      s.dists = sets.map(function (set, i) {
        var g = grids[i].nearest(s.x, s.y);
        return { key: set.key, name: set.name, d: g ? g.d : null, p: g ? g.p : null };
      });
    });
    return shown;
  }

  var api = { PLAYABLES: PLAYABLES, MATERIAL_LAYERS: MATERIAL_LAYERS, MATERIAL_NAMES: MATERIAL_NAMES, layerFor: layerFor,
              playable: playable, searchPlayables: searchPlayables, materialsFor: materialsFor, findSpots: findSpots,
              Grid: Grid, WaterIndex: WaterIndex };
  root.OQMNesting = api;
  if (typeof module !== "undefined" && module.exports) module.exports = api;
})(typeof window !== "undefined" ? window : globalThis);

/* ------------------------------------------------------------------ browser UI (sidebar section + map rings) */
(function (root) {
  "use strict";
  var api = root.OQMNesting;
  if (!api || typeof document === "undefined") return;
  var H = null;                         // hooks from app.js
  var S = { pick: "", custom: false, customKeys: [], matsOn: false, matsBefore: null, water: null, sort: "best",
            rings: true, spots: [], mats: [], sel: -1, ms: 0, open: true };
  var water = {};                       // map -> WaterIndex

  function $(id) { return document.getElementById(id); }
  function esc(s) { return String(s == null ? "" : s).replace(/[&<>"]/g, function (c) { return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]; }); }
  function md() { return H && H.mapData(); }
  function metres(u) {
    var m = md(), b = m && m.bounds;
    var per = b ? ((b.max_x - b.min_x) + (b.max_y - b.min_y)) / 2 / 500 / 100 : 16.14;
    return u * per;
  }
  function fmtM(u) { var m = metres(u); return m >= 1000 ? (m / 1000).toFixed(1) + " km" : Math.round(m) + " m"; }
  function waterIndex() {
    var cur = H.current();
    if (!(cur === "gondwa_tlc" || cur === "gondwa")) return null;
    var src = cur === "gondwa_tlc" ? root.OQM_WATER_TLC : root.OQM_WATER;
    if (!src) return null;
    if (!water[cur]) water[cur] = new api.WaterIndex(src);
    return water[cur];
  }
  function currentPlayable() { return S.custom ? null : api.playable(S.pick); }
  function isAquatic() { var p = currentPlayable(); return !!(p && p.aquatic); }
  function waterWanted() { return S.water == null ? !isAquatic() : S.water; }

  function materialSets() {
    var m = md(); if (!m) return [];
    var L = m.layers || {};
    if (S.custom) {
      S.mats = S.customKeys.filter(function (k) { return L[k]; }).map(function (k) {
        return { material: L[k].name, id: k, key: k, name: L[k].name, count: L[k].points.length };
      });
    } else {
      S.mats = api.materialsFor(currentPlayable(), L);
    }
    return S.mats.filter(function (x) { return x.key; }).map(function (x) { return { key: x.key, name: x.name, points: L[x.key].points }; });
  }

  function compute() {
    var sets = materialSets();
    var t0 = (root.performance || Date).now();
    var p = H.player();
    var wi = waterWanted() ? waterIndex() : null;
    S.spots = sets.length ? api.findSpots(sets, { top: 10, separate: 20, water: wi, waterMax: 6,
                                                   player: p && p.x != null ? p : null, sort: S.sort }) : [];
    S.ms = (root.performance || Date).now() - t0;
    if (S.sel >= S.spots.length) S.sel = -1;
  }

  function materialLayersOn() {
    var on = H.layersOn();
    return S.mats.length > 0 && S.mats.every(function (x) { return !x.key || on.indexOf(x.key) >= 0; });
  }
  function showMaterials(on) {
    var keys = S.mats.filter(function (x) { return x.key; }).map(function (x) { return x.key; });
    if (on) {
      if (!S.matsOn) S.matsBefore = H.layersOn().slice();
      H.setLayers(keys, true);
      S.matsOn = true;
    } else {
      H.setLayers(keys, false);
      if (S.matsBefore) H.setLayers(S.matsBefore.filter(function (k) { return keys.indexOf(k) < 0; }), true);
      S.matsOn = false; S.matsBefore = null;
    }
  }

  function render() {
    var box = $("nesting-body"); if (!box) return;
    var m = md(); if (!m) return;
    var p = currentPlayable();
    var html = "";
    html += '<div class="nest-modes"><button type="button" class="small' + (S.custom ? " quiet" : "") + '" data-mode="dino">By playable</button>' +
      '<button type="button" class="small' + (S.custom ? "" : " quiet") + '" data-mode="custom">Custom materials</button></div>';
    if (!S.custom) {
      html += '<input id="nest-search" type="search" placeholder="Search playable (pycno, rex, stego)..." autocomplete="off" value="' + esc(S.text || "") + '">';
      var list = api.searchPlayables(S.text);
      if (S.pick && !S.text && !S.listOpen) {
        var sel = api.playable(S.pick);
        html += '<div class="nest-chosen"><span><b>' + esc(sel.name) + '</b> <span>' + esc(sel.materials.join(', ')) + '</span></span>' +
          '<button type="button" class="small quiet" id="nest-change">Change</button></div>';
        list = [];
      }
      html += (list.length || S.text ? '<div id="nest-list" class="nest-list">' : '') + list.map(function (q) {
        return '<button type="button" class="nest-dino' + (q.id === S.pick ? " on" : "") + '" data-dino="' + q.id + '"><b>' + esc(q.name) +
          '</b><span>' + esc(q.materials.join(", ")) + '</span></button>';
      }).join("") + (list.length || (!S.text && S.pick && !S.listOpen) ? "" : '<div class="note">No Official playable matches.</div>') + (list.length || S.text ? "</div>" : "");
    } else {
      var L = m.layers || {};
      var opts = Object.keys(api.MATERIAL_NAMES).map(function (id) { return api.layerFor(id, L); }).filter(function (k, i, a) { return k && a.indexOf(k) === i; });
      html += '<div class="note">Pick 1 to 3 material layers.</div><div class="nest-custom">' + opts.map(function (k) {
        return '<label class="check"><input type="checkbox" data-custom="' + esc(k) + '"' + (S.customKeys.indexOf(k) >= 0 ? " checked" : "") + "> " +
          esc(L[k].name) + ' <span class="k-count">' + L[k].points.length + "</span></label>";
      }).join("") + "</div>";
    }
    var chosen = S.custom ? S.customKeys.length > 0 : !!p;
    if (chosen) {
      var sets = materialSets();
      var title = S.custom ? "Custom materials" : p.name;
      html += '<div class="nest-picked"><b>' + esc(title) + "</b>" + (!S.custom && p.aquatic ? ' <span class="badge">Aquatic</span>' : "") +
        '<div class="nest-pills">' + S.mats.map(function (x) {
          var on = x.key && H.layersOn().indexOf(x.key) >= 0;
          return '<button type="button" class="nest-pill' + (on ? " on" : "") + (x.key ? "" : " missing") + '" data-pill="' + esc(x.key || "") + '"' +
            (x.key ? ' title="Show / hide ' + esc(x.name) + ' on the map"' : " disabled") + ">" + esc(x.name) + " <span>" + (x.key ? x.count : "not on this map") + "</span></button>";
        }).join("") + "</div>" +
        '<label class="check"><input type="checkbox" id="nest-show-mats"' + (materialLayersOn() ? " checked" : "") + "> Show materials on map</label></div>";
      var wi = waterIndex();
      html += '<div class="nest-opts">' +
        '<label class="check" title="Only spots within about 100 m of drinkable water"><input type="checkbox" id="nest-water"' + (waterWanted() ? " checked" : "") +
        (wi ? "" : " disabled") + "> Near drinkable water" + (wi ? "" : " (no water data on this map)") + "</label>" +
        '<label class="check"><input type="checkbox" id="nest-rings"' + (S.rings ? " checked" : "") + "> Show spot rings on map</label>" +
        '<div class="control-row"><label for="nest-sort">Sort by</label><select id="nest-sort"><option value="best"' + (S.sort === "best" ? " selected" : "") +
        '>Best cluster</option><option value="closest"' + (S.sort === "closest" ? " selected" : "") + ">Closest to me</option></select></div></div>";
      compute();
      var pl = H.player();
      html += '<div class="note" id="nest-status">' + (S.spots.length ? "Top " + S.spots.length + " nesting spots" : "No spot found where all these materials are close together" +
        (waterWanted() && wi ? " and near drinkable water" : "") + ".") + " <span class=\"nest-ms\">(" + S.ms.toFixed(1) + " ms)</span></div>";
      html += '<ol id="nest-spots" class="nest-spots">' + S.spots.map(function (s, i) {
        var poi = H.poiAt(s.x, s.y);
        return '<li class="nest-spot' + (i === S.sel ? " on" : "") + '" data-spot="' + i + '"><span class="nest-num">' + s.rank + "</span><div>" +
          "<b>" + esc(poi || "Outside POI") + "</b> <span class=\"nest-xy\">" + s.x.toFixed(0) + ", " + s.y.toFixed(0) + "</span>" +
          '<small>All within ' + fmtM(s.radius) + (s.water != null ? " · water " + (s.water === 0 ? "here" : fmtM(s.water)) : "") +
          (s.fromPlayer != null && pl ? " · " + fmtM(s.fromPlayer) + " from me" : "") + "</small>" +
          '<small class="nest-dists">' + s.dists.map(function (d) { return esc(d.name) + " " + (d.d == null ? "—" : fmtM(d.d)); }).join(" · ") + "</small>" +
          '</div><button type="button" class="gps-btn' + (gpsOn(s) ? " on" : "") + '" data-gps-spot="' + i +
          '" title="GPS: live route and distance from me to this nesting spot">' + (gpsOn(s) ? "GPS on" : "GPS") + "</button></li>";
      }).join("") + "</ol>";
      void sets;
    }
    var keepSearch = document.activeElement && document.activeElement.id === "nest-search";
    var caret = keepSearch ? document.activeElement.selectionStart : null;
    box.innerHTML = html;
    if (keepSearch) { var s2 = $("nest-search"); s2.focus(); try { s2.setSelectionRange(caret, caret); } catch (e) { /* ignore */ } }
    bindBody();
  }

  function bindBody() {
    var box = $("nesting-body");
    Array.prototype.forEach.call(box.querySelectorAll("[data-mode]"), function (b) {
      b.onclick = function () { S.custom = b.getAttribute("data-mode") === "custom"; S.sel = -1; render(); H.redraw(); };
    });
    var search = $("nest-search");
    if (search) search.oninput = function () { S.text = search.value; render(); };
    Array.prototype.forEach.call(box.querySelectorAll("[data-dino]"), function (b) {
      b.onclick = function () {
        var wasOn = S.matsOn;
        if (wasOn) showMaterials(false);
        S.pick = b.getAttribute("data-dino"); S.sel = -1; S.water = null; S.text = ""; S.listOpen = false;
        render();
        if (wasOn) { showMaterials(true); render(); }
        H.redraw();
      };
    });
    Array.prototype.forEach.call(box.querySelectorAll("[data-custom]"), function (c) {
      c.onchange = function () {
        var k = c.getAttribute("data-custom");
        if (c.checked) { if (S.customKeys.length >= 3) { c.checked = false; return; } S.customKeys.push(k); }
        else S.customKeys = S.customKeys.filter(function (x) { return x !== k; });
        S.sel = -1; render(); H.redraw();
      };
    });
    Array.prototype.forEach.call(box.querySelectorAll("[data-pill]"), function (b) {
      b.onclick = function () {
        var k = b.getAttribute("data-pill"); if (!k) return;
        H.setLayers([k], H.layersOn().indexOf(k) < 0); render();
      };
    });
    var ch = $("nest-change");
    if (ch) ch.onclick = function () { S.listOpen = true; render(); var s3 = $("nest-search"); if (s3) s3.focus(); };
    var sm = $("nest-show-mats");
    if (sm) sm.onchange = function () { showMaterials(sm.checked); render(); };
    var wt = $("nest-water");
    if (wt) wt.onchange = function () { S.water = wt.checked; S.sel = -1; render(); H.redraw(); };
    var rg = $("nest-rings");
    if (rg) rg.onchange = function () { S.rings = rg.checked; H.redraw(); };
    var so = $("nest-sort");
    if (so) so.onchange = function () { S.sort = so.value; render(); H.redraw(); };
    Array.prototype.forEach.call(box.querySelectorAll("[data-spot]"), function (li) {
      li.onclick = function () {
        var i = +li.getAttribute("data-spot"), s = S.spots[i]; if (!s) return;
        S.sel = i;
        H.focus(s.x, s.y, Math.max(H.viewScale(), 7));
        render();
      };
    });
    Array.prototype.forEach.call(box.querySelectorAll("[data-gps-spot]"), function (b) {
      b.onclick = function (e) {
        e.stopPropagation();                                   // TT-94: GPS to this spot without changing the selection
        var i = +b.getAttribute("data-gps-spot"), s = S.spots[i]; if (!s) return;
        gpsToSpot(s);
      };
    });
  }

  // TT-94: live GPS to a nesting spot. Keeps live tracking / auto-center as it is.
  function spotLabel(s) { var poi = H.poiAt(s.x, s.y); return (poi || "Outside POI") + " Nesting Spot #" + s.rank; }
  function gpsToSpot(s) {
    if (!window.OQMGPS || !OQMGPS.setTarget) return;
    OQMGPS.setTarget(s.x, s.y, spotLabel(s));
    render();
  }
  function gpsOn(s) {
    var t = window.OQMGPS && OQMGPS.activeTarget ? OQMGPS.activeTarget() : null;
    return !!(t && Math.abs(t.x - s.x) < 1e-6 && Math.abs(t.y - s.y) < 1e-6);
  }
  function hitAt(px, py, view) {                                // TT-94: nesting spot ring / number badge under a screen point
    if (!S.rings || !H || !S.spots.length) return null;
    if (!(S.custom ? S.customKeys.length > 0 : !!currentPlayable())) return null;
    for (var i = S.spots.length - 1; i >= 0; i--) {
      var s = S.spots[i];
      var X = view.ox + s.x * view.scale, Y = view.oy + s.y * view.scale;
      var R = Math.max(20, Math.min(80, (s.radius + 1.5) * view.scale));
      if (Math.hypot(px - X, py - (Y - R - 11)) <= 12 || Math.abs(Math.hypot(px - X, py - Y) - R) <= 6 || Math.hypot(px - X, py - Y) <= 10) {
        return { x: s.x, y: s.y, label: spotLabel(s), kind: "nesting" };
      }
    }
    return null;
  }

  function draw(ctx, view) {
    if (!S.rings || !H || !S.spots.length) return;
    var chosen = S.custom ? S.customKeys.length > 0 : !!currentPlayable();
    if (!chosen) return;
    ctx.save();
    S.spots.forEach(function (s, i) {
      var X = view.ox + s.x * view.scale, Y = view.oy + s.y * view.scale;
      var R = Math.max(20, Math.min(80, (s.radius + 1.5) * view.scale));
      var sel = i === S.sel;
      ctx.beginPath(); ctx.arc(X, Y, R, 0, Math.PI * 2);
      ctx.fillStyle = sel ? "rgba(45,212,191,.20)" : "rgba(243,185,59,.12)"; ctx.fill();
      ctx.lineWidth = sel ? 5 : 3.5; ctx.strokeStyle = sel ? "#2dd4bf" : "#ffd23f";
      ctx.setLineDash(sel ? [] : [7, 5]); ctx.stroke(); ctx.setLineDash([]);
      var bx = X, by = Y - R - 11;
      ctx.beginPath(); ctx.arc(bx, by, 10, 0, Math.PI * 2);
      ctx.fillStyle = sel ? "#2dd4bf" : "#f3b93b"; ctx.fill();
      ctx.lineWidth = 2; ctx.strokeStyle = "#0a0d12"; ctx.stroke();
      ctx.font = "700 12px Segoe UI"; ctx.textAlign = "center"; ctx.textBaseline = "middle";
      ctx.fillStyle = "#0a0d12"; ctx.fillText(String(s.rank), bx, by + 0.5);
    });
    ctx.textBaseline = "alphabetic";
    ctx.restore();
  }

  api.mount = function (hooks) {
    H = hooks;
    var sec = $("nesting-section"); if (!sec) return;
    var head = $("nesting-toggle");
    head.onclick = function () {
      S.open = !S.open;
      $("nesting-body").hidden = !S.open;
      head.setAttribute("aria-expanded", S.open ? "true" : "false");
      sec.classList.toggle("collapsed", !S.open);
    };
    render();
  };
  api.onMap = function () { S.sel = -1; S.matsOn = false; S.matsBefore = null; if (H) render(); };
  api.refresh = function () { if (H) render(); };
  api.draw = draw;
  api.state = function () { return S; };
  api.hitAt = hitAt;
  api.gpsToSpot = function (i) { var s = S.spots[i]; if (s) gpsToSpot(s); return s || null; };
  api.select = function (id) { S.custom = false; S.pick = id; S.sel = -1; S.water = null; render(); showMaterials(true); render(); H.redraw(); };
  api.selectSpot = function (i) { var s = S.spots[i]; if (!s) return null; S.sel = i; H.focus(s.x, s.y, Math.max(H.viewScale(), 7)); render(); return s; };
})(typeof window !== "undefined" ? window : globalThis);
