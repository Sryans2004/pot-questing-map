/* TT-94: live GPS / waypoint navigation for the PoT Questing Map (canvas map, not Leaflet).
 *
 * Heading convention (checked against app.js): heading is degrees, 0 = east / screen right, clockwise because screen y
 * grows downward (= UE yaw, what /api/position sends). app.js resolveHeading uses atan2(dy, dx) for a movement vector,
 * and drawArrow rotates the +x dart by that angle. So the bearing from the player to a target is atan2(dy, dx) too:
 *   target straight up on the map (smaller y)  -> bearing -90 = North
 *   target to the right (bigger x)            -> bearing   0 = East
 *   target straight down (bigger y)           -> bearing  90 = South
 *   target to the left (smaller x)            -> bearing 180 = West
 * Relative turn = bearing - heading, wrapped to (-180, 180]; positive = turn right (clockwise).
 *
 * Distance: world cm -> metres. Per axis: (max - min) / 500 / 100 metres per map unit (Gondwa TLC: x 16.1379 m, y 16.1543 m).
 */
(function (root) {
  "use strict";

  var ARRIVE_M = 25;
  var GPS_KEY = "oqm_gps_target";
  var SIDEBAR_KEY = "oqm_sidebar_collapsed";

  function norm180(d) {
    d = d % 360;
    if (d > 180) d -= 360;
    if (d <= -180) d += 360;
    return d;
  }
  function bearing(px, py, tx, ty) { return Math.atan2(ty - py, tx - px) * 180 / Math.PI; }
  function relativeTurn(hdg, brg) { return norm180(brg - hdg); }
  function turnCue(rel) {
    var a = Math.abs(rel);
    if (a <= 15) return "Straight ahead";
    if (a <= 60) return rel > 0 ? "Slight right" : "Slight left";
    if (a <= 135) return rel > 0 ? "Turn right" : "Turn left";
    return "Behind you";
  }
  var CARDINALS = ["E", "SE", "S", "SW", "W", "NW", "N", "NE"];   // index = round(bearing / 45), bearing 0 = East
  function cardinal(brg) {
    var b = ((brg % 360) + 360) % 360;
    return CARDINALS[Math.round(b / 45) % 8];
  }
  function metresPerUnit(bounds) {
    if (!bounds) return { x: 16.14, y: 16.14 };
    return { x: (bounds.max_x - bounds.min_x) / 500 / 100, y: (bounds.max_y - bounds.min_y) / 500 / 100 };
  }
  function distanceM(px, py, tx, ty, bounds) {
    var m = metresPerUnit(bounds);
    return Math.hypot((tx - px) * m.x, (ty - py) * m.y);
  }
  function fmtDist(m) { return m >= 1000 ? (m / 1000).toFixed(1) + " km" : Math.round(m) + " m"; }

  /* Screen rotation (deg, clockwise, 0 = pointing up) for the HUD arrow.
   * With heading: the arrow shows where the target is relative to where the player faces (0 = straight ahead).
   * Without heading: a compass arrow on the map (bearing -90 = North = up, so rotate by bearing + 90). */
  function arrowAngle(hdg, brg) {
    if (hdg != null && isFinite(hdg)) return relativeTurn(hdg, brg);
    return norm180(brg + 90);
  }

  var api = {
    ARRIVE_M: ARRIVE_M, SIDEBAR_KEY: SIDEBAR_KEY, GPS_KEY: GPS_KEY,
    norm180: norm180, bearing: bearing, relativeTurn: relativeTurn, turnCue: turnCue, cardinal: cardinal,
    metresPerUnit: metresPerUnit, distanceM: distanceM, fmtDist: fmtDist, arrowAngle: arrowAngle
  };
  root.OQMGPS = api;
  if (typeof document === "undefined") return;

  // ------------------------------------------------------------------ browser UI
  var H = null;                       // hooks from app.js
  var target = null;                  // {map, x, y, label}
  var $ = function (id) { return document.getElementById(id); };
  function esc(s) { return String(s == null ? "" : s).replace(/[&<>"]/g, function (c) { return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]; }); }

  function saveTarget() {
    try {
      if (target) localStorage.setItem(GPS_KEY, JSON.stringify(target));
      else localStorage.removeItem(GPS_KEY);
    } catch (e) { /* ignore */ }
  }
  function loadTarget() {
    try { var t = JSON.parse(localStorage.getItem(GPS_KEY) || "null"); if (t && isFinite(t.x) && isFinite(t.y)) target = t; } catch (e) { target = null; }
  }

  function activeTarget() { return target && H && target.map === H.current() ? target : null; }

  function setTarget(x, y, label, opts) {
    if (!H || !isFinite(x) || !isFinite(y)) return;
    target = { map: H.current(), x: +x, y: +y, label: label || "Custom GPS" };
    saveTarget();
    hidePopup();
    updateHud();
    H.redraw();
    if (opts && opts.focus) focus();
  }
  function clearTarget() { target = null; saveTarget(); updateHud(); if (H) H.redraw(); }

  function focus() {
    var t = activeTarget(); if (!t) return;
    var p = H.player();
    if (p && p.x != null) H.fitBox(Math.min(p.x, t.x), Math.min(p.y, t.y), Math.max(p.x, t.x), Math.max(p.y, t.y));
    else H.focus(t.x, t.y, Math.max(H.viewScale(), 6));
  }

  // ------------------------------------------------------------------ HUD
  function updateHud() {
    var hud = $("gps-hud"); if (!hud || !H) return;
    var t = activeTarget();
    hud.hidden = !t;
    if (!t) return;
    var p = H.player();
    var arrow = $("gps-arrow"), cue = $("gps-cue"), dist = $("gps-dist"), arr = $("gps-arrived");
    $("gps-label").textContent = t.label;
    hud.classList.remove("arrived", "waiting");
    if (!p || p.x == null) {
      arrow.style.transform = "rotate(0deg)";
      arrow.classList.add("none");
      cue.textContent = "Waiting for live position\u2026";
      dist.textContent = "\u2014";
      arr.hidden = true;
      hud.classList.add("waiting");
      return;
    }
    arrow.classList.remove("none");
    var brg = bearing(p.x, p.y, t.x, t.y);
    var m = distanceM(p.x, p.y, t.x, t.y, H.bounds());
    var hdg = p.heading != null && isFinite(p.heading) ? p.heading : null;
    arrow.style.transform = "rotate(" + arrowAngle(hdg, brg).toFixed(1) + "deg)";
    var arrived = m <= ARRIVE_M;
    if (arrived) {
      cue.textContent = "You are here";
      hud.classList.add("arrived");
    } else if (hdg != null) {
      cue.textContent = turnCue(relativeTurn(hdg, brg));
    } else {
      cue.textContent = "Head " + cardinal(brg);
    }
    dist.textContent = fmtDist(m) + (p.stale ? " (last known)" : "");
    arr.hidden = !arrived;
  }

  // ------------------------------------------------------------------ map drawing
  function draw(ctx, view) {
    var t = activeTarget(); if (!t) return;
    var now = (typeof performance !== "undefined" ? performance.now() : Date.now());
    var TX = view.ox + t.x * view.scale, TY = view.oy + t.y * view.scale;
    var p = H.player();
    ctx.save();
    if (p && p.x != null) {
      var px = p.dx != null ? p.dx : p.x, py = p.dy != null ? p.dy : p.y;
      var PX = view.ox + px * view.scale, PY = view.oy + py * view.scale;
      var m = distanceM(p.x, p.y, t.x, t.y, H.bounds());
      var col = m <= ARRIVE_M ? "#3ddc84" : "#22e0ff";
      ctx.lineCap = "round";
      ctx.beginPath(); ctx.moveTo(PX, PY); ctx.lineTo(TX, TY);
      ctx.lineWidth = 7; ctx.strokeStyle = "rgba(5,8,12,.75)"; ctx.setLineDash([]); ctx.stroke();
      ctx.beginPath(); ctx.moveTo(PX, PY); ctx.lineTo(TX, TY);
      ctx.lineWidth = 3.5; ctx.strokeStyle = col;
      ctx.setLineDash([14, 10]);
      ctx.lineDashOffset = -((now / 40) % 24);          // dashes march toward the target
      ctx.stroke();
      ctx.setLineDash([]);
    }
    // pulsing target beacon
    var pulse = (now % 1400) / 1400;
    ctx.beginPath(); ctx.arc(TX, TY, 16 + pulse * 22, 0, Math.PI * 2);
    ctx.lineWidth = 3; ctx.strokeStyle = "rgba(34,224,255," + (0.8 * (1 - pulse)).toFixed(3) + ")"; ctx.stroke();
    [["rgba(5,8,12,.85)", 7], ["#22e0ff", 3.5]].forEach(function (c) {
      ctx.strokeStyle = c[0]; ctx.lineWidth = c[1];
      ctx.beginPath(); ctx.arc(TX, TY, 15, 0, Math.PI * 2); ctx.stroke();
    });
    ctx.beginPath(); ctx.arc(TX, TY, 5, 0, Math.PI * 2); ctx.fillStyle = "#ffd54a"; ctx.fill();
    ctx.lineWidth = 2; ctx.strokeStyle = "#05080c"; ctx.stroke();
    ctx.font = "700 13px Segoe UI"; ctx.textAlign = "center"; ctx.textBaseline = "alphabetic";
    var ly = TY - 26;
    var label = t.label;
    var w = ctx.measureText(label).width;
    ctx.fillStyle = "rgba(8,12,16,.82)";
    ctx.fillRect(TX - w / 2 - 6, ly - 14, w + 12, 19);
    ctx.lineWidth = 1; ctx.strokeStyle = "#22e0ff"; ctx.strokeRect(TX - w / 2 - 6, ly - 14, w + 12, 19);
    ctx.fillStyle = "#bff6ff"; ctx.fillText(label, TX, ly);
    ctx.restore();
  }
  function animating() { return !!activeTarget(); }

  // ------------------------------------------------------------------ popup (right-click / marker click)
  var popupAt = null;
  function hidePopup() { var el = $("map-popup"); if (el) el.hidden = true; popupAt = null; }
  function showPopup(px, py, hit) {
    var el = $("map-popup"); if (!el || !H) return;
    var u = hit ? [hit.x, hit.y] : H.toUnits(px, py);
    if (!hit && (u[0] < 0 || u[0] > 500 || u[1] < 0 || u[1] > 500)) { hidePopup(); return; }
    popupAt = { x: u[0], y: u[1], label: hit ? hit.label : null, pinId: hit && hit.pinId };
    var poi = H.poiAt(u[0], u[1]);
    var title = hit ? hit.label : (poi ? poi + " (" + u[0].toFixed(0) + ", " + u[1].toFixed(0) + ")" : u[0].toFixed(1) + ", " + u[1].toFixed(1));
    var html = '<div class="mp-title">' + esc(title) + "</div>" +
      '<button type="button" class="mp-gps" data-mp="gps">GPS here</button>' +
      (hit && hit.pinId ? '<button type="button" class="quiet" data-mp="rmpin">Remove pin</button>'
                        : '<button type="button" class="quiet" data-mp="pin">Drop pin</button>');
    if (activeTarget()) html += '<button type="button" class="quiet" data-mp="clear">Clear GPS</button>';
    el.innerHTML = html;
    el.hidden = false;
    var s = H.size();
    el.style.left = Math.max(4, Math.min(px + 6, s.w - el.offsetWidth - 6)) + "px";
    el.style.top = Math.max(4, Math.min(py + 6, s.h - el.offsetHeight - 6)) + "px";
  }
  function popupClick(e) {
    var b = e.target.closest("[data-mp]"); if (!b || !popupAt) return;
    var act = b.getAttribute("data-mp"), at = popupAt;
    if (act === "gps") setTarget(at.x, at.y, at.label || gpsLabelAt(at.x, at.y));
    else if (act === "pin") { hidePopup(); H.dropPin(at.x, at.y); }
    else if (act === "rmpin") { hidePopup(); H.removePin(at.pinId); }
    else if (act === "clear") { hidePopup(); clearTarget(); }
  }
  function gpsLabelAt(x, y) { var poi = H.poiAt(x, y); return poi ? "Custom GPS \u00b7 " + poi : "Custom GPS"; }

  // ------------------------------------------------------------------ sidebar toggle
  function sidebarCollapsed() { return document.body.classList.contains("sidebar-collapsed"); }
  function applySidebar(collapsed, save) {
    document.body.classList.toggle("sidebar-collapsed", !!collapsed);
    document.documentElement.classList.remove("sidebar-collapsed-pre");
    var b = $("sidebar-toggle");
    if (b) {
      b.innerHTML = collapsed ? "\u203A" : "\u2039";
      b.title = collapsed ? "Show sidebar" : "Hide sidebar";
      b.setAttribute("aria-label", b.title);
      b.setAttribute("aria-expanded", collapsed ? "false" : "true");
    }
    if (save) { try { localStorage.setItem(SIDEBAR_KEY, collapsed ? "1" : "0"); } catch (e) { /* ignore */ } }
    if (H) H.resize();
  }
  function initSidebar() {
    var collapsed = false;
    try { collapsed = localStorage.getItem(SIDEBAR_KEY) === "1"; } catch (e) { /* ignore */ }
    applySidebar(collapsed, false);
    var b = $("sidebar-toggle");
    if (b) b.onclick = function () { applySidebar(!sidebarCollapsed(), true); };
    var side = $("side");
    if (side) side.addEventListener("transitionend", function (e) { if (e.propertyName === "width" || e.propertyName === "min-width") H.resize(); });
  }

  api.mount = function (hooks) {
    H = hooks;
    loadTarget();
    initSidebar();
    var hud = $("gps-hud");
    if (hud) {
      $("gps-clear").onclick = clearTarget;
      $("gps-focus").onclick = focus;
    }
    var pop = $("map-popup");
    if (pop) pop.onclick = popupClick;
    var canvas = $("map");
    canvas.addEventListener("contextmenu", function (e) {
      e.preventDefault();
      var r = canvas.getBoundingClientRect(), px = e.clientX - r.left, py = e.clientY - r.top;
      H.hideTip();
      showPopup(px, py, H.hitAt(px, py));
    });
    document.addEventListener("mousedown", function (e) {
      var pop2 = $("map-popup");
      if (pop2 && !pop2.hidden && !pop2.contains(e.target)) hidePopup();
    }, true);
    document.addEventListener("keydown", function (e) { if (e.key === "Escape") hidePopup(); });
    canvas.addEventListener("wheel", hidePopup, { passive: true });
    updateHud();
  };
  api.setTarget = setTarget;
  api.clear = clearTarget;
  api.focus = focus;
  api.target = function () { return target; };
  api.activeTarget = activeTarget;
  api.draw = draw;
  api.animating = animating;
  api.updateHud = updateHud;
  api.showPopup = showPopup;
  api.hidePopup = hidePopup;
  api.onMap = function () { hidePopup(); updateHud(); };
  api.setSidebar = applySidebar;
  api.sidebarCollapsed = sidebarCollapsed;
})(typeof window !== "undefined" ? window : globalThis);
