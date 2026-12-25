/* Quest map: "Nearest to me" + short collect route, hover-box facts, zoom-to-all, fullscreen and screenshot.
 *
 * Part 1 is pure logic (no DOM; node can require it for tests). Part 2 is the page side, hooked from app.js with mount().
 * Plain JS, no internet. Loaded after gps.js, before app.js.
 *
 * Nearest + route: for every item of the active quest(s), take its spawn points that are switched on. If the quest has an
 * area and the item has spawns inside it, only those count (that is where the quest wants them). From the live dot:
 *   - the closest spawn (distance + compass direction),
 *   - a short route through as many spawns as the quest asks for (closest-next first, then 2-opt untangling).
 * A spawn point is where the item CAN be, not a promise that it is there right now, so the route is a guide.
 * Distances use the same world scale as gps.js: (max - min) / 500 / 100 metres per map unit, per axis.
 */
(function (root) {
  "use strict";
  var KEY = "oqm_route_on";
  var MAX_STOPS = 40;                 // a route never has more stops than this, whatever the quest count says

  // ------------------------------------------------------------------ part 1: pure
  function metresPerUnit(bounds) {
    if (!bounds) return { x: 16.14, y: 16.14 };
    return { x: (bounds.max_x - bounds.min_x) / 500 / 100, y: (bounds.max_y - bounds.min_y) / 500 / 100 };
  }
  function distM(a, b, m) { return Math.hypot((b[0] - a[0]) * m.x, (b[1] - a[1]) * m.y); }
  function fmtDist(m) { return m >= 1000 ? (m / 1000).toFixed(1) + " km" : Math.round(m) + " m"; }
  var CARDINALS = ["E", "SE", "S", "SW", "W", "NW", "N", "NE"];       // map y grows downward, so smaller y = North
  function cardinal(from, to) {
    var b = Math.atan2(to[1] - from[1], to[0] - from[0]) * 180 / Math.PI;
    return CARDINALS[Math.round((((b % 360) + 360) % 360) / 45) % 8];
  }
  /* Map units (0..500) -> world X, Y as /mapbug shows them. null without bounds. */
  function world(bounds, x, y) {
    if (!bounds) return null;
    return [bounds.min_x + (x / 500) * (bounds.max_x - bounds.min_x), bounds.min_y + (y / 500) * (bounds.max_y - bounds.min_y)];
  }
  function fmtXY(w) { return w ? "X " + Math.round(w[0]) + " \u00b7 Y " + Math.round(w[1]) : ""; }

  /* {i, m} of the point closest to me, or null. */
  function nearest(points, me, m) {
    var best = null;
    (points || []).forEach(function (p, i) { var d = distM(me, p, m); if (!best || d < best.m) best = { i: i, m: d }; });
    return best;
  }
  function pathLen(points, me, order, m) {
    var total = 0, cur = me;
    order.forEach(function (i) { total += distM(cur, points[i], m); cur = points[i]; });
    return total;
  }
  /* A short route from me through n of the points: always walk to the closest one not yet visited, then untangle
   * crossings (2-opt; the start stays at me, the end is free). {order: [indexes into points], m: total metres}. */
  function collectRoute(points, me, n, m) {
    points = points || [];
    n = Math.max(0, Math.min(n || 0, points.length, MAX_STOPS));
    var used = {}, order = [], cur = me;
    for (var k = 0; k < n; k++) {
      var best = -1, bd = Infinity;
      for (var i = 0; i < points.length; i++) {
        if (used[i]) continue;
        var d = distM(cur, points[i], m);
        if (d < bd) { bd = d; best = i; }
      }
      used[best] = 1; order.push(best); cur = points[best];
    }
    var improved = true, guard = 0;
    while (improved && guard++ < 50) {
      improved = false;
      for (var a = 0; a < order.length - 1; a++) {
        for (var b = a + 1; b < order.length; b++) {
          var prev = a === 0 ? me : points[order[a - 1]], next = b + 1 < order.length ? points[order[b + 1]] : null;
          var before = distM(prev, points[order[a]], m) + (next ? distM(points[order[b]], next, m) : 0);
          var after = distM(prev, points[order[b]], m) + (next ? distM(points[order[a]], next, m) : 0);
          if (after + 1e-9 < before) {
            var seg = order.slice(a, b + 1).reverse();
            for (var s = 0; s < seg.length; s++) order[a + s] = seg[s];
            improved = true;
          }
        }
      }
    }
    return { order: order, m: pathLen(points, me, order, m) };
  }

  /* The active quest items and the spawn points that count for each.
   * rows = quest_state wanted(): [{questId, itemId, itemName, count, kind, region, ring, shown}]
   * getPoints(kind) -> [[x, y]];  getArea(kind, region) -> {has: the quest has an area, flags: [in area?] per point}
   * -> [{id, questId, itemId, name, count, color, points, inArea: only in-area spawns were taken}] */
  function candidates(rows, getPoints, getArea) {
    var by = {}, out = [];
    (rows || []).forEach(function (r) {
      if (!r.shown) return;
      var id = r.questId + "|" + r.itemId, g = by[id];
      if (!g) { g = by[id] = { id: id, questId: r.questId, itemId: r.itemId, name: r.itemName, count: r.count, color: r.ring || null, all: [], inside: [] }; out.push(g); }
      var pts = getPoints(r.kind) || [], area = getArea ? getArea(r.kind, r.region) : null;
      pts.forEach(function (p, i) { g.all.push(p); if (area && area.has && area.flags[i]) g.inside.push(p); });
    });
    return out.map(function (g) {
      var inArea = g.inside.length > 0;
      return { id: g.id, questId: g.questId, itemId: g.itemId, name: g.name, count: g.count, color: g.color, points: inArea ? g.inside : g.all, inArea: inArea };
    });
  }

  /* Nearest spawn and collect route for one item. need = how many the quest asks for (1 when it gives no number). */
  function planItem(group, me, m) {
    var pts = group.points || [], need = Math.max(1, Math.round(+group.count || 1));
    if (!pts.length) return { id: group.id, group: group, need: need, have: 0, nearest: null, route: null };
    var n = nearest(pts, me, m), stops = Math.min(need, pts.length, MAX_STOPS), r = collectRoute(pts, me, stops, m);
    return { id: group.id, group: group, need: need, have: pts.length,
             nearest: { p: pts[n.i], m: n.m, dir: cardinal(me, pts[n.i]) },
             route: { pts: r.order.map(function (i) { return pts[i]; }), m: r.m, stops: stops } };
  }

  /* The one line under a quest item in the panel. */
  function summary(plan, hasDot, on) {
    if (!on) return "";
    if (!hasDot) return "Start the live dot (or paste /mapbug) for nearest + route.";
    if (!plan || !plan.nearest) return "No spawn point switched on for this item.";
    var s = "Nearest " + fmtDist(plan.nearest.m) + " " + plan.nearest.dir;
    if (plan.route.stops > 1) s += " \u00b7 route for " + plan.route.stops + ": " + fmtDist(plan.route.m);
    if (plan.have < plan.need) s += " \u00b7 only " + plan.have + " spawn point" + (plan.have === 1 ? "" : "s") + (plan.group.inArea ? " in the quest area" : "");
    return s;
  }

  /* Extra hover-box lines for a spot at map units x, y: world X / Y and the live distance from the dot. */
  function tipFacts(x, y, bounds, me) {
    var w = world(bounds, x, y), out = { xy: w ? fmtXY(w) : "Map " + x.toFixed(1) + ", " + y.toFixed(1), dist: "" };
    if (me) out.dist = fmtDist(distM(me, [x, y], metresPerUnit(bounds))) + " " + cardinal(me, [x, y]) + " of your dot";
    return out;
  }

  /* {x0, y0, x1, y1} around the points, or null. */
  function bbox(points) {
    if (!points || !points.length) return null;
    var b = { x0: Infinity, y0: Infinity, x1: -Infinity, y1: -Infinity };
    points.forEach(function (p) { b.x0 = Math.min(b.x0, p[0]); b.y0 = Math.min(b.y0, p[1]); b.x1 = Math.max(b.x1, p[0]); b.y1 = Math.max(b.y1, p[1]); });
    return b;
  }
  function loadOn(storage) { try { return !storage || storage.getItem(KEY) !== "0"; } catch (e) { return true; } }
  function saveOn(storage, on) { try { if (storage) storage.setItem(KEY, on ? "1" : "0"); } catch (e) { /* private mode */ } }
  function shotName(map, when) {
    var d = when || new Date(), p = function (n) { return (n < 10 ? "0" : "") + n; };
    return "pot-quest-map-" + (map || "map") + "-" + d.getFullYear() + p(d.getMonth() + 1) + p(d.getDate()) + "-" + p(d.getHours()) + p(d.getMinutes()) + p(d.getSeconds()) + ".png";
  }

  var api = { KEY: KEY, MAX_STOPS: MAX_STOPS, metresPerUnit: metresPerUnit, distM: distM, fmtDist: fmtDist, cardinal: cardinal, world: world,
              fmtXY: fmtXY, nearest: nearest, pathLen: pathLen, collectRoute: collectRoute, candidates: candidates, planItem: planItem,
              summary: summary, tipFacts: tipFacts, bbox: bbox, loadOn: loadOn, saveOn: saveOn, shotName: shotName };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  root.OQMRoute = api;
  if (typeof document === "undefined") return;

  // ------------------------------------------------------------------ part 2: page
  var H = null, on = true, plans = [], lastAt = null, dirtyPlan = true;
  var $ = function (id) { return document.getElementById(id); };
  function esc(s) { return String(s == null ? "" : s).replace(/[&<>"]/g, function (c) { return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]; }); }
  function store() { try { return root.localStorage; } catch (e) { return null; } }
  function me() { var p = H && H.player(); return p && isFinite(p.x) && isFinite(p.y) ? [p.x, p.y] : null; }

  function recompute() {
    plans = []; dirtyPlan = false;
    var at = me(); lastAt = at;
    if (!on || !at) return;
    var m = metresPerUnit(H.bounds());
    candidates(H.wanted(), H.layerPoints, H.inArea).forEach(function (g) { plans.push(planItem(g, at, m)); });
  }
  function fillPanel() {
    var at = me();
    Array.prototype.forEach.call(document.querySelectorAll("[data-route]"), function (el) {
      var id = el.getAttribute("data-route"), plan = plans.filter(function (p) { return p.id === id; })[0];
      var text = summary(plan, !!at, on);
      el.textContent = text; el.hidden = !text;
    });
  }
  /* app.js calls this after it has drawn the quest panel (quests or shown kinds may have changed). */
  api.refresh = function () { if (!H) return; recompute(); fillPanel(); };
  /* app.js calls this on every live position: replans once the dot has moved a little (about 3 m), not on every frame. */
  api.tick = function () {
    if (!H) return;
    var at = me();
    if (dirtyPlan || !lastAt !== !at || (at && lastAt && Math.hypot(at[0] - lastAt[0], at[1] - lastAt[1]) > 0.2)) { recompute(); fillPanel(); }
  };
  /* The placeholder app.js puts under a quest item; fillPanel() writes the line into it. */
  api.itemSlot = function (questId, itemId) { return '<div class="route-line" data-route="' + esc(questId + "|" + itemId) + '" hidden></div>'; };
  /* Hover-box lines (app.js adds them to its marker / area box). */
  api.tipHtml = function (x, y) {
    if (!H) return "";
    var f = tipFacts(x, y, H.bounds(), me());
    return '<span class="tip-xy">' + esc(f.xy) + '</span>' + (f.dist ? '<span class="tip-dist">' + esc(f.dist) + '</span>' : "");
  };

  /* Route lines + numbered stops. Drawn above the markers, below the player dot. */
  api.draw = function (ctx, view) {
    var at = me();
    if (!H || !on || !at || !plans.length) return;
    var X = function (p) { return view.ox + p[0] * view.scale; }, Y = function (p) { return view.oy + p[1] * view.scale; };
    ctx.save();
    ctx.lineJoin = "round"; ctx.lineCap = "round";
    plans.forEach(function (pl) {
      if (!pl.route || !pl.route.pts.length) return;
      var col = pl.group.color || "#ffd54a", pts = pl.route.pts;
      [["rgba(0,0,0,0.8)", 6], [col, 3]].forEach(function (pass) {
        ctx.beginPath(); ctx.moveTo(X(at), Y(at));
        pts.forEach(function (p) { ctx.lineTo(X(p), Y(p)); });
        ctx.strokeStyle = pass[0]; ctx.lineWidth = pass[1]; ctx.setLineDash(pass[1] === 3 ? [10, 7] : []); ctx.stroke();
      });
      ctx.setLineDash([]);
      ctx.font = "700 11px \"Segoe UI\", system-ui, sans-serif"; ctx.textAlign = "center"; ctx.textBaseline = "middle";
      pts.forEach(function (p, i) {                    // stop number on the top-right shoulder of the marker
        var bx = X(p) + 13, by = Y(p) - 13;
        ctx.beginPath(); ctx.arc(bx, by, 9, 0, Math.PI * 2);
        ctx.fillStyle = i === 0 ? "#ffd54a" : "#10141a"; ctx.fill();
        ctx.lineWidth = 2; ctx.strokeStyle = i === 0 ? "#10141a" : col; ctx.stroke();
        ctx.fillStyle = i === 0 ? "#10141a" : "#ffffff"; ctx.fillText(String(i + 1), bx, by + 0.5);
      });
      var mx = (X(at) + X(pts[0])) / 2, my = (Y(at) + Y(pts[0])) / 2, label = fmtDist(pl.nearest.m);     // distance on the first leg
      ctx.font = "700 13px \"Segoe UI\", system-ui, sans-serif";
      ctx.lineWidth = 4; ctx.strokeStyle = "rgba(0,0,0,0.9)"; ctx.strokeText(label, mx, my - 10);
      ctx.fillStyle = "#ffd54a"; ctx.fillText(label, mx, my - 10);
    });
    ctx.restore();
  };

  function setOn(v) {
    on = !!v; saveOn(store(), on);
    var b = $("mt-route");
    if (b) { b.textContent = "Route: " + (on ? "On" : "Off"); b.className = on ? "mt-on" : ""; }
    recompute(); fillPanel(); H.redraw();
  }
  function fullscreen() {
    var el = $("main");
    if (document.fullscreenElement) { if (document.exitFullscreen) document.exitFullscreen(); return; }
    if (el && el.requestFullscreen) el.requestFullscreen().catch(function () { H.status("Fullscreen was refused by the browser.", true); });
    else H.status("This browser has no fullscreen.", true);
  }
  function screenshot() {
    var canvas = $("map");
    try {
      canvas.toBlob(function (blob) {
        if (!blob) { H.status("Screenshot failed.", true); return; }
        var a = document.createElement("a"), url = URL.createObjectURL(blob);
        a.href = url; a.download = shotName(H.current());
        document.body.appendChild(a); a.click(); a.remove();
        setTimeout(function () { URL.revokeObjectURL(url); }, 2000);
        H.status("Saved " + a.download + " to your Downloads folder.");
      }, "image/png");
    } catch (e) {                                      // index.html opened as a file: the browser locks the canvas
      H.status("Screenshot needs the launcher: open the map with \"Open Quest Map.bat\".", true);
    }
  }
  /* app.js calls this each time it has drawn the layer list: a zoom-to-all button on every item row. */
  api.decorateLayers = function () {
    var box = $("layer-groups");
    if (!box) return;
    Array.prototype.forEach.call(box.querySelectorAll("label.kind"), function (row) {
      var inp = row.querySelector("[data-layer]");
      if (!inp || row.querySelector(".zoom-all")) return;
      row.insertAdjacentHTML("beforeend", '<button type="button" class="small quiet zoom-all" data-zoom-layer="' + esc(inp.getAttribute("data-layer")) +
        '" title="Zoom the map to every spot of this item" aria-label="Zoom the map to every spot of this item">' +
        '<svg class="zoom-all-icon" viewBox="0 0 16 16" width="14" height="14" aria-hidden="true" focusable="false">' +
        '<circle cx="8" cy="8" r="4.2" fill="none" stroke="currentColor" stroke-width="1.5"/>' +
        '<path d="M8 0.8v3.4M8 11.8v3.4M0.8 8h3.4M11.8 8h3.4" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/>' +
        '<circle cx="8" cy="8" r="1" fill="currentColor"/></svg></button>');
    });
  };

  /* hooks from app.js: current(), bounds(), player(), wanted(), layerPoints(kind), inArea(kind, region), redraw(), resize(),
   * fit(x0, y0, x1, y1), showLayer(key), status(text, warn) */
  api.mount = function (hooks) {
    H = hooks; on = loadOn(store());
    var main = $("main"), box = $("layer-groups");
    if (main && !$("map-tools")) {
      var bar = document.createElement("div");
      bar.id = "map-tools"; bar.className = "map-tools";
      bar.innerHTML = '<button type="button" id="mt-route" title="Nearest spawn and a short collect route from your live dot, for the active quest">Route: On</button>' +
        '<button type="button" id="mt-full" class="quiet" title="Map on the whole screen (Esc to leave)">Fullscreen</button>' +
        '<button type="button" id="mt-shot" class="quiet" title="Save the map as you see it now as a PNG picture">Screenshot</button>';
      main.appendChild(bar);
      $("mt-route").onclick = function () { setOn(!on); };
      $("mt-full").onclick = fullscreen;
      $("mt-shot").onclick = screenshot;
      document.addEventListener("fullscreenchange", function () {
        $("mt-full").textContent = document.fullscreenElement ? "Exit fullscreen" : "Fullscreen";
        if (H.resize) H.resize();
      });
    }
    if (box) box.addEventListener("click", function (e) {
      var b = e.target && e.target.closest ? e.target.closest("[data-zoom-layer]") : null;
      if (!b) return;
      e.preventDefault(); e.stopPropagation();           // the button sits inside the row's label: do not also tick the box
      var key = b.getAttribute("data-zoom-layer"), bb = bbox(H.layerPoints(key));
      if (!bb) { H.status("No spots for this item on this map.", true); return; }
      H.showLayer(key);
      var pad = Math.max(6, Math.max(bb.x1 - bb.x0, bb.y1 - bb.y0) * 0.08);
      H.fit(Math.max(0, bb.x0 - pad), Math.max(0, bb.y0 - pad), Math.min(500, bb.x1 + pad), Math.min(500, bb.y1 + pad));   // stay on the map
    });
    var b = $("mt-route");
    if (b) { b.textContent = "Route: " + (on ? "On" : "Off"); b.className = on ? "mt-on" : ""; }
  };
  api.isOn = function () { return on; };
  api.plans = function () { return plans; };
  api.invalidate = function () { dirtyPlan = true; };
})(typeof window !== "undefined" ? window : globalThis);
