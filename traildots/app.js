/* Trail Dots MN — ride real mountain bike trails, collect virtual dots.
 *
 * How it works
 *  1. Trail geometry comes from OpenStreetMap through the Overpass API
 *     (ways tagged for mountain biking) and is cached in localStorage so it
 *     still works at a trailhead with no signal.
 *  2. Dots are laid along every trail at a fixed spacing. Riding within a few
 *     metres of a dot (GPS) collects it. Dots on trail you have never ridden
 *     before are orange and worth double: this pushes you to explore the whole
 *     system over the season.
 *  3. Optional mosquitoes travel the same trail network (shortest-path chase on
 *     a graph built from the trails). They only move while you are moving, so
 *     stopping is always safe. Bug-spray dots turn the tables for a while.
 */
(() => {
'use strict';

// ─── Utilities ────────────────────────────────────────────────────────────
const $ = (s) => document.querySelector(s);
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const now = () => Date.now();
const LS = {
  get(k, d) { try { const v = localStorage.getItem(k); return v == null ? d : JSON.parse(v); } catch { return d; } },
  set(k, v) {
    try { localStorage.setItem(k, JSON.stringify(v)); return true; }
    catch { evictTrailCache(k); try { localStorage.setItem(k, JSON.stringify(v)); return true; } catch { return false; } }
  },
};
function evictTrailCache(keep) {
  // Drop the oldest cached trail download to make room.
  const keys = Object.keys(localStorage).filter((k) => k.startsWith('td:trails:') && k !== keep);
  keys.sort((a, b) => (LS.get(a, {}).at || 0) - (LS.get(b, {}).at || 0));
  if (keys[0]) localStorage.removeItem(keys[0]);
}
function haversine(lat1, lng1, lat2, lng2) {
  const R = 6371000, r = Math.PI / 180;
  const dLat = (lat2 - lat1) * r, dLng = (lng2 - lng1) * r;
  const a = Math.sin(dLat / 2) ** 2 + Math.cos(lat1 * r) * Math.cos(lat2 * r) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(a));
}
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

let toastTimer;
function toast(msg, ms = 2600) {
  const t = $('#toast'); t.textContent = msg; t.classList.remove('hidden');
  clearTimeout(toastTimer); toastTimer = setTimeout(() => t.classList.add('hidden'), ms);
}
function loading(msg) {
  if (msg) { $('#loading-msg').textContent = msg; $('#loading').classList.remove('hidden'); }
  else $('#loading').classList.add('hidden');
}

// ─── Settings ─────────────────────────────────────────────────────────────
const DEFAULTS = { units: 'mi', mosq: 'normal', spacing: 25, sound: true, voice: true, vibrate: true, weightLb: 180 };
const S = Object.assign({}, DEFAULTS, LS.get('td:settings', {}));
const saveSettings = () => LS.set('td:settings', S);
const MOSQ_LEVEL = { off: 0, easy: 0.6, normal: 0.8, hard: 0.95 };

const fmtDist = (m) => S.units === 'mi' ? (m / 1609.344).toFixed(2) : (m / 1000).toFixed(2);
const distU = () => S.units === 'mi' ? 'mi' : 'km';
const fmtSpeed = (ms) => S.units === 'mi' ? (ms * 2.23694).toFixed(1) : (ms * 3.6).toFixed(1);
const speedU = () => S.units === 'mi' ? 'mph' : 'km/h';
function fmtTime(sec) {
  sec = Math.floor(sec);
  const h = Math.floor(sec / 3600), m = Math.floor((sec % 3600) / 60), s = sec % 60;
  return h ? `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}` : `${m}:${String(s).padStart(2, '0')}`;
}

// ─── Map ──────────────────────────────────────────────────────────────────
const map = L.map('map', { zoomControl: false, preferCanvas: true, attributionControl: true }).setView([46.3, -94.2], 6);
const baseLayers = {
  'Dark': L.tileLayer('https://server.arcgisonline.com/ArcGIS/rest/services/Canvas/World_Dark_Gray_Base/MapServer/tile/{z}/{y}/{x}', {
    maxZoom: 20, maxNativeZoom: 16, attribution: 'Basemap © Esri, HERE, Garmin, © OpenStreetMap contributors' }),
  'Satellite': L.tileLayer('https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}', {
    maxZoom: 19, attribution: 'Imagery © Esri' }),
  'Streets': L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
    maxZoom: 19, attribution: '© <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>' }),
};
const savedBase = LS.get('td:base', 'Dark');
(baseLayers[savedBase] || baseLayers.Dark).addTo(map);
L.control.layers(baseLayers, null, { position: 'topright' }).addTo(map);
map.on('baselayerchange', (e) => LS.set('td:base', e.name));
const renderer = L.canvas({ padding: 0.4 });

const presetLayer = L.layerGroup().addTo(map);
const trailLayer = L.layerGroup().addTo(map);
const dotLayer = L.layerGroup().addTo(map);
const trackLine = L.polyline([], { color: '#3ddc84', weight: 4, opacity: .8, renderer }).addTo(map);
let riderMarker = null;
const mosqLayer = L.layerGroup().addTo(map);

// ─── Trail data (Overpass) ────────────────────────────────────────────────
const OVERPASS = [
  'https://overpass-api.de/api/interpreter',
  'https://overpass.kumi.systems/api/interpreter',
  'https://maps.mail.ru/osm/tools/overpass/api/interpreter',
  'https://overpass.private.coffee/api/interpreter',
];

function bboxAround(lat, lng, km) {
  const dLat = km / 111.32, dLng = km / (111.32 * Math.cos(lat * Math.PI / 180));
  return [lat - dLat, lng - dLng, lat + dLat, lng + dLng]; // s, w, n, e
}

function trailQuery(b) {
  const bb = b.map((v) => v.toFixed(5)).join(',');
  // Mountain-bike trails: explicit MTB tags, members of MTB route relations,
  // and unpaved paths that are signed for bikes.
  return `[out:json][timeout:60];
rel["route"="mtb"](${bb})->.r;
(
  way(r.r)["highway"](${bb});
  way["highway"]["mtb:scale"](${bb});
  way["highway"]["mtb:scale:imba"](${bb});
  way["highway"]["mtb"~"^(yes|designated)$"](${bb});
  way["highway"~"^(path|track|cycleway|bridleway)$"]["bicycle"~"^(yes|designated)$"]["surface"~"^(dirt|ground|earth|gravel|compacted|fine_gravel|unpaved|grass|rock|pebblestone|sand|wood|woodchips)$"](${bb});
);
out geom tags;`;
}

async function fetchOverpass(q) {
  let lastErr;
  for (const url of OVERPASS) {
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), 45000);
    try {
      const res = await fetch(url, {
        method: 'POST', signal: ctl.signal,
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: 'data=' + encodeURIComponent(q),
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const json = await res.json();
      if (!json || !Array.isArray(json.elements)) throw new Error('Bad response');
      return json;
    } catch (e) { lastErr = e; }
    finally { clearTimeout(timer); }
  }
  throw lastErr || new Error('No trail server reachable');
}

function parseWays(json, bbox) {
  const [s, w, n, e] = bbox;
  const padLat = (n - s) * 0.25, padLng = (e - w) * 0.25;
  const inBox = (p) => p[0] >= s - padLat && p[0] <= n + padLat && p[1] >= w - padLng && p[1] <= e + padLng;
  const seen = new Set(), ways = [];
  for (const el of json.elements) {
    if (el.type !== 'way' || !el.geometry || seen.has(el.id)) continue;
    const t = el.tags || {};
    if (/^(motorway|trunk|primary|secondary|motorway_link|trunk_link)$/.test(t.highway || '')) continue;
    if (t.access === 'private' || t.access === 'no' || t.bicycle === 'no') continue;
    const c = el.geometry.filter(Boolean).map((g) => [+g.lat.toFixed(6), +g.lon.toFixed(6)]);
    if (c.length < 2 || !c.some(inBox)) continue;
    seen.add(el.id);
    ways.push({ id: el.id, name: t.name || t['mtb:name'] || '', diff: t['mtb:scale:imba'] ?? t['mtb:scale'] ?? '', c });
  }
  return ways;
}

// ─── Trail-system state ───────────────────────────────────────────────────
let sys = null;          // { id, name, town, c:[lat,lng], r, bbox }
let ways = [];
let dots = [];           // { id, lat, lng, x, y, spray, seen, got, m }
let dotGrid = new Map();
let G = null;            // trail graph
let P = null;            // local projection

function makeProj(lat0, lng0) {
  const ky = 110574, kx = 111320 * Math.cos(lat0 * Math.PI / 180);
  return {
    xy: (lat, lng) => [(lng - lng0) * kx, (lat - lat0) * ky],
    ll: (x, y) => [lat0 + y / ky, lng0 + x / kx],
  };
}
const cellKey = (x, y, size) => `${Math.floor(x / size)},${Math.floor(y / size)}`;
const DOT_CELL = 40;

function coverageKey(id) { return 'td:cov:' + id + ':' + S.spacing; }

function buildDots() {
  dots = []; dotGrid = new Map();
  const sp = S.spacing;
  const covered = new Set(LS.get(coverageKey(sys.id), []));
  const tooClose = (x, y) => {
    const cx = Math.floor(x / DOT_CELL), cy = Math.floor(y / DOT_CELL);
    for (let i = -1; i <= 1; i++) for (let j = -1; j <= 1; j++) {
      const arr = dotGrid.get(`${cx + i},${cy + j}`); if (!arr) continue;
      for (const k of arr) { const d = dots[k]; if (Math.hypot(d.x - x, d.y - y) < sp * 0.6) return true; }
    }
    return false;
  };
  for (const w of ways) {
    let carry = sp / 2, k = 0;
    for (let i = 1; i < w.c.length; i++) {
      const [a0, a1] = w.c[i - 1], [b0, b1] = w.c[i];
      const L = haversine(a0, a1, b0, b1);
      while (carry <= L) {
        const f = L ? carry / L : 0;
        const lat = a0 + (b0 - a0) * f, lng = a1 + (b1 - a1) * f;
        const [x, y] = P.xy(lat, lng);
        if (!tooClose(x, y)) {
          const id = `${w.id}:${k}`;
          const idx = dots.push({ id, lat, lng, x, y, spray: false, seen: covered.has(id), got: false, m: null }) - 1;
          const key = cellKey(x, y, DOT_CELL);
          if (!dotGrid.has(key)) dotGrid.set(key, []);
          dotGrid.get(key).push(idx);
        }
        k++; carry += sp;
      }
      carry -= L;
    }
  }
  // Bug-spray dots: spread out with farthest-point sampling (deterministic).
  if (dots.length > 20) {
    const want = clamp(Math.round(dots.length / 140), 2, 8);
    const picks = [0];
    const minD = dots.map((d) => Math.hypot(d.x - dots[0].x, d.y - dots[0].y));
    while (picks.length < want + 1) {
      let best = 0; for (let i = 1; i < dots.length; i++) if (minD[i] > minD[best]) best = i;
      picks.push(best);
      for (let i = 0; i < dots.length; i++) minD[i] = Math.min(minD[i], Math.hypot(dots[i].x - dots[best].x, dots[i].y - dots[best].y));
    }
    picks.slice(1).forEach((i) => { dots[i].spray = true; });
  }
}

function buildGraph() {
  const index = new Map(), nodes = [];
  const nodeFor = (lat, lng) => {
    const k = lat + ',' + lng;
    let i = index.get(k);
    if (i === undefined) { const [x, y] = P.xy(lat, lng); i = nodes.push({ lat, lng, x, y, adj: [] }) - 1; index.set(k, i); }
    return i;
  };
  for (const w of ways) {
    let prev = nodeFor(w.c[0][0], w.c[0][1]);
    for (let i = 1; i < w.c.length; i++) {
      const cur = nodeFor(w.c[i][0], w.c[i][1]);
      if (cur === prev) continue;
      const len = Math.max(0.5, Math.hypot(nodes[cur].x - nodes[prev].x, nodes[cur].y - nodes[prev].y));
      nodes[prev].adj.push({ to: cur, len }); nodes[cur].adj.push({ to: prev, len });
      prev = cur;
    }
  }
  const grid = new Map();
  nodes.forEach((n, i) => { const k = cellKey(n.x, n.y, 100); if (!grid.has(k)) grid.set(k, []); grid.get(k).push(i); });
  G = { nodes, grid, field: null };
}

function nearestNode(x, y) {
  if (!G || !G.nodes.length) return -1;
  const cx = Math.floor(x / 100), cy = Math.floor(y / 100);
  let best = -1, bd = Infinity;
  for (let ring = 0; ring <= 6; ring++) {
    for (let i = -ring; i <= ring; i++) for (let j = -ring; j <= ring; j++) {
      if (Math.max(Math.abs(i), Math.abs(j)) !== ring) continue;
      const arr = G.grid.get(`${cx + i},${cy + j}`); if (!arr) continue;
      for (const k of arr) { const n = G.nodes[k], d = Math.hypot(n.x - x, n.y - y); if (d < bd) { bd = d; best = k; } }
    }
    if (best >= 0 && bd < ring * 100) break;
  }
  if (best < 0) G.nodes.forEach((n, k) => { const d = Math.hypot(n.x - x, n.y - y); if (d < bd) { bd = d; best = k; } });
  return best;
}

// Dijkstra distance field from one node to every node (binary heap).
function distanceField(src) {
  const n = G.nodes.length, dist = new Float64Array(n).fill(Infinity);
  const heap = [[0, src]]; dist[src] = 0;
  const push = (it) => { heap.push(it); let i = heap.length - 1; while (i) { const p = (i - 1) >> 1; if (heap[p][0] <= heap[i][0]) break; [heap[p], heap[i]] = [heap[i], heap[p]]; i = p; } };
  const pop = () => {
    const top = heap[0], last = heap.pop();
    if (heap.length) { heap[0] = last; let i = 0; for (;;) { const l = 2 * i + 1, r = l + 1; let m = i;
      if (l < heap.length && heap[l][0] < heap[m][0]) m = l; if (r < heap.length && heap[r][0] < heap[m][0]) m = r;
      if (m === i) break; [heap[m], heap[i]] = [heap[i], heap[m]]; i = m; } }
    return top;
  };
  while (heap.length) {
    const [d, u] = pop(); if (d > dist[u]) continue;
    for (const e of G.nodes[u].adj) { const nd = d + e.len; if (nd < dist[e.to]) { dist[e.to] = nd; push([nd, e.to]); } }
  }
  return dist;
}

// ─── Drawing ──────────────────────────────────────────────────────────────
function trailColor(diff) {
  const d = String(diff);
  if (/^(0|1|0\+|0-|1\+|1-|easy|green)/.test(d)) return '#3ddc84';
  if (/^(2|intermediate|blue)/.test(d)) return '#4aa3ff';
  if (/^([3-6]|difficult|black|expert|double)/.test(d)) return '#c9c9c9';
  return '#a58f66';
}
function diffLabel(diff) {
  const c = trailColor(diff);
  return c === '#3ddc84' ? 'Easy' : c === '#4aa3ff' ? 'Intermediate' : c === '#c9c9c9' ? 'Difficult' : 'Unrated';
}
function drawTrails() {
  trailLayer.clearLayers();
  for (const w of ways) {
    L.polyline(w.c, { color: trailColor(w.diff), weight: 4, opacity: .55, renderer })
      .bindPopup(`<b>${esc(w.name || 'Unnamed trail')}</b><br>${diffLabel(w.diff)}`)
      .addTo(trailLayer);
  }
}
const DOT_STYLE = {
  seen:  { radius: 3.5, color: '#ffd23f', weight: 1, fillColor: '#ffd23f', fillOpacity: .95 },
  fresh: { radius: 4.5, color: '#ff9f1c', weight: 1.5, fillColor: '#ff9f1c', fillOpacity: 1 },
  spray: { radius: 9, color: '#ffffff', weight: 2, fillColor: '#5ad1ff', fillOpacity: 1 },
};
function drawDots() {
  dotLayer.clearLayers();
  for (const d of dots) {
    if (d.got) { d.m = null; continue; }
    const st = d.spray ? DOT_STYLE.spray : d.seen ? DOT_STYLE.seen : DOT_STYLE.fresh;
    d.m = L.circleMarker([d.lat, d.lng], Object.assign({ renderer, interactive: false }, st)).addTo(dotLayer);
  }
}

function coveragePct() {
  if (!dots.length) return 0;
  return Math.round(100 * dots.filter((d) => d.seen).length / dots.length);
}
function updateSysPanel() {
  if (!sys) return;
  $('#sys-name').textContent = sys.name;
  const named = new Set(ways.map((w) => w.name).filter(Boolean)).size;
  const len = ways.reduce((s, w) => { let t = 0; for (let i = 1; i < w.c.length; i++) t += haversine(w.c[i - 1][0], w.c[i - 1][1], w.c[i][0], w.c[i][1]); return s + t; }, 0);
  $('#sys-meta').textContent = `${sys.town ? sys.town + ' · ' : ''}${fmtDist(len)} ${distU()} of trail · ${named || ways.length} trails · ${dots.length} dots`;
  const pct = coveragePct();
  $('#cov-fill').style.width = pct + '%';
  const best = LS.get('td:best:' + sys.id, 0);
  $('#sys-cov').textContent = `Season coverage ${pct}% · orange dots are trail you haven't ridden yet (2× points)` + (best ? ` · best score ${best}` : '');
}

// ─── Loading a system ─────────────────────────────────────────────────────
async function loadSystem(s, { refresh = false } = {}) {
  if (ride) return;
  const bbox = s.bbox || bboxAround(s.c[0], s.c[1], s.r);
  sys = Object.assign({}, s, { bbox });
  P = makeProj(sys.c[0], sys.c[1]);
  const cacheKey = 'td:trails:' + sys.id;
  const cached = !refresh && LS.get(cacheKey, null);
  if (cached && cached.ways && cached.r >= sys.r) {
    ways = cached.ways; sys.r = cached.r;
    if (!s.bbox) sys.bbox = bboxAround(sys.c[0], sys.c[1], sys.r);
  } else {
    loading(`Downloading ${sys.name} trails…`);
    try {
      const json = await fetchOverpass(trailQuery(bbox));
      ways = parseWays(json, bbox);
      if (ways.length) LS.set(cacheKey, { at: now(), r: sys.r, ways });
    } catch (e) {
      loading();
      if (cached && cached.ways) { ways = cached.ways; toast('Offline: using saved trail data'); }
      else { toast("Couldn't reach the trail map server. Check your signal and try again.", 4500); sys = null; return; }
    }
    loading();
  }
  LS.set('td:last', { id: sys.id, name: sys.name, town: sys.town, c: sys.c, r: sys.r, bbox: s.bbox || null });
  presetLayer.remove();
  if (!ways.length) {
    trailLayer.clearLayers(); dotLayer.clearLayers(); dots = [];
    showSystemPanel();
    $('#sys-meta').textContent = 'No mountain bike trails are mapped here in OpenStreetMap.';
    $('#sys-cov').textContent = 'Try “Search wider”, or pan the map to the trails and use “Load map view”.';
    $('#b-start').disabled = $('#b-practice').disabled = true;
    map.fitBounds([[bbox[0], bbox[1]], [bbox[2], bbox[3]]]);
    return;
  }
  buildDots(); buildGraph(); drawTrails(); drawDots();
  map.fitBounds(L.latLngBounds(ways.flatMap((w) => w.c)), { paddingTopLeft: [20, 20], paddingBottomRight: [20, sheetHeight()] });
  showSystemPanel();
}
function sheetHeight() { return Math.min(window.innerHeight * 0.45, $('#sheet').offsetHeight || 300); }
function showSystemPanel() {
  $('#picker').classList.add('hidden'); $('#sys-panel').classList.remove('hidden');
  $('#b-start').disabled = $('#b-practice').disabled = false;
  updateSysPanel();
}
function showPicker() {
  if (ride) return;
  sys = null; ways = []; dots = []; G = null;
  trailLayer.clearLayers(); dotLayer.clearLayers(); trackLine.setLatLngs([]);
  presetLayer.addTo(map);
  $('#sys-panel').classList.add('hidden'); $('#picker').classList.remove('hidden');
  renderList();
  map.setView([46.3, -94.2], 6);
}

// ─── Picker list ──────────────────────────────────────────────────────────
function renderList() {
  const q = $('#q').value.trim().toLowerCase();
  const items = MN_TRAILS.filter((t) => !q || (t.name + ' ' + t.town + ' ' + t.region).toLowerCase().includes(q));
  const out = []; let region = '';
  for (const t of items) {
    if (t.region !== region) { region = t.region; out.push(`<div class="region">${esc(region)}</div>`); }
    const cached = localStorage.getItem('td:trails:' + t.id) ? '<span class="tag">✓ saved</span>' : '';
    out.push(`<button class="item" data-id="${t.id}"><span class="ico">🚵</span><span><b>${esc(t.name)}</b><small>${esc(t.town)}</small></span>${cached}</button>`);
  }
  if (!items.length) out.push('<p class="muted">No match. Use “Load map view” to grab any trails on screen.</p>');
  $('#list').innerHTML = out.join('');
}
function drawPresets() {
  presetLayer.clearLayers();
  for (const t of MN_TRAILS) {
    L.marker(t.c, { icon: L.divIcon({ className: '', html: '<div class="preset-pin"></div>', iconSize: [16, 16] }) })
      .bindTooltip(t.name).on('click', () => loadSystem(t)).addTo(presetLayer);
  }
}

// ─── Ride ─────────────────────────────────────────────────────────────────
let ride = null;
let watchId = null, tickTimer = null, practiceTimer = null, wakeLock = null;
let follow = true;

function newRide(practice) {
  return {
    practice, start: now(), paused: false, score: 0, combo: 1, lastDotAt: 0,
    got: 0, fresh: 0, newIds: [], bites: 0, swats: 0,
    dist: 0, movingSec: 0, maxSpeed: 0, speed: 0, movingUntil: 0,
    pos: null, anchor: null, track: [], acc: 999,
    sprayUntil: 0, nextVoiceAt: S.units === 'mi' ? 1609.344 : 1000,
    lastField: 0, graceUntil: now() + 20000, lastBuzz: 0, lastFix: 0, lastCovSave: now(),
  };
}

async function startRide(practice) {
  if (!sys || !dots.length) return;
  dots.forEach((d) => { d.got = false; }); drawDots();
  trackLine.setLatLngs([]);
  ride = newRide(practice);
  audioInit();
  try { if ('wakeLock' in navigator) wakeLock = await navigator.wakeLock.request('screen'); } catch { /* not fatal */ }
  $('#sheet').classList.add('hidden'); $('#hud').classList.remove('hidden'); $('#ride-bar').classList.remove('hidden');
  $('#h-total').textContent = dots.length;
  $('#h-dist-u').textContent = distU(); $('#h-speed-u').textContent = speedU();
  $('#b-pause').textContent = 'Pause';
  $('#b-sound').textContent = S.sound ? '🔊' : '🔇';
  follow = true;
  spawnMosquitoes();
  if (practice) {
    toast('Practice: tap the map to ride there', 3500);
    const c = map.getCenter();
    const start = nearestNode(...P.xy(c.lat, c.lng));
    const n = G.nodes[start];
    ride.practiceTarget = null;
    ride.practicePos = [n.lat, n.lng];
    onFix(n.lat, n.lng, 5, null);
    practiceTimer = setInterval(practiceStep, 1000);
  } else {
    $('#gps-warn').classList.remove('hidden');
    if (!('geolocation' in navigator)) { toast('This browser has no GPS access.'); return; }
    watchId = navigator.geolocation.watchPosition(
      (p) => onFix(p.coords.latitude, p.coords.longitude, p.coords.accuracy, p.coords.speed, p.timestamp),
      (err) => { $('#gps-warn').textContent = err.code === 1 ? 'Location permission denied. Allow it in your browser settings.' : 'GPS signal lost…'; $('#gps-warn').classList.remove('hidden'); },
      { enableHighAccuracy: true, maximumAge: 0, timeout: 20000 },
    );
  }
  tickTimer = setInterval(tick, 250);
  speak(`Ride started at ${sys.name}. ${dots.length} dots to collect.`);
}

function practiceStep() {
  if (!ride || ride.paused || !ride.practiceTarget) return;
  const [lat, lng] = ride.practicePos, [tl, tg] = ride.practiceTarget;
  const d = haversine(lat, lng, tl, tg), step = 4.5; // ~10 mph
  if (d < 1) return;
  const f = Math.min(1, step / d);
  ride.practicePos = [lat + (tl - lat) * f, lng + (tg - lng) * f];
  onFix(ride.practicePos[0], ride.practicePos[1], 5, Math.min(step, d));
}

function onFix(lat, lng, acc, gpsSpeed, ts = now()) {
  if (!ride) return;
  ride.lastFix = now();
  ride.acc = acc;
  $('#gps-warn').classList.toggle('hidden', acc <= 40);
  if (acc > 40) $('#gps-warn').textContent = `Weak GPS (±${Math.round(acc)} m)…`;
  const prev = ride.pos;
  ride.pos = { lat, lng, t: ts };
  // rider marker
  if (!riderMarker) riderMarker = L.marker([lat, lng], { icon: L.divIcon({ className: '', html: '<div class="rider">🚲</div>', iconSize: [26, 26] }), zIndexOffset: 1000 }).addTo(map);
  else riderMarker.setLatLng([lat, lng]);
  if (follow) map.setView([lat, lng], Math.max(map.getZoom(), 17), { animate: true });
  if (ride.paused || acc > 50) return;

  // Distance & speed, with a small anchor filter against GPS jitter.
  if (!ride.anchor) ride.anchor = { lat, lng, t: ts };
  const a = ride.anchor, d = haversine(a.lat, a.lng, lat, lng), dt = (ts - a.t) / 1000;
  let v = gpsSpeed != null && gpsSpeed >= 0 ? gpsSpeed : (dt > 0 ? d / dt : 0);
  if (dt > 0 && d / dt > 25) { ride.anchor = { lat, lng, t: ts }; return; } // teleport: ignore
  if (d >= Math.max(4, acc * 0.3)) {
    ride.dist += d;
    if (dt > 0 && d / dt > 0.8) ride.movingSec += Math.min(dt, 15);
    ride.anchor = { lat, lng, t: ts };
    ride.track.push([+lat.toFixed(6), +lng.toFixed(6), ts]);
    trackLine.addLatLng([lat, lng]);
  }
  ride.speed = v;
  if (v > 1.2) ride.movingUntil = now() + 4000;
  if (v < 25) ride.maxSpeed = Math.max(ride.maxSpeed, v);

  // Collect along the path since the last fix so fast riding never skips dots.
  const r = clamp(acc * 0.8, 10, 22);
  if (prev) {
    const seg = haversine(prev.lat, prev.lng, lat, lng), steps = Math.min(20, Math.ceil(seg / 5));
    for (let i = 1; i <= steps; i++) collectAt(prev.lat + (lat - prev.lat) * i / steps, prev.lng + (lng - prev.lng) * i / steps, r);
  } else collectAt(lat, lng, r);

  if (ride.dist >= ride.nextVoiceAt) {
    const u = S.units === 'mi' ? 'mile' : 'kilometer', n = Math.round(ride.dist / (S.units === 'mi' ? 1609.344 : 1000));
    speak(`${n} ${u}${n > 1 ? 's' : ''}. ${ride.got} dots. Score ${ride.score}.`);
    ride.nextVoiceAt += S.units === 'mi' ? 1609.344 : 1000;
  }
  hud();
}

function collectAt(lat, lng, r) {
  const [x, y] = P.xy(lat, lng);
  const cx = Math.floor(x / DOT_CELL), cy = Math.floor(y / DOT_CELL);
  for (let i = -1; i <= 1; i++) for (let j = -1; j <= 1; j++) {
    const arr = dotGrid.get(`${cx + i},${cy + j}`); if (!arr) continue;
    for (const k of arr) {
      const d = dots[k];
      if (d.got || Math.hypot(d.x - x, d.y - y) > r) continue;
      d.got = true; if (d.m) { dotLayer.removeLayer(d.m); d.m = null; }
      const t = now();
      ride.combo = t - ride.lastDotAt < 20000 ? Math.min(5, ride.combo + 0.25) : 1;
      ride.lastDotAt = t;
      let pts = 10 * Math.floor(ride.combo);
      if (!d.seen) { pts *= 2; d.seen = true; ride.fresh++; ride.newIds.push(d.id); }
      ride.score += pts; ride.got++;
      if (d.spray) startSpray();
      else beep(560 + 60 * Math.floor(ride.combo) + (ride.newIds.length && ride.newIds[ride.newIds.length - 1] === d.id ? 220 : 0), 0.06, 'square', 0.12);
      if (ride.got === dots.length) { ride.score += 1000; speak('You cleared every dot! One thousand point bonus.'); toast('🏆 Every dot collected! +1000'); }
    }
  }
}

// ─── Mosquitoes ───────────────────────────────────────────────────────────
const MOSQ_NAMES = [{ name: 'Buzz', chase: 1.0 }, { name: 'Skeeter', chase: 0.75 }, { name: 'Nipper', chase: 0.5 }];
let mosq = [];

function spawnMosquitoes() {
  mosqLayer.clearLayers(); mosq = [];
  if (!MOSQ_LEVEL[S.mosq] || !G || G.nodes.length < 10) return;
  for (const p of MOSQ_NAMES) {
    const m = Object.assign({ state: 'hunt', a: 0, b: 0, along: 0, len: 1, prev: -1, respawnAt: 0, marker: null }, p);
    placeMosquito(m);
    m.marker = L.marker([0, 0], { icon: L.divIcon({ className: '', html: '<div class="mosq">🦟</div>', iconSize: [28, 28] }), interactive: false }).addTo(mosqLayer);
    mosq.push(m);
  }
  renderMosq();
}
function placeMosquito(m) {
  const f = G.field;
  let cands = [];
  if (f) {
    for (let i = 0; i < G.nodes.length; i++) if (f[i] >= 350 && f[i] <= 900) cands.push(i);
    if (!cands.length) for (let i = 0; i < G.nodes.length; i++) if (f[i] > 200 && f[i] < Infinity) cands.push(i);
  }
  if (!cands.length) cands = G.nodes.map((_, i) => i).filter((i) => G.nodes[i].adj.length);
  m.a = cands[Math.floor(Math.random() * cands.length)];
  m.prev = -1; pickNext(m);
}
function pickNext(m) {
  const adj = G.nodes[m.a].adj;
  if (!adj.length) { m.b = m.a; m.len = 1; m.along = 0; return; }
  let opts = adj.filter((e) => e.to !== m.prev); if (!opts.length) opts = adj;
  const f = G.field;
  let e;
  if (f && f[m.a] < Infinity && (m.state === 'flee' || Math.random() < m.chase)) {
    const score = (o) => f[o.to] + (m.state === 'flee' ? -o.len : o.len);
    e = (m.state === 'flee' ? adj : opts).reduce((best, o) => (m.state === 'flee' ? score(o) > score(best) : score(o) < score(best)) ? o : best);
  } else e = opts[Math.floor(Math.random() * opts.length)];
  m.prev = m.a; m.b = e.to; m.len = e.len; m.along = 0;
}
function mosqPos(m) {
  const A = G.nodes[m.a], B = G.nodes[m.b], f = m.len ? m.along / m.len : 0;
  return { x: A.x + (B.x - A.x) * f, y: A.y + (B.y - A.y) * f, lat: A.lat + (B.lat - A.lat) * f, lng: A.lng + (B.lng - A.lng) * f };
}
function renderMosq() {
  for (const m of mosq) {
    if (m.state === 'gone') { m.marker.setOpacity(0); continue; }
    const p = mosqPos(m); m.marker.setLatLng([p.lat, p.lng]); m.marker.setOpacity(1);
    const el = m.marker.getElement(); if (el) el.firstChild.classList.toggle('flee', m.state === 'flee');
  }
}
function stepMosquitoes(dt) {
  const t = now(), spray = t < ride.sprayUntil;
  const avg = ride.movingSec > 20 ? ride.dist / ride.movingSec : 3;
  const base = clamp(avg * MOSQ_LEVEL[S.mosq], 1.2, 7);
  for (const m of mosq) {
    if (m.state === 'gone') { if (t >= m.respawnAt) { m.state = spray ? 'flee' : 'hunt'; placeMosquito(m); } continue; }
    m.state = spray ? 'flee' : 'hunt';
    let rem = base * (spray ? 0.7 : 1) * dt, guard = 0;
    while (rem > 0 && guard++ < 50) {
      const left = m.len - m.along;
      if (rem < left) { m.along += rem; break; }
      rem -= left; m.a = m.b; pickNext(m);
      if (m.b === m.a) break;
    }
  }
}
function checkMosquitoContact() {
  if (!ride.pos) return;
  const [px, py] = P.xy(ride.pos.lat, ride.pos.lng), t = now();
  let nearest = Infinity;
  for (const m of mosq) {
    if (m.state === 'gone') continue;
    const p = mosqPos(m), d = Math.hypot(p.x - px, p.y - py);
    if (m.state === 'hunt') nearest = Math.min(nearest, d);
    if (d > 15) continue;
    if (m.state === 'flee') {
      m.state = 'gone'; m.respawnAt = t + 20000; ride.swats++; ride.score += 200;
      beep(220, 0.08, 'triangle', 0.2); setTimeout(() => beep(880, 0.12, 'triangle', 0.2), 90);
      toast(`Swatted ${m.name}! +200`); vibrate([60, 40, 60]);
    } else if (t > ride.graceUntil) {
      ride.bites++; ride.score = Math.max(0, ride.score - 100); ride.combo = 1;
      ride.graceUntil = t + 15000;
      buzz(0.5); vibrate([300, 100, 300]); toast(`🦟 ${m.name} bit you! −100`);
      speak(`Bitten by ${m.name}.`);
      mosq.forEach((o) => { if (o.state !== 'gone') placeMosquito(o); });
    }
  }
  // Proximity warning: faster buzzing as a hunting mosquito closes in.
  if (nearest < 120 && t > ride.graceUntil) {
    const gap = 600 + (nearest / 120) * 2400;
    if (t - ride.lastBuzz > gap) { ride.lastBuzz = t; buzz(0.12); if (nearest < 50) vibrate(80); }
  }
}
function startSpray() {
  ride.sprayUntil = now() + 45000;
  beep(660, 0.1, 'sine', 0.2); setTimeout(() => beep(990, 0.18, 'sine', 0.2), 110);
  toast('💨 Bug spray! Mosquitoes flee. Catch them for +200', 3500); vibrate([100, 50, 100]);
  speak('Bug spray! Go catch the mosquitoes.');
}

// ─── Main loop ────────────────────────────────────────────────────────────
let lastTick = now();
function tick() {
  const t = now(), dt = Math.min(1, (t - lastTick) / 1000); lastTick = t;
  if (!ride) return;
  if (!ride.practice && t - ride.lastFix > 15000) { $('#gps-warn').textContent = 'Waiting for GPS…'; $('#gps-warn').classList.remove('hidden'); }
  const moving = !ride.paused && t < ride.movingUntil;
  if (mosq.length && G && ride.pos) {
    if (t - ride.lastField > 3000) {
      const [x, y] = P.xy(ride.pos.lat, ride.pos.lng);
      const n = nearestNode(x, y); if (n >= 0) G.field = distanceField(n);
      ride.lastField = t;
      if (!ride.placed && G.field) { ride.placed = true; mosq.forEach(placeMosquito); }
    }
    if (moving) stepMosquitoes(dt);
    renderMosq();
    if (!ride.paused) checkMosquitoContact();
  }
  const sprayLeft = ride.sprayUntil - t;
  $('#spray-bar').classList.toggle('hidden', sprayLeft <= 0);
  if (sprayLeft > 0) $('#spray-fill').style.width = (100 * sprayLeft / 45000) + '%';
  if (sprayLeft > 0 && sprayLeft < 260) toast('Bug spray wore off');
  if (t - ride.lastCovSave > 30000) { saveCoverage(); ride.lastCovSave = t; }
  hud();
}
function hud() {
  if (!ride) return;
  $('#h-score').textContent = ride.score;
  $('#h-combo').textContent = ride.combo >= 2 ? `×${Math.floor(ride.combo)}` : '';
  $('#h-dots').textContent = ride.got;
  $('#h-dist').textContent = fmtDist(ride.dist);
  $('#h-time').textContent = fmtTime(ride.movingSec);
  $('#h-speed').textContent = fmtSpeed(now() < ride.movingUntil ? ride.speed : 0);
  $('#h-bites').textContent = ride.bites;
}

function saveCoverage() {
  if (!sys || !ride || ride.practice || !ride.newIds.length) return;
  const key = coverageKey(sys.id), set = new Set(LS.get(key, []));
  ride.newIds.forEach((id) => set.add(id));
  LS.set(key, [...set]);
}

function togglePause() {
  if (!ride) return;
  ride.paused = !ride.paused;
  ride.anchor = null;
  $('#b-pause').textContent = ride.paused ? 'Resume' : 'Pause';
  toast(ride.paused ? 'Paused' : 'Resumed');
}

function endRide() {
  if (!ride) return;
  clearInterval(tickTimer); clearInterval(practiceTimer);
  if (watchId != null) navigator.geolocation.clearWatch(watchId);
  watchId = null;
  try { wakeLock && wakeLock.release(); } catch { /* ignore */ }
  wakeLock = null;
  saveCoverage();
  const r = ride; ride = null;
  const hours = r.movingSec / 3600;
  const kcal = Math.round(8.5 * (S.weightLb * 0.4536) * hours); // MTB ≈ 8.5 MET
  const rec = {
    at: r.start, sys: sys.name, sysId: sys.id, practice: r.practice, score: r.score, dots: r.got, total: dots.length,
    fresh: r.fresh, dist: r.dist, sec: r.movingSec, max: r.maxSpeed, bites: r.bites, swats: r.swats, kcal,
  };
  if (!r.practice) {
    const hist = LS.get('td:history', []); hist.unshift(rec); LS.set('td:history', hist.slice(0, 200));
    const bestKey = 'td:best:' + sys.id;
    if (r.score > LS.get(bestKey, 0)) { LS.set(bestKey, r.score); rec.best = true; }
  }
  lastTrack = r.track;
  clearTimeout(toastTimer); $('#toast').classList.add('hidden');
  $('#hud').classList.add('hidden'); $('#ride-bar').classList.add('hidden'); $('#sheet').classList.remove('hidden');
  mosqLayer.clearLayers(); mosq = [];
  if (riderMarker) { riderMarker.remove(); riderMarker = null; }
  if (r.practice) buildDots(); // practice never counts toward season coverage
  drawDots(); updateSysPanel();
  showSummary(rec);
}
let lastTrack = [];

// ─── Modals ───────────────────────────────────────────────────────────────
function openModal(html) { $('#modal-card').innerHTML = html; $('#modal').classList.remove('hidden'); }
function closeModal() { $('#modal').classList.add('hidden'); }
$('#modal').addEventListener('click', (e) => { if (e.target.id === 'modal' || e.target.dataset.close != null) closeModal(); });

function showSummary(r) {
  const avg = r.sec > 0 ? r.dist / r.sec : 0;
  openModal(`
    <h2>${r.practice ? 'Practice finished' : 'Ride complete'} ${r.best ? '🏆' : ''}</h2>
    <p class="muted">${esc(r.sys)}${r.best ? ' · new best score!' : ''}</p>
    <div class="stats">
      <div><b>${r.score}</b><small>score</small></div>
      <div><b>${r.dots}/${r.total}</b><small>dots</small></div>
      <div><b>${fmtDist(r.dist)} ${distU()}</b><small>distance</small></div>
      <div><b>${fmtTime(r.sec)}</b><small>moving time</small></div>
      <div><b>${fmtSpeed(avg)} ${speedU()}</b><small>avg speed</small></div>
      <div><b>${fmtSpeed(r.max)} ${speedU()}</b><small>max speed</small></div>
      <div><b>${r.fresh}</b><small>new-trail dots</small></div>
      <div><b>${r.kcal}</b><small>est. calories</small></div>
      <div><b>${r.bites}</b><small>mosquito bites</small></div>
      <div><b>${r.swats}</b><small>mosquitoes swatted</small></div>
    </div>
    <div class="row">
      <button class="big ghost" id="b-gpx" ${lastTrack.length < 2 ? 'disabled' : ''}>Save GPX</button>
      <button class="big go" data-close>Done</button>
    </div>
    <p class="fine">Calories are a rough estimate from moving time and your weight in Settings.</p>`);
  $('#b-gpx').onclick = exportGpx;
}

function exportGpx() {
  if (lastTrack.length < 2) return;
  const pts = lastTrack.map(([la, ln, t]) => `<trkpt lat="${la}" lon="${ln}"><time>${new Date(t).toISOString()}</time></trkpt>`).join('\n');
  const gpx = `<?xml version="1.0" encoding="UTF-8"?>
<gpx version="1.1" creator="Trail Dots MN" xmlns="http://www.topografix.com/GPX/1/1">
<trk><name>${esc(sys ? sys.name : 'Ride')}</name><type>mountain_biking</type><trkseg>
${pts}
</trkseg></trk></gpx>`;
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([gpx], { type: 'application/gpx+xml' }));
  a.download = `trail-dots-${new Date(lastTrack[0][2]).toISOString().slice(0, 10)}.gpx`;
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 5000);
}

function showMenu() {
  openModal(`
    <h2>Menu</h2>
    <button class="menu-item" id="m-history">📈 Ride history</button>
    <button class="menu-item" id="m-settings">⚙️ Settings</button>
    <button class="menu-item" id="m-help">❓ How to play</button>
    <button class="menu-item" data-close>Close</button>`);
  $('#m-history').onclick = showHistory; $('#m-settings').onclick = showSettings; $('#m-help').onclick = showHelp;
}

function showHistory() {
  const hist = LS.get('td:history', []);
  const tot = hist.reduce((a, r) => ({ d: a.d + r.dist, s: a.s + r.sec, n: a.n + r.dots }), { d: 0, s: 0, n: 0 });
  openModal(`
    <h2>Ride history</h2>
    <div class="stats">
      <div><b>${hist.length}</b><small>rides</small></div>
      <div><b>${fmtDist(tot.d)} ${distU()}</b><small>total distance</small></div>
      <div><b>${fmtTime(tot.s)}</b><small>total moving time</small></div>
      <div><b>${tot.n}</b><small>dots collected</small></div>
    </div>
    ${hist.length ? hist.map((r) => `<div class="hist"><b>${esc(r.sys)}</b> · ${new Date(r.at).toLocaleDateString()}<br>
      <span class="muted">${r.score} pts · ${r.dots} dots · ${fmtDist(r.dist)} ${distU()} · ${fmtTime(r.sec)}</span></div>`).join('') : '<p class="muted">No rides yet. Go ride!</p>'}
    <div class="row"><button class="big go" data-close>Close</button></div>`);
}

function showSettings() {
  const opt = (v, cur, label) => `<option value="${v}" ${String(v) === String(cur) ? 'selected' : ''}>${label}</option>`;
  openModal(`
    <h2>Settings</h2>
    <label class="field">Units <select id="s-units">${opt('mi', S.units, 'Miles')}${opt('km', S.units, 'Kilometers')}</select></label>
    <label class="field">Mosquitoes <select id="s-mosq">${opt('off', S.mosq, 'Off (just dots)')}${opt('easy', S.mosq, 'Easy')}${opt('normal', S.mosq, 'Normal')}${opt('hard', S.mosq, 'Hard')}</select></label>
    <label class="field">Dot spacing <select id="s-spacing">${opt(15, S.spacing, 'Dense (15 m)')}${opt(25, S.spacing, 'Normal (25 m)')}${opt(40, S.spacing, 'Sparse (40 m)')}</select></label>
    <label class="field">Sound effects <input type="checkbox" id="s-sound" ${S.sound ? 'checked' : ''}></label>
    <label class="field">Voice updates <input type="checkbox" id="s-voice" ${S.voice ? 'checked' : ''}></label>
    <label class="field">Vibration <input type="checkbox" id="s-vib" ${S.vibrate ? 'checked' : ''}></label>
    <label class="field">Your weight (lb, for calories) <input type="number" id="s-weight" min="60" max="400" value="${S.weightLb}"></label>
    <div class="row"><button class="big go" id="s-save">Save</button></div>
    <button class="link" id="s-reset">Reset season coverage for all trails</button>`);
  $('#s-save').onclick = () => {
    const oldSpacing = S.spacing;
    S.units = $('#s-units').value; S.mosq = $('#s-mosq').value; S.spacing = +$('#s-spacing').value;
    S.sound = $('#s-sound').checked; S.voice = $('#s-voice').checked; S.vibrate = $('#s-vib').checked;
    S.weightLb = clamp(+$('#s-weight').value || 180, 60, 400);
    saveSettings(); closeModal();
    if (sys && ways.length && oldSpacing !== S.spacing && !ride) { buildDots(); drawDots(); }
    updateSysPanel(); toast('Settings saved');
  };
  $('#s-reset').onclick = () => {
    if (!confirm('Clear which trail you have ridden on every trail system? Ride history stays.')) return;
    Object.keys(localStorage).filter((k) => k.startsWith('td:cov:')).forEach((k) => localStorage.removeItem(k));
    if (sys && ways.length && !ride) { buildDots(); drawDots(); updateSysPanel(); }
    closeModal(); toast('Coverage reset');
  };
}

function showHelp() {
  openModal(`
    <h2>How to play</h2>
    <p><b>Pick a trail system</b>, or tap <i>Trails near me</i> at the trailhead. Trails download once and are saved for riding without signal.</p>
    <p><b>Ride over the dots</b> to collect them. <span style="color:#ff9f1c">Orange dots</span> are trail you have never ridden: they're worth 2× and turn yellow once collected, so your season coverage grows ride by ride.</p>
    <p><b>Keep the streak going.</b> Collect dots within 20 seconds of each other to build a combo up to ×5.</p>
    <p><b>🦟 Mosquitoes</b> hunt you along the trails. A bite costs 100 points. They <b>only move while you're moving</b>, so stopping is always safe. Listen for the buzzing as they close in.</p>
    <p><b>💨 Blue bug-spray dots</b> make the mosquitoes flee for 45 seconds. Catch them for +200.</p>
    <p><b>Keep your eyes on the trail.</b> Sounds, voice and vibration tell you what's happening. Mount your phone or keep it in a pocket with the screen on. The screen has to stay on for GPS to keep tracking.</p>
    <p class="fine">Use <i>Practice</i> at home: tap the map and the rider moves there so you can try the game without riding.</p>
    <div class="row"><button class="big go" data-close>Got it</button></div>`);
}

// ─── Sound, voice, vibration ──────────────────────────────────────────────
let actx = null;
function audioInit() {
  try { actx = actx || new (window.AudioContext || window.webkitAudioContext)(); if (actx.state === 'suspended') actx.resume(); } catch { actx = null; }
}
function beep(freq, dur, type = 'square', vol = 0.15) {
  if (!S.sound || !actx) return;
  const o = actx.createOscillator(), g = actx.createGain(), t = actx.currentTime;
  o.type = type; o.frequency.value = freq;
  g.gain.setValueAtTime(vol, t); g.gain.exponentialRampToValueAtTime(0.001, t + dur);
  o.connect(g).connect(actx.destination); o.start(t); o.stop(t + dur + 0.02);
}
function buzz(dur) {
  if (!S.sound || !actx) return;
  const o = actx.createOscillator(), lfo = actx.createOscillator(), lg = actx.createGain(), g = actx.createGain(), t = actx.currentTime;
  o.type = 'sawtooth'; o.frequency.value = 520; lfo.frequency.value = 38; lg.gain.value = 60;
  lfo.connect(lg).connect(o.frequency);
  g.gain.setValueAtTime(0.0001, t); g.gain.exponentialRampToValueAtTime(0.12, t + 0.03); g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
  o.connect(g).connect(actx.destination); o.start(t); lfo.start(t); o.stop(t + dur + 0.05); lfo.stop(t + dur + 0.05);
}
function speak(text) {
  if (!S.voice || !('speechSynthesis' in window)) return;
  try { const u = new SpeechSynthesisUtterance(text); u.rate = 1.05; speechSynthesis.speak(u); } catch { /* ignore */ }
}
function vibrate(p) { if (S.vibrate && navigator.vibrate) try { navigator.vibrate(p); } catch { /* ignore */ } }

// ─── Wiring ───────────────────────────────────────────────────────────────
$('#q').addEventListener('input', renderList);
$('#list').addEventListener('click', (e) => {
  const b = e.target.closest('.item'); if (!b) return;
  const t = MN_TRAILS.find((x) => x.id === b.dataset.id); if (t) loadSystem(t);
});
$('#b-change').onclick = showPicker;
$('#b-start').onclick = () => startRide(false);
$('#b-practice').onclick = () => startRide(true);
$('#b-pause').onclick = togglePause;
$('#b-end').onclick = () => { if (confirm('End this ride?')) endRide(); };
$('#b-center').onclick = () => { follow = true; if (ride && ride.pos) map.setView([ride.pos.lat, ride.pos.lng], Math.max(map.getZoom(), 17)); };
$('#b-sound').onclick = () => { S.sound = !S.sound; saveSettings(); $('#b-sound').textContent = S.sound ? '🔊' : '🔇'; };
$('#b-menu').onclick = showMenu;
$('#b-wider').onclick = () => { if (sys && !ride) loadSystem(Object.assign({}, sys, { r: +(sys.r * 1.6).toFixed(1), bbox: null }), { refresh: true }); };
$('#b-refresh').onclick = () => { if (sys && !ride) loadSystem(Object.assign({}, sys, { bbox: sys.custom ? sys.bbox : null }), { refresh: true }); };

$('#b-near').onclick = () => {
  if (!('geolocation' in navigator)) return toast('This browser has no GPS access.');
  loading('Finding you…');
  navigator.geolocation.getCurrentPosition((p) => {
    loading();
    const { latitude: lat, longitude: lng } = p.coords;
    loadSystem({ id: `near-${lat.toFixed(2)}_${lng.toFixed(2)}`, name: 'Trails near you', town: '', c: [lat, lng], r: 4 });
  }, (err) => { loading(); toast(err.code === 1 ? 'Location permission denied.' : "Couldn't get your location."); },
  { enableHighAccuracy: true, timeout: 20000, maximumAge: 60000 });
};
$('#b-view').onclick = () => {
  if (map.getZoom() < 12) return toast('Zoom in closer to the trails first (the map view is too big).');
  const b = map.getBounds(), c = b.getCenter();
  const bbox = [b.getSouth(), b.getWest(), b.getNorth(), b.getEast()];
  const r = haversine(bbox[0], bbox[1], bbox[2], bbox[3]) / 2000;
  loadSystem({ id: `view-${c.lat.toFixed(3)}_${c.lng.toFixed(3)}`, name: 'Trails in map view', town: '', c: [c.lat, c.lng], r: +r.toFixed(2), bbox, custom: true });
};

map.on('dragstart', () => { if (ride) follow = false; });
map.on('click', (e) => {
  if (ride && ride.practice) { ride.practiceTarget = [e.latlng.lat, e.latlng.lng]; ride.movingUntil = now() + 4000; }
});
document.addEventListener('visibilitychange', async () => {
  if (document.visibilityState === 'visible' && ride && 'wakeLock' in navigator) {
    try { wakeLock = await navigator.wakeLock.request('screen'); } catch { /* ignore */ }
  }
});
window.addEventListener('beforeunload', (e) => { if (ride && !ride.practice) { saveCoverage(); e.preventDefault(); e.returnValue = ''; } });

// ─── Boot ─────────────────────────────────────────────────────────────────
drawPresets(); renderList();
const last = LS.get('td:last', null);
if (last && localStorage.getItem('td:trails:' + last.id)) {
  const preset = MN_TRAILS.find((t) => t.id === last.id);
  loadSystem(preset || Object.assign({}, last, { custom: !!last.bbox }));
}
if (!LS.get('td:seenHelp', false)) { LS.set('td:seenHelp', true); showHelp(); }
if ('serviceWorker' in navigator && location.protocol !== 'file:') navigator.serviceWorker.register('sw.js').catch(() => {});

// Exposed for automated tests only.
window.__td = { get ride() { return ride; }, get dots() { return dots; }, get mosq() { return mosq; }, onFix, pickNext, get G() { return G; } };
})();
