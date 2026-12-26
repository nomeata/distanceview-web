// Rail scenes: Germany or Europe, with travel times from a connection scan over one day's timetable.
import { loadBox, paint, cities, project, metresPerUnit } from './basemap.js';
import { dijkstra, smoothBetween } from './field.js';
import { routeAngles } from './layout.js';

const CHANGE = 5, LOCAL = 15; // minutes, km/h beyond the last station
const REGION = { // cell: metres; reach: cells of land drawn around a station; days: how long a trip may take
  germany: { file: 'data/trains.json', nw: [55.2, 5.5], se: [47.1, 15.4], cell: 2000, reach: 9, zoom: 6, days: [0, 1], horizon: 960, crossTown: 0, start: 'Karlsruhe Hauptbahnhof' },
  europe: { file: 'data/trains-europe.json', nw: [70.6, -10.6], se: [34.9, 32.6], cell: 8000, reach: 4, zoom: 5, days: [0, 1, 2], horizon: 2880, crossTown: 12000, start: 'Karlsruhe Hauptbahnhof' },
};

export async function railScene(region) {
  const { file, nw, se, cell: CELL, reach, zoom, days, horizon, crossTown, start } = REGION[region];
  const r = await fetch(file); if (!r.ok) throw new Error(`${file}: ${r.status}`);
  const data = await r.json();
  const [x0, y0] = project(...nw), [x1, y1] = project(...se), mpu = metresPerUnit(51);
  const W = Math.round((x1 - x0) * mpu / CELL), H = Math.round((y1 - y0) * mpu / CELL);
  const box = { x0, y0, x1: x0 + W * CELL / mpu, y1: y0 + H * CELL / mpu };
  const PX = 2800, PY = Math.round(PX * H / W);
  const tiles = await loadBox(box, zoom, PX), texture = paint(tiles, PX, PY, 1, true);

  const n = data.stations.length, sx = new Float32Array(n), sy = new Float32Array(n);
  const real = data.stations.map(([, la]) => Math.cos(la * Math.PI / 180) / Math.cos(51 * Math.PI / 180)); // map metre -> metre
  data.stations.forEach(([, la, lo], i) => { const [x, y] = project(la, lo); sx[i] = (x - x0) * mpu; sy[i] = (y - y0) * mpu; });
  const cellOf = i => ((sy[i] / CELL) | 0) * W + ((sx[i] / CELL) | 0);

  // Unpack trips into connections, once per day, so that evenings run on into the next morning.
  let daily = 0; for (const t of data.trips) daily += (t.length - 2) / 2;
  const m = daily * days.length;
  const from = new Int32Array(m), to = new Int32Array(m), dep = new Int32Array(m), arr = new Int32Array(m), trip = new Int32Array(m);
  const calls = new Int32Array(n);
  let c = 0;
  for (const d of days) data.trips.forEach((t, ti) => {
    const p = data.patterns[t[0]]; let now = t[1] + d * 1440;
    for (let i = 0; i + 1 < p.length; i++) {
      from[c] = p[i]; to[c] = p[i + 1]; dep[c] = now; arr[c] = now + t[2 + 2 * i];
      trip[c] = ti + d * data.trips.length; now = arr[c] + t[3 + 2 * i]; c++;
      if (!d) calls[p[i]]++;
    }
  });
  // Counting sort by departure would break ties at random; pack (departure, arrival) into one number instead.
  const keys = new Float64Array(m); for (let i = 0; i < m; i++) keys[i] = ((dep[i] + 2000) * 8192 + Math.min(8191, arr[i] - dep[i])) * 2 ** 24 + i;
  const order = Uint32Array.from(keys.sort(), k => k % 2 ** 24);
  const [F, To, D, A, Tr] = [from, to, dep, arr, trip].map(a => Int32Array.from(order, i => a[i]));
  const lower = t => { let a = 0, b = m; while (a < b) { const h = (a + b) >> 1; D[h] < t ? a = h + 1 : b = h; } return a; };

  // Changes on foot between stations at most 500 m apart, and across town between main stations.
  const near = Array.from({ length: n }, () => []), bucket = new Map();
  const key = (x, y) => Math.floor(x / 500) * 10000 + Math.floor(y / 500);
  for (let i = 0; i < n; i++) { const k = key(sx[i], sy[i]); bucket.has(k) ? bucket.get(k).push(i) : bucket.set(k, [i]); }
  for (let i = 0; i < n; i++) for (let a = -1; a < 2; a++) for (let b = -1; b < 2; b++)
    for (const j of bucket.get(key(sx[i] + a * 500, sy[i] + b * 500)) ?? []) {
      const d = Math.hypot(sx[i] - sx[j], sy[i] - sy[j]) * real[i];
      if (j !== i && d <= 500) near[i].push([j, Math.max(CHANGE, Math.ceil(d / 75) + 2)]);
    }

  if (crossTown) { // stand-in for the metro: 15 minutes plus 4 per km
    const main = [...Array(n).keys()].filter(i => calls[i] >= 25).sort((a, b) => sx[a] - sx[b]);
    for (let a = 0; a < main.length; a++) for (let b = a + 1; b < main.length; b++) {
      const i = main[a], j = main[b]; if ((sx[j] - sx[i]) * real[i] > crossTown) break;
      const d = Math.hypot(sx[i] - sx[j], sy[i] - sy[j]) * real[i];
      if (d > 500 && d <= crossTown) { const w = Math.round(15 + d / 250); near[i].push([j, w]); near[j].push([i, w]); }
    }
  }

  const ready = new Int32Array(n), best = new Int32Array(n), aboard = new Int32Array(days.length * data.trips.length);
  function scan(origin, t0, visit) { // earliest arrival everywhere when leaving at t0
    ready.fill(1e9); best.fill(1e9); aboard.fill(-1);
    ready[origin] = best[origin] = t0;
    for (const [j, w] of near[origin]) { ready[j] = best[j] = t0 + w; visit?.(j, -1, origin); }
    for (let i = lower(t0); i < m && D[i] < t0 + horizon; i++) {
      const r = Tr[i];
      if (aboard[r] < 0) { if (ready[F[i]] > D[i]) continue; aboard[r] = i; }
      const s = To[i], a = A[i];
      if (a >= best[s]) continue;
      best[s] = a; if (a + CHANGE < ready[s]) ready[s] = a + CHANGE;
      visit?.(s, i, F[i]);
      for (const [j, w] of near[s]) if (a + w < best[j]) { best[j] = a + w; ready[j] = Math.min(ready[j], a + w); visit?.(j, -1, s); }
    }
  }

  // stations ranked for labels: main stations first, then by number of calls
  const rank = [...Array(n).keys()].sort((a, b) => score(b) - score(a));
  function score(i) { return calls[i] + (/Hbf|Hauptbahnhof/.test(data.stations[i][0]) ? 1e6 : 0); }
  // Each city is labelled at its busiest station.
  const labels = [], taken = new Set();
  for (const [name, px, py] of cities(tiles)) {
    const x = px * W * CELL / PX, y = py * W * CELL / PX; let b = -1;
    for (let i = 0; i < n; i++) if (Math.abs(sx[i] - x) < 15000 && Math.hypot(sx[i] - x, sy[i] - y) * real[i] < 9000 && (b < 0 || score(i) > score(b))) b = i;
    if (b >= 0 && !taken.has(b)) { taken.add(b); labels.push([name, b]); }
  }
  const short = s => s.replace(/ ?\(.*?\)/g, '').replace(/^(S\+U|S|U) /, '').replace(/^Hauptbahnhof[^,]*, */, '').replace(/,? ?(Hbf|Hauptbahnhof).*|, .*/g, '');

  function solve(origin, hour, windowMinutes = 120) {
    const minutes = new Float32Array(n).fill(Infinity), leave = new Int32Array(n), via = new Int32Array(n).fill(-1);
    const times = new Set();
    for (let i = lower(hour * 60); i < m && D[i] < hour * 60 + windowMinutes; i++)
      if (F[i] === origin) times.add(D[i]);
      else for (const [j, w] of near[origin]) if (j === F[i]) times.add(D[i] - w);
    const last = new Int32Array(n);
    for (const t of times) {
      scan(origin, t, (s, i, p) => { last[s] = p; });
      for (let s = 0; s < n; s++) if (best[s] - t < minutes[s]) { minutes[s] = best[s] - t; leave[s] = t; via[s] = s === origin ? -1 : last[s]; }
    }
    minutes[origin] = 0;
    const seeds = [], fixed = new Uint8Array(W * H), cover = new Uint8Array(W * H);
    for (let i = 0; i < n; i++) if (minutes[i] < 1e6) {
      const c = cellOf(i); seeds.push([c, minutes[i]]); fixed[c] = 1;
      const cx = c % W, cy = (c / W) | 0, r = reach;
      for (let y = Math.max(0, cy - r); y <= Math.min(H - 1, cy + r); y++) for (let x = Math.max(0, cx - r); x <= Math.min(W - 1, cx + r); x++)
        if ((x - cx) ** 2 + (y - cy) ** 2 <= r * r) cover[y * W + x] = 1;
    }
    const slow = new Float32Array(W * H).fill(CELL * .06 / LOCAL);
    const { T, prev } = dijkstra(W, H, slow, null, seeds);
    const bearing = Float64Array.from(sx, (x, i) => Math.atan2(sy[i] - sy[origin], x - sx[origin]));
    const angle = routeAngles(via, minutes, bearing, origin);
    const turn = Float32Array.from(angle, (a, i) => (a - bearing[i]) - 2 * Math.PI * Math.round((a - bearing[i]) / (2 * Math.PI))); turn[origin] = 0;
    return {
      turn, land: turnLand(turn, minutes, T, prev),
      exact: T, soft: smoothBetween(W, H, T, fixed, 150), cover, minutes, via, runs: times.size,
      journey(s) {
        const how = new Map(); scan(origin, leave[s], (x, i, p) => how.set(x, [i, p]));
        const stops = [s], legs = []; let guard = 0;
        while (s !== origin && how.has(s) && guard++ < 50) {
          const [i, p] = how.get(s);
          if (i < 0) { legs.unshift({ walk: true, from: p, to: s }); s = p; stops.push(s); continue; }
          const b = aboard[Tr[i]]; legs.unshift({ from: F[b], to: s, dep: D[b], arr: A[i] });
          const r = Tr[i]; // every stop between boarding and leaving
          for (let j = i; j >= b; j--) if (Tr[j] === r) stops.push(F[j]);
          s = F[b];
        }
        return { stops, legs };
      },
    };
  }
  // Land follows the station that serves it; neighbours that turn alike are blended into one piece.
  function turnLand(turn, minutes, T, prev) {
    const N = W * H, out = new Float32Array(N), done = new Uint8Array(N), chain = [];
    for (let i = 0; i < n; i++) if (minutes[i] < 1e6) { const c = cellOf(i); if (prev[c] < 0) { if (!done[c] || minutes[i] <= T[c] + 1e-3) out[c] = turn[i]; done[c] = 1; } }
    for (let i = 0; i < N; i++) {
      let c = i; while (!done[c] && prev[c] >= 0) { chain.push(c); c = prev[c]; }
      const v = out[c]; while (chain.length) { const d = chain.pop(); out[d] = v; done[d] = 1; }
    }
    for (let it = 0; it < 12; it++) for (let y = 1; y < H - 1; y++) for (let x = 1; x < W - 1; x++) {
      const i = y * W + x; let s = out[i], k = 1;
      for (const j of [i - 1, i + 1, i - W, i + W]) if (Math.abs(out[j] - out[i]) < .25) { s += out[j]; k++; }
      out[i] = s / k;
    }
    return out;
  }

  return { kind: 'rail', box, W, H, cell: CELL, texture, names: data.stations.map(s => s[0]), short, rank, labels, sx, sy, solve, date: data.date, connections: daily, region, start };
}
