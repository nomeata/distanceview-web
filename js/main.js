import { Warp } from './warp.js';
import { walkScene } from './walk.js';
import { railScene } from './rail.js';
import { initTiles, isSnapshot, project, unproject } from './basemap.js';

const $ = id => document.getElementById(id), stage = $('stage'), over = $('over'), g = over.getContext('2d');
const HOME = [48.5985, 8.8835]; // Ehbühl, Herrenberg: the map of the 2008 version
const MODE = {
  walk: { ring: 2, reach: 9, ref: 1000 * 5 / 60, far: 60, unit: 'min' },          // ref: metres per minute that
  rail: { ring: 60, reach: 330, ref: 1000 * 110 / 60, far: 1500, unit: 'h' },     // geography is drawn at
};
let warp, scene, sol, mode = 'walk', ox = 0, oy = 0, zoom = 1, pan = [0, 0], hover = null, origin = -1;
const scenes = {};
const fmt = t => mode === 'walk' ? `${t.toFixed(1)} min` : `${Math.floor(Math.round(t) / 60)} h ${String(Math.round(t) % 60).padStart(2, '0')}`;
const clock = t => `${String(Math.floor(t / 60) % 24).padStart(2, '0')}:${String(t % 60).padStart(2, '0')}`;
const nextFrame = () => new Promise(r => setTimeout(r, 30));
const field = () => $('soft').checked ? sol.soft : sol.exact;

function view() {
  const w = stage.clientWidth, h = stage.clientHeight, M = MODE[mode], time = Math.min(w, h) / 2 / M.reach * zoom;
  return { cx: w / 2 + pan[0], cy: h / 2 + pan[1], time, geo: time / M.ref };
}
function timeAt(x, y) { // bilinear in the grid
  const T = field(), W = scene.W, u = Math.min(Math.max(x / scene.cell - .5, 0), W - 1.001), v = Math.min(Math.max(y / scene.cell - .5, 0), scene.H - 1.001);
  const i = (v | 0) * W + (u | 0), a = u % 1, b = v % 1;
  return (T[i] * (1 - a) + T[i + 1] * a) * (1 - b) + (T[i + W] * (1 - a) + T[i + W + 1] * a) * b;
}
function place(x, y, t, v) { // metres and minutes -> CSS pixels, as in the shader
  const m = +$('morph').value, dx = x - ox, dy = y - oy, d = Math.hypot(dx, dy) || 1;
  return [v.cx + dx * v.geo * (1 - m) + dx / d * t * v.time * m, v.cy + dy * v.geo * (1 - m) + dy / d * t * v.time * m];
}
function pick(px, py) { // CSS pixels -> grid cell; the quickest of the nearby candidates, as drawn
  const v = view(), T = field(), W = scene.W; let best = -1, bs = Infinity;
  for (let i = 0; i < W * scene.H; i++) {
    if (sol.cover && !sol.cover[i]) continue;
    const [x, y] = place((i % W + .5) * scene.cell, (((i / W) | 0) + .5) * scene.cell, T[i], v);
    const s = Math.hypot(x - px, y - py) + T[i] * v.time * .02; if (s < bs) { bs = s; best = i; }
  }
  return best;
}

let queued = false;
function draw() { if (!queued) { queued = true; requestAnimationFrame(() => { queued = false; if (sol) render(); }); } }
function render() {
  const w = stage.clientWidth, h = stage.clientHeight, r = Math.min(devicePixelRatio || 1, 2), v = view(), M = MODE[mode], m = +$('morph').value;
  for (const c of [$('gl'), over]) if (c.width !== Math.round(w * r) || c.height !== Math.round(h * r)) { c.width = Math.round(w * r); c.height = Math.round(h * r); }
  const tear = +$('tear').value;
  warp.draw(v, { ox, oy, cell: scene.cell, morph: m, ring: M.ring, far: M.far, tear: tear >= 30 ? 1e6 : tear });
  g.setTransform(r, 0, 0, r, 0, 0); g.clearRect(0, 0, w, h); g.lineJoin = 'round';
  const taken = [];
  const text = (s, x, y, size, col = '#1d1a20', weight = 600) => {
    g.font = `${weight} ${size}px Overpass, Arial, sans-serif`; const tw = g.measureText(s).width / 2 + 3, th = size * .7;
    if (x - tw < 0 || x + tw > w || y - th < 0 || y + th > h || taken.some(b => x - tw < b[2] && x + tw > b[0] && y - th < b[3] && y + th > b[1])) return false;
    taken.push([x - tw, y - th, x + tw, y + th]); g.textAlign = 'center'; g.textBaseline = 'middle';
    g.lineWidth = 3.5; g.strokeStyle = '#fffd'; g.strokeText(s, x, y); g.fillStyle = col; g.fillText(s, x, y); return true;
  };
  if (m > .98) for (let t = M.ring; t * v.time < Math.hypot(w, h); t += M.ring) {
    g.beginPath(); g.arc(v.cx, v.cy, t * v.time, 0, 7); g.strokeStyle = '#c8182455'; g.lineWidth = 1; g.stroke();
    text(t / (mode === 'rail' ? 60 : 1) + ' ' + M.unit, v.cx, v.cy - t * v.time, 14, '#a8101c', 800);
  }
  if (mode === 'rail') railOverlay(v, text, w, h);
  if (hover) {
    g.beginPath(); hover.line.forEach(([x, y], i) => g[i ? 'lineTo' : 'moveTo'](...place(x, y, hover.times[i], v)));
    for (const [lw, c] of [[7, '#fff'], [4, '#c81824']]) { g.lineWidth = lw; g.strokeStyle = c; g.stroke(); }
    if (hover.label) { const p = place(...hover.at, hover.t, v); taken.length = 0; dot(p, 6, '#c81824'); text(hover.label, p[0], p[1] - 18, 15, '#a8101c', 800); }
  }
  if (mode === 'walk') for (const [s, x, y] of scene.labels.slice(0, 160)) { const p = place(x, y, timeAt(x, y), v); text(s, p[0], p[1], 13); }
  dot([v.cx, v.cy], 8, '#c81824');
}
function dot([x, y], r, c) { g.beginPath(); g.arc(x, y, r, 0, 7); g.fillStyle = c; g.fill(); g.lineWidth = 2; g.strokeStyle = '#fff'; g.stroke(); }
function railOverlay(v, text, w, h) {
  const { sx, sy, rank, names, short } = scene, P = names.map((_, i) => sol.minutes[i] < 1e6 ? place(sx[i], sy[i], sol.minutes[i], v) : null);
  g.strokeStyle = '#4a3b5a'; g.lineWidth = .7; g.globalAlpha = .55; g.beginPath();
  sol.via.forEach((p, i) => { if (p >= 0 && P[i] && P[p]) { g.moveTo(...P[p]); g.lineTo(...P[i]); } });
  g.stroke(); g.globalAlpha = 1; g.fillStyle = '#1d1a20';
  for (const p of P) if (p) g.fillRect(p[0] - .8, p[1] - .8, 1.6, 1.6);
  const seen = new Set(); let n = 0;
  for (const i of rank) {
    if (n > 70) break; const s = short(names[i]), p = P[i];
    if (!p || !s || seen.has(s) || !/Hbf|Hauptbahnhof/.test(names[i])) continue; seen.add(s);
    if (text(s, p[0], p[1] - 11, 13)) { n++; g.beginPath(); g.arc(...p, 3.2, 0, 7); g.fillStyle = '#fff'; g.fill(); g.lineWidth = 1.6; g.strokeStyle = '#1d1a20'; g.stroke(); }
  }
}

function captions() {
  const walk = mode === 'walk';
  $('softT').textContent = walk ? 'Smooth the inside of blocks' : 'Smooth the land between stations';
  $('offT').textContent = `${$('off').value} km/h across country`;
  $('hourT').textContent = `${clock(+$('hour').value * 60)} and ${clock(+$('hour').value * 60 + 120)}, fastest trip`;
  $('tearT').textContent = +$('tear').value >= 30 ? 'Never: keep the sheet whole' : `Beyond ${$('tear').value} times`;
  $('offL').hidden = !walk; $('hourL').hidden = walk;
  $('walk').ariaPressed = walk; $('rail').ariaPressed = !walk;
  $('credit').innerHTML = '© <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>, <a href="https://openmaptiles.org/">OpenMapTiles</a>, <a href="https://openfreemap.org">OpenFreeMap</a>' + (walk ? '' : ' · Schedule data generated by <a href="https://gtfs.de">gtfs.de</a>');
}
async function solve() {
  $('busy').textContent = 'Working out travel times…'; await nextFrame();
  const t0 = performance.now(); hover = null;
  if (mode === 'walk') sol = scene.solve(ox, oy, +$('off').value);
  else { sol = scene.solve(origin, +$('hour').value); ox = scene.sx[origin]; oy = scene.sy[origin]; }
  warp.times(field(), sol.cover);
  window.stats = { solve: Math.round(performance.now() - t0), runs: sol.runs };
  $('busy').textContent = ''; about(); captions(); draw();
}
function about() {
  $('info').textContent = mode === 'walk' ? 'Point at the map for the way there. Drag to move, scroll to zoom. Purple shade: the sheet folds over itself.'
    : `Timetable of ${scene.date.replace(/(....)(..)(..)/, '$1-$2-$3')}, ${scene.names.length.toLocaleString('en')} stations. Point at the map for the connection.`;
}
async function openWalk(lat, lon) {
  $('busy').textContent = 'Loading map…'; await nextFrame();
  const s = await walkScene(lat, lon);
  scenes.walk = scene = s; ox = oy = 1600; $('place').value = `${lat.toFixed(4)}, ${lon.toFixed(4)}`;
  warp.scene(scene); await solve();
}
async function setMode(m) {
  if (mode !== m) { zoom = 1; pan = [0, 0]; } mode = m; hover = null; sol = null; captions();
  if (m === 'walk') { $('place').removeAttribute('list'); return openWalk(...(scenes.at ?? HOME)); }
  $('busy').textContent = 'Loading timetable…'; await nextFrame();
  scene = scenes.rail ??= await railScene(); $('place').setAttribute('list', 'stations');
  if (!$('stations').childElementCount) $('stations').append(...scene.rank.slice(0, 1500).map(i => new Option(scene.names[i])));
  if (origin < 0) origin = scene.names.findIndex(n => n === 'Karlsruhe Hauptbahnhof');
  $('place').value = scene.names[origin]; warp.scene(scene); await solve();
}
const guard = p => p.catch(e => { console.error(e); $('busy').textContent = isSnapshot() && mode === 'walk' ? 'That place is outside the bundled map.' : `Could not load: ${e.message}`; });

async function startAt(cell) {
  const x = (cell % scene.W + .5) * scene.cell, y = (((cell / scene.W) | 0) + .5) * scene.cell;
  pan = [0, 0];
  if (mode === 'rail') { origin = nearest(x, y); $('place').value = scene.names[origin]; return solve(); }
  const { box, W } = scene, at = unproject(box.x0 + (box.x1 - box.x0) * x / (W * scene.cell), box.y0 + (box.y1 - box.y0) * y / (W * scene.cell));
  $('place').value = at.map(c => c.toFixed(4)).join(', ');
  if (Math.hypot(x - 1600, y - 1600) > 500 && !isSnapshot()) { scenes.at = at; return openWalk(...at); }
  ox = x; oy = y; return solve();
}
function nearest(x, y) { let b = 0, bd = Infinity; for (let i = 0; i < scene.sx.length; i++) if (sol.minutes[i] < 1e6) { const d = (scene.sx[i] - x) ** 2 + (scene.sy[i] - y) ** 2; if (d < bd) { bd = d; b = i; } } return b; }
function nearestDrawn(px, py) { const v = view(); let b = -1, bd = 900; for (let i = 0; i < scene.sx.length; i++) if (sol.minutes[i] < 1e6) { const p = place(scene.sx[i], scene.sy[i], sol.minutes[i], v), d = (p[0] - px) ** 2 + (p[1] - py) ** 2; if (d < bd) { bd = d; b = i; } } return b; }

function point(px, py) {
  if (!sol) return;
  if (mode === 'rail') {
    const s = nearestDrawn(px, py); if (s < 0 || s === origin) { hover = null; about(); return draw(); }
    const { stops, legs } = sol.journey(s);
    hover = { line: stops.map(i => [scene.sx[i], scene.sy[i]]), times: stops.map(i => sol.minutes[i]), at: [scene.sx[s], scene.sy[s]], t: sol.minutes[s], label: `${scene.short(scene.names[s])} ${fmt(sol.minutes[s])}` };
    $('info').textContent = `${scene.names[s]}: ${fmt(sol.minutes[s])}\n` + legs.map(l => l.walk ? `Walk to ${scene.names[l.to]}` : `${clock(l.dep)} ${scene.names[l.from]}\n${clock(l.arr)} ${scene.names[l.to]}`).join('\n');
  } else {
    const c = pick(px, py), x = (c % scene.W + .5) * scene.cell, y = (((c / scene.W) | 0) + .5) * scene.cell, line = sol.path(x, y);
    const t = field()[c];
    hover = { line, times: line.map(([a, b]) => timeAt(a, b)), at: [x, y], t, label: fmt(sol.exact[c]) };
    $('info').textContent = `${fmt(sol.exact[c])} on foot\n${Math.round(Math.hypot(x - ox, y - oy))} m as the crow flies`;
  }
  draw();
}
let down = null, moved = false, hoverAt = 0;
const at = e => { const r = stage.getBoundingClientRect(); return [e.clientX - r.left, e.clientY - r.top]; };
stage.onpointerdown = e => { if (e.target.closest('a')) return; down = [...at(e), ...pan]; moved = false; stage.setPointerCapture(e.pointerId); };
stage.onpointermove = e => {
  const p = at(e);
  if (down) { if (moved ||= Math.hypot(p[0] - down[0], p[1] - down[1]) > 5) { pan = [down[2] + p[0] - down[0], down[3] + p[1] - down[1]]; draw(); } }
  else if (performance.now() - hoverAt > 40) { hoverAt = performance.now(); point(...p); }
};
stage.onpointerup = e => { const p = at(e); if (down && !moved && sol) guard(startAt(mode === 'rail' && nearestDrawn(...p) >= 0 ? cellOfStation(nearestDrawn(...p)) : pick(...p))); down = null; };
stage.onpointercancel = () => { down = null; };
const cellOfStation = i => ((scene.sy[i] / scene.cell) | 0) * scene.W + ((scene.sx[i] / scene.cell) | 0);
stage.addEventListener('wheel', e => {
  e.preventDefault(); const p = at(e), z = Math.min(12, Math.max(.3, zoom * Math.exp(-e.deltaY * .0015))), k = z / zoom, c = [stage.clientWidth / 2, stage.clientHeight / 2];
  pan = [0, 1].map(i => p[i] - c[i] - (p[i] - c[i] - pan[i]) * k); zoom = z; draw();
}, { passive: false });
$('morph').oninput = draw; $('tear').oninput = () => { captions(); draw(); };
$('soft').onchange = () => { if (sol) { hover = null; warp.times(field(), sol.cover); draw(); } };
for (const id of ['off', 'hour']) { $(id).oninput = captions; $(id).onchange = () => sol && guard(solve()); }
$('walk').onclick = () => guard(setMode('walk')); $('rail').onclick = () => guard(setMode('rail'));
$('place').onchange = () => {
  const s = $('place').value.trim(); pan = [0, 0];
  if (mode === 'rail') {
    const q = s.toLowerCase(), i = scene.rank.find(i => scene.names[i].toLowerCase() === q) ?? scene.rank.find(i => scene.names[i].toLowerCase().startsWith(q))
      ?? scene.rank.find(i => q.split(/[ ,-]+/).every(w => scene.names[i].toLowerCase().includes(w)));
    if (i !== undefined) { origin = i; $('place').value = scene.names[i]; guard(solve()); } else $('info').textContent = `No station called “${s}”.`;
  } else {
    const m = s.match(/^(-?[\d.]+)[,\s]+(-?[\d.]+)$/);
    if (m && Math.abs(m[1]) < 85) guard(openWalk(...(scenes.at = [+m[1], +m[2]]))); else $('info').textContent = 'Type latitude, longitude, such as 48.5985, 8.8835.';
  }
};
new ResizeObserver(draw).observe(stage);
try { warp = new Warp($('gl')); guard(initTiles().then(() => setMode('walk'))); } catch (e) { $('busy').textContent = e.message; }
