// Rail scene: Germany, with travel times from a connection scan over one day's timetable.
import { loadBox, paint, project, metresPerUnit } from './basemap.js';
import { dijkstra, smoothBetween } from './field.js';

const CELL = 2000, CHANGE = 5, LOCAL = 15; // metres, minutes, km/h beyond the last station

export async function railScene() {
  const data = await (await fetch('data/trains.json')).json();
  const [x0, y0] = project(55.2, 5.5), [x1, y1] = project(47.1, 15.4), mpu = metresPerUnit(51);
  const W = Math.round((x1 - x0) * mpu / CELL), H = Math.round((y1 - y0) * mpu / CELL);
  const box = { x0, y0, x1: x0 + W * CELL / mpu, y1: y0 + H * CELL / mpu };
  const PX = 2800, PY = Math.round(PX * H / W);
  const texture = paint(await loadBox(box, 6, PX), PX, PY, 1, true);

  const n = data.stations.length, sx = new Float32Array(n), sy = new Float32Array(n);
  data.stations.forEach(([, la, lo], i) => { const [x, y] = project(la, lo); sx[i] = (x - x0) * mpu; sy[i] = (y - y0) * mpu; });
  const cellOf = i => ((sy[i] / CELL) | 0) * W + ((sx[i] / CELL) | 0);

  // Unpack trips into connections, twice, so that evenings run on into the next morning.
  let m = 0; for (const t of data.trips) m += t.length - 2;
  const from = new Int32Array(m), to = new Int32Array(m), dep = new Int32Array(m), arr = new Int32Array(m), trip = new Int32Array(m);
  const calls = new Int32Array(n);
  let c = 0;
  for (const day of [0, 1440]) data.trips.forEach((t, ti) => {
    const p = data.patterns[t[0]]; let now = t[1] + day;
    for (let i = 0; i + 1 < p.length; i++) {
      from[c] = p[i]; to[c] = p[i + 1]; dep[c] = now; arr[c] = now + t[2 + 2 * i];
      trip[c] = ti + (day ? data.trips.length : 0); now = arr[c] + t[3 + 2 * i]; c++;
      if (!day) calls[p[i]]++;
    }
  });
  const order = new Uint32Array(m).map((_, i) => i).sort((a, b) => dep[a] - dep[b] || arr[a] - arr[b]);
  const [F, To, D, A, Tr] = [from, to, dep, arr, trip].map(a => Int32Array.from(order, i => a[i]));
  const lower = t => { let a = 0, b = m; while (a < b) { const h = (a + b) >> 1; D[h] < t ? a = h + 1 : b = h; } return a; };

  // Changes on foot between stations at most 500 m apart.
  const near = Array.from({ length: n }, () => []), bucket = new Map();
  const key = (x, y) => Math.floor(x / 500) * 10000 + Math.floor(y / 500);
  for (let i = 0; i < n; i++) { const k = key(sx[i], sy[i]); bucket.has(k) ? bucket.get(k).push(i) : bucket.set(k, [i]); }
  for (let i = 0; i < n; i++) for (let a = -1; a < 2; a++) for (let b = -1; b < 2; b++)
    for (const j of bucket.get(key(sx[i] + a * 500, sy[i] + b * 500)) ?? []) {
      const d = Math.hypot(sx[i] - sx[j], sy[i] - sy[j]);
      if (j !== i && d <= 500) near[i].push([j, Math.max(CHANGE, Math.ceil(d / 75) + 2)]);
    }

  const ready = new Int32Array(n), best = new Int32Array(n), aboard = new Int32Array(2 * data.trips.length);
  function scan(origin, t0, visit) { // earliest arrival everywhere when leaving at t0
    ready.fill(1e9); best.fill(1e9); aboard.fill(-1);
    ready[origin] = best[origin] = t0;
    for (const [j, w] of near[origin]) { ready[j] = best[j] = t0 + w; visit?.(j, -1, origin); }
    for (let i = lower(t0); i < m && D[i] < t0 + 960; i++) {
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
      const cx = c % W, cy = (c / W) | 0, r = 9;
      for (let y = Math.max(0, cy - r); y <= Math.min(H - 1, cy + r); y++) for (let x = Math.max(0, cx - r); x <= Math.min(W - 1, cx + r); x++)
        if ((x - cx) ** 2 + (y - cy) ** 2 <= r * r) cover[y * W + x] = 1;
    }
    const slow = new Float32Array(W * H).fill(CELL * .06 / LOCAL);
    const { T } = dijkstra(W, H, slow, null, seeds);
    return {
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
  return { kind: 'rail', box, W, H, cell: CELL, texture, names: data.stations.map(s => s[0]), short, rank, sx, sy, solve, date: data.date, connections: m / 2 };
}
