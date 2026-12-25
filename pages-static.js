/* GitHub Pages copy of the PoT Questing Map (static hosting, no local launcher).
 * 1. Live dot + quest OCR need the PC launcher (/api/*). On a static host those calls 404,
 *    so the PC-only controls are turned off and say so once, instead of retrying.
 * 2. Phones: start with the sidebar closed so the map is visible, and add one-finger pan,
 *    pinch zoom and tap (tap acts like a mouse click on the map).
 */
(function () {
  "use strict";
  var host = location.hostname;
  var local = location.protocol === "file:" || host === "localhost" || host === "127.0.0.1" || host === "::1" || /^192\.168\./.test(host) || /^10\./.test(host) || /^100\./.test(host);
  function $(id) { return document.getElementById(id); }

  if (!local) {
    document.documentElement.className += " oqm-static";
    var msg = "Live dot and quest auto-detect only work on the PC running the quest map. On this web copy, search quests and tap the map instead.";
    ["live-toggle", "auto-quest-toggle", "detect-quests-now", "auto-start-live"].forEach(function (id) {
      var el = $(id);
      if (!el) return;
      el.disabled = true;
      el.title = msg;
    });
    var live = $("live-status");
    if (live) live.textContent = "Live dot is off (PC only).";
    var aq = $("auto-quest-status");
    if (aq) aq.textContent = "Auto-detect is off (PC only).";
    var bar = document.querySelector(".auto-quest-bar");
    if (bar && !$("pages-static-note")) {
      var n = document.createElement("div");
      n.id = "pages-static-note";
      n.textContent = "Web copy: quest search, layers, nesting and GPS pins work here. Live tracking and quest auto-detect run only on the PC.";
      bar.parentNode.insertBefore(n, bar.nextSibling);
    }
  }

  // Phones: close the sidebar on first visit so the map is not covered.
  var phone = window.matchMedia && window.matchMedia("(max-width: 760px)").matches;
  if (phone) {
    var saved = null;
    try { saved = localStorage.getItem("oqm_sidebar_collapsed"); } catch (e) { /* ignore */ }
    if (saved === null) {
      document.body.classList.add("sidebar-collapsed");
      document.documentElement.classList.remove("sidebar-collapsed-pre");
      var b = $("sidebar-toggle");
      if (b) { b.innerHTML = "\u203A"; b.title = "Show sidebar"; b.setAttribute("aria-label", "Show sidebar"); b.setAttribute("aria-expanded", "false"); }
      window.dispatchEvent(new Event("resize"));
      // The map fitted itself while the sidebar still covered it, so fit it to the full screen now
      // (unless the link asked for a specific view, quest or player spot).
      var c = $("map");
      if (window.__oqm && c && !/#(view|quest|player)=/.test(location.hash)) {
        var w = c.clientWidth, h = c.clientHeight;
        var sc = Math.max(0.5, Math.min(60, Math.min((w - 20) / 500, (h - 20) / 500)));
        window.__oqm.setView(sc, 250, 250);
      }
    }
  }

  // Touch: pan, pinch, tap.
  var canvas = $("map");
  if (!canvas || !window.__oqm) return;
  var touches = {};
  var start = null, pinch = null, moved = false;

  function view() { return window.__oqm.view(); }
  function rel(t) { var r = canvas.getBoundingClientRect(); return { x: t.clientX - r.left, y: t.clientY - r.top }; }
  function list(e) { return Array.prototype.slice.call(e.touches); }
  function setViewAt(scale, px, py, ux, uy) {
    // keep map point (ux, uy) under screen point (px, py)
    var o = window.__oqm;
    var cx = ux + (canvas.clientWidth / 2 - px) / scale;
    var cy = uy + (canvas.clientHeight / 2 - py) / scale;
    o.setView(scale, cx, cy);
  }
  function unitsAt(px, py) { var v = view(); return [(px - v.ox) / v.scale, (py - v.oy) / v.scale]; }

  canvas.addEventListener("touchstart", function (e) {
    var ts = list(e);
    if (ts.length === 1) {
      var p = rel(ts[0]);
      start = { x: p.x, y: p.y, cx: ts[0].clientX, cy: ts[0].clientY, v: view(), t: Date.now() };
      pinch = null; moved = false;
    } else if (ts.length >= 2) {
      var a = rel(ts[0]), c = rel(ts[1]);
      var mx = (a.x + c.x) / 2, my = (a.y + c.y) / 2;
      var u = unitsAt(mx, my);
      pinch = { d: Math.hypot(c.x - a.x, c.y - a.y) || 1, scale: view().scale, ux: u[0], uy: u[1] };
      start = null; moved = true;
    }
    if (e.cancelable) e.preventDefault();
  }, { passive: false });

  canvas.addEventListener("touchmove", function (e) {
    var ts = list(e);
    if (pinch && ts.length >= 2) {
      var a = rel(ts[0]), c = rel(ts[1]);
      var d = Math.hypot(c.x - a.x, c.y - a.y) || 1;
      var mx = (a.x + c.x) / 2, my = (a.y + c.y) / 2;
      var sc = Math.max(0.5, Math.min(60, pinch.scale * d / pinch.d));
      setViewAt(sc, mx, my, pinch.ux, pinch.uy);
    } else if (start && ts.length === 1) {
      var p = rel(ts[0]);
      var dx = p.x - start.x, dy = p.y - start.y;
      if (Math.hypot(dx, dy) > 6) moved = true;
      if (moved) {
        var v = start.v;
        var cx = (canvas.clientWidth / 2 - (v.ox + dx)) / v.scale;
        var cy = (canvas.clientHeight / 2 - (v.oy + dy)) / v.scale;
        window.__oqm.setView(v.scale, cx, cy);
      }
    }
    if (e.cancelable) e.preventDefault();
  }, { passive: false });

  function endTouch(e) {
    var ts = list(e);
    if (ts.length === 0) {
      if (start && !moved && Date.now() - start.t < 600) {
        var opts = { bubbles: true, cancelable: true, clientX: start.cx, clientY: start.cy, button: 0 };
        canvas.dispatchEvent(new MouseEvent("mousedown", opts));
        window.dispatchEvent(new MouseEvent("mouseup", opts));
      }
      start = null; pinch = null;
    } else if (ts.length === 1) {
      var p = rel(ts[0]);
      start = { x: p.x, y: p.y, cx: ts[0].clientX, cy: ts[0].clientY, v: view(), t: 0 };
      pinch = null; moved = true;
    }
  }
  canvas.addEventListener("touchend", endTouch);
  canvas.addEventListener("touchcancel", function () { start = null; pinch = null; });
})();
