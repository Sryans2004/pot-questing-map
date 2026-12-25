/* J694 offline quest map: active-quest state (bug 1 fix). Pure functions, no DOM; works in the browser (window.QuestState) and
 * in node (require) for tests.
 *
 * Why Potservers' quest panel gets stuck (reproduced in tests/offline_quest_map/potservers_repro.js, ported from the backup's
 * site/js/shared-LNZMY5FK.mjs class K):
 *   - accept() keeps the old quest when a read comes back empty ("Keep collection quests visible", no apply), so a finished or
 *     abandoned quest stays on the map forever until something else is read;
 *   - accept() only applies a new read after 2 identical frames in a row, so a count that changes (or OCR jitter) every frame
 *     never replaces the old quest;
 *   - there is no refresh control, and picking a quest from search ADDS it (toggle), it never replaces the current one.
 *
 * Here the active quest list is plain data that is re-validated against the quest catalog on every load / refresh, and every
 * derived thing (spawn kinds, counts, area) is recomputed from the catalog, never cached in the saved state. refresh() always
 * succeeds: it drops unknown / other-map quests, clears stale caches and busy flags, bumps rev, and can replace the quest.
 */
(function (root, factory) {
  if (typeof module === "object" && module.exports) module.exports = factory();
  else root.QuestState = factory();
}(typeof self !== "undefined" ? self : this, function () {
  "use strict";
  var VERSION = 2;
  var STORAGE_KEY = "oqm-quest-state-v2";

  var DEFAULT_MAP = "gondwa_tlc";

  function empty(map) {
    return { v: VERSION, map: map || "", active: [], auto: [], hidden: {}, layers: [], rev: 0, busy: false, savedAt: 0 };
  }

  function questIndex(mapData) {
    var idx = {};
    ((mapData && mapData.quests) || []).forEach(function (q) { idx[q.id] = q; });
    return idx;
  }

  function uniq(a) {
    var s = {}, out = [];
    a.forEach(function (x) { if (typeof x === "string" && x && !s[x]) { s[x] = 1; out.push(x); } });
    return out;
  }

  function has(o, k) { return Object.prototype.hasOwnProperty.call(o, k); }

  /* The map to open: the one in the link, else the last one used, else Gondwa TLC. A last map saved before Gondwa TLC became
   * the default (no matching defaultMap mark) is ignored once, so the new default really opens. */
  function startMap(asked, saved, data) {
    data = data || {};
    if (asked && has(data, asked)) return asked;
    if (saved && saved.defaultMap === DEFAULT_MAP && saved.lastMap && has(data, saved.lastMap)) return saved.lastMap;
    return has(data, DEFAULT_MAP) ? DEFAULT_MAP : Object.keys(data)[0] || DEFAULT_MAP;
  }

  /* Any saved value (string, object, garbage) -> a valid state for `map`, keeping only quests that exist on that map now. */
  function load(raw, map, mapData) {
    var s = raw;
    if (typeof raw === "string") { try { s = JSON.parse(raw); } catch (e) { s = null; } }
    if (!s || typeof s !== "object") return empty(map);
    var byMap = s.byMap && typeof s.byMap === "object" ? s.byMap : null;     // v2 keeps one list per map
    var src = byMap ? (byMap[map] || {}) : (s.map === map ? s : {});
    var idx = questIndex(mapData);
    var active = uniq(Array.isArray(src.active) ? src.active : []).filter(function (id) { return !!idx[id]; });
    var auto = uniq(Array.isArray(src.auto) ? src.auto : []).filter(function (id) { return active.indexOf(id) >= 0; });
    var hidden = {};
    if (src.hidden && typeof src.hidden === "object") {
      Object.keys(src.hidden).forEach(function (k) { if (src.hidden[k] === true) hidden[k] = true; });
    }
    var known = (mapData && mapData.layers) || {};
    var layers = uniq(Array.isArray(src.layers) ? src.layers : []).filter(function (k) { return has(known, k); });
    return { v: VERSION, map: map, active: active, auto: auto, hidden: hidden, layers: layers, rev: (+src.rev || 0) + 1, busy: false, savedAt: +src.savedAt || 0 };
  }

  function save(state, previousRaw) {
    var all = null;
    if (typeof previousRaw === "string") { try { all = JSON.parse(previousRaw); } catch (e) { all = null; } }
    if (!all || typeof all !== "object" || !all.byMap) all = { v: VERSION, byMap: {} };
    all.v = VERSION;
    all.byMap[state.map] = { active: state.active.slice(), auto: (state.auto || []).slice(), hidden: Object.assign({}, state.hidden),
                             layers: (state.layers || []).slice(), rev: state.rev, savedAt: Date.now() };
    return JSON.stringify(all);
  }

  function next(state, patch) {
    var s = Object.assign({}, state, patch);
    s.rev = (state.rev || 0) + 1;
    s.busy = false;
    return s;
  }

  function add(state, id) {
    if (state.active.indexOf(id) >= 0) return next(state, {});
    return next(state, { active: state.active.concat([id]) });
  }

  function remove(state, id) {
    return next(state, {
      active: state.active.filter(function (x) { return x !== id; }),
      auto: (state.auto || []).filter(function (x) { return x !== id; }),
    });
  }

  /* Replace the quest `oldId` (or everything when oldId is empty) with `newId`. */
  function replace(state, newId, oldId) {
    var a, au;
    if (oldId && state.active.indexOf(oldId) >= 0) {
      a = state.active.map(function (x) { return x === oldId ? newId : x; });
      au = (state.auto || []).filter(function (x) { return x !== oldId; });
    } else {
      a = [newId];
      au = [];
    }
    return next(state, { active: uniq(a), auto: au, hidden: {} });
  }

  function clear(state) { return next(state, { active: [], auto: [], hidden: {} }); }

  function isAuto(state, id) { return (state.auto || []).indexOf(id) >= 0; }

  /* Merge auto-detected quest IDs with any manually pinned quests (unbounded count; removes completed auto quests). */
  function syncAuto(state, detectedIds, mapData) {
    var idx = questIndex(mapData);
    var prevAuto = state.auto || [];
    var manual = (state.active || []).filter(function (id) { return prevAuto.indexOf(id) < 0 && !!idx[id]; });
    var validAuto = uniq(Array.isArray(detectedIds) ? detectedIds : []).filter(function (id) { return !!idx[id]; });
    var active = uniq(manual.concat(validAuto));
    return next(state, { active: active, auto: validAuto });
  }

  function toggleKind(state, kind) {
    var h = Object.assign({}, state.hidden);
    if (h[kind]) delete h[kind]; else h[kind] = true;
    return next(state, { hidden: h });
  }

  /* Map layers switched on by hand (separate from quests; Refresh and Clear quest leave them alone). */
  function setLayers(state, keys, on) {
    var cur = state.layers || [];
    return next(state, { layers: on ? uniq(cur.concat(keys)) : cur.filter(function (k) { return keys.indexOf(k) < 0; }) });
  }

  function toggleLayer(state, key) { return setLayers(state, [key], (state.layers || []).indexOf(key) < 0); }

  /* [{name, keys: [layer ids]}] by category, both sorted by name; text keeps layers whose name or category has every word. */
  function layerGroups(mapData, text) {
    var layers = (mapData && mapData.layers) || {}, by = {}, words = wordsOf(text);
    Object.keys(layers).forEach(function (k) {
      var L = layers[k], g = L.category || "Other", hay = plain(L.name + " " + k + " " + g);
      if (words.every(function (w) { return hay.indexOf(w) >= 0; })) (by[g] = by[g] || []).push(k);
    });
    return Object.keys(by).sort().map(function (g) {
      return { name: g, keys: by[g].sort(function (a, b) { return layers[a].name.localeCompare(layers[b].name); }) };
    });
  }

  /* What the game files say about a quest that Ryan should know. warn = it may not be offered here; the rest is information. */
  function badges(q) {
    var out = [], flags = q.remote_config_flags || [];
    if (q.enabled_in_asset === false) out.push({ id: "disabled", warn: true, label: "Off in game files", title: "This quest is switched off in the game files." });
    if (q.giver_placed === false) out.push({ id: "no-giver", warn: true, label: "No giver on this map", title: "Its quest giver is not placed anywhere on this map." });
    if (q.enabled_maps_includes_gondwa === false) out.push({ id: "map-not-listed", warn: true, label: "Gondwa not listed", title: "The quest's own map list does not include Gondwa." });
    if (flags.length) out.push({ id: "server-switch", warn: false, label: "Server switch", title: "The server can turn this on or off. The game files do not say which: " + flags.join(", ") });
    return out;
  }

  /* f = {type, share: "group"|"solo", who, avail: "ok"|"warn"|"switch"|"no-switch"}; an empty value means any. */
  function matches(q, f) {
    if (f.type && q.type !== f.type) return false;
    if (f.share && (q.share === "group") !== (f.share === "group")) return false;
    if (f.who && (q.audience || []).indexOf(f.who) < 0) return false;
    if (f.avail) {
      var b = badges(q), warn = b.some(function (x) { return x.warn; }), sw = b.some(function (x) { return x.id === "server-switch"; });
      if (f.avail === "ok" && warn) return false;
      if (f.avail === "warn" && !warn) return false;
      if (f.avail === "switch" && !sw) return false;
      if (f.avail === "no-switch" && sw) return false;
    }
    return true;
  }

  /* The refresh that always works: re-validate against the CURRENT catalog for state.map, drop anything stale, optionally
   * replace one quest (opts.replaceWith, opts.replaceOld) and return a fresh state. Never throws. */
  function refresh(state, mapData, opts) {
    opts = opts || {};
    var base;
    try { base = load(JSON.parse(JSON.stringify(state || {})), (mapData && mapData.id) || (state && state.map) || "", mapData); }
    catch (e) { base = empty(mapData && mapData.id); }
    // load() already bumped rev; keep rev strictly increasing versus the input state
    base.rev = Math.max(base.rev, ((state && +state.rev) || 0) + 1);
    var idx = questIndex(mapData);
    if (opts.replaceWith) {
      if (!idx[opts.replaceWith]) return base;
      base = replace(base, opts.replaceWith, opts.replaceOld || "");
    }
    // Refresh is a full reset of view state: spawn kinds hidden earlier (maybe for an old quest) are shown again, so a saved
    // toggle can never hide the refreshed / replacement quest's spawns.
    base.hidden = {};
    base.busy = false;
    return base;
  }

  /* Everything the map must draw for the active quests, recomputed from the catalog every time:
   * [{questId, questName, itemId, itemName, count, kind, kindName, icon, ring, points, shown}] */
  function wanted(state, mapData) {
    var idx = questIndex(mapData), out = [];
    var layers = (mapData && mapData.layers) || {};
    state.active.forEach(function (qid) {
      var q = idx[qid];
      if (!q) return;
      q.tasks.forEach(function (t) {
        t.items.forEach(function (it) {
          it.kinds.forEach(function (k) {
            var L = layers[k];
            if (!L || !L.points || !L.points.length) return;
            out.push({ questId: qid, questName: q.name, region: q.region_id, taskType: t.type, itemId: it.id, itemName: it.name,
                       count: it.count, kind: k, kindName: L.name, icon: L.icon, ring: L.ring || null, points: L.points.length,
                       shown: !state.hidden[k] });
          });
        });
      });
    });
    return out;
  }

  function plain(text) {
    return String(text || "").toLowerCase().normalize("NFKD").replace(/[̀-ͯ]/g, "").replace(/[^a-z0-9]+/g, " ").trim();
  }
  function wordsOf(text) { return plain(text).split(" ").filter(Boolean); }

  /* Quests with every word of `text` that pass the filters. No text and no filter = nothing (not a wall of 813 quests). */
  function search(mapData, text, limit, filters) {
    var words = wordsOf(text), f = filters || {};
    var filtering = !!(f.type || f.share || f.who || f.avail);
    if (!words.length && !filtering) return { total: 0, shown: [] };
    var hits = [];
    ((mapData && mapData.quests) || []).forEach(function (q) {
      var hay = (q._search = q._search || [q.name, q.detail || "", q.location || "", q.share || "", q.type || ""].concat(
        q.tasks.map(function (t) { return t.name || ""; }),
        q.tasks.reduce(function (a, t) { return a.concat(t.items.map(function (i) { return i.name + " " + i.id.replace(/_/g, " "); })); }, [])
      ).join(" ").toLowerCase());
      if (matches(q, f) && words.every(function (w) { return hay.indexOf(w) >= 0; })) hits.push(q);
    });
    return { total: hits.length, shown: hits.slice(0, limit || 30) };
  }

  return { DEFAULT_MAP: DEFAULT_MAP, startMap: startMap, setLayers: setLayers, toggleLayer: toggleLayer, layerGroups: layerGroups,
           badges: badges, matches: matches, VERSION: VERSION, STORAGE_KEY: STORAGE_KEY, empty: empty, load: load, save: save, add: add, remove: remove,
           replace: replace, clear: clear, isAuto: isAuto, syncAuto: syncAuto, toggleKind: toggleKind, refresh: refresh, wanted: wanted, search: search };
}));
