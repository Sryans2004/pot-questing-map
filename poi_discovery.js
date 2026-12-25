/* TT-86: discovered vs undiscovered POIs for the PoT Questing Map.
 * Per map, saved in localStorage under "oqm_discovered_pois_<map>" as a JSON list of POI (region) ids.
 * Plain JS, works in the browser and under node (tests). */
(function (root) {
  "use strict";
  var PREFIX = "oqm_discovered_pois_";
  function key(map) { return PREFIX + (map || ""); }
  function load(storage, map) {
    var out = {};
    try {
      var v = JSON.parse((storage && storage.getItem(key(map))) || "[]");
      if (Array.isArray(v)) v.forEach(function (id) { if (id) out[String(id)] = true; });
      else if (v && typeof v === "object") Object.keys(v).forEach(function (id) { if (v[id]) out[id] = true; });
    } catch (e) { /* bad or blocked storage */ }
    return out;
  }
  function save(storage, map, set) {
    try { storage.setItem(key(map), JSON.stringify(Object.keys(set).filter(function (k) { return set[k]; }).sort())); } catch (e) { /* ignore */ }
    return set;
  }
  function norm(s) { return String(s || "").toLowerCase().replace(/[^a-z0-9]/g, ""); }
  /* Find the region a live report names: by id first, then by name (case / spacing insensitive). */
  function resolve(regions, poiId, poiName) {
    regions = regions || [];
    var i;
    if (poiId) for (i = 0; i < regions.length; i++) if (regions[i].id === poiId) return regions[i];
    if (poiName) {
      var n = norm(poiName);
      for (i = 0; i < regions.length; i++) if (norm(regions[i].name) === n || norm(regions[i].id) === n) return regions[i];
    }
    return null;
  }
  /* Mark a POI discovered. Returns true when it was newly discovered. */
  function mark(set, region) {
    if (!region || !region.id || set[region.id]) return false;
    set[region.id] = true;
    return true;
  }
  function toggle(set, id) {
    if (!id) return false;
    if (set[id]) delete set[id]; else set[id] = true;
    return !!set[id];
  }
  function reset(set) { Object.keys(set).forEach(function (k) { delete set[k]; }); return set; }
  function count(set) { return Object.keys(set).filter(function (k) { return set[k]; }).length; }

  /* Label look: undiscovered = bold italic golden-amber with amber pill + star badge;
     discovered = calm silver-white on a dark pill + check badge. */
  var STYLE = {
    undiscovered: { fill: "#ffd166", border: "#ffb703", pill: "rgba(28,18,4,0.86)", badge: "\u2726", badgeFill: "#ffb703", font: "italic 800 " },
    discovered: { fill: "#d8e2ec", border: "rgba(150,170,190,0.55)", pill: "rgba(8,12,18,0.80)", badge: "\u2713", badgeFill: "#8fd3a8", font: "700 " }
  };
  function style(discovered) { return discovered ? STYLE.discovered : STYLE.undiscovered; }

  var api = { PREFIX: PREFIX, key: key, load: load, save: save, resolve: resolve, mark: mark, toggle: toggle,
              reset: reset, count: count, style: style, STYLE: STYLE };
  if (typeof module === "object" && module.exports) module.exports = api;
  root.OQMDiscovery = api;
})(typeof window !== "undefined" ? window : globalThis);
