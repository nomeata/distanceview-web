// Walking scene: a square of a town, with the street graph read out of the very tiles we paint.
import { loadBox, paint, streetLabels, project, metresPerUnit, isRail } from './basemap.js';
import { dijkstra, smoothBetween, toCSR } from './field.js';

const SIZE = 3200, CELL = 5, W = SIZE / CELL, PX = 4096;
const KMH = { trunk: 4.5, primary: 5.5, secondary: 5.5, tertiary: 5.5, minor: 5, service: 4.6, track: 4.2, path: 4 };
const perMetre = kmh => 0.06 / kmh; // minutes
const speed = t => t.class === 'motorway' || t.foot === 'no' || t.access === 'no' ? 0
  : t.subclass === 'steps' ? 2 : KMH[t.class] ?? 0;

export async function walkScene(lat, lon) {
  const [mx, my] = project(lat, lon), mpu = metresPerUnit(lat), h = SIZE / 2 / mpu;
  const box = { x0: mx - h, y0: my - h, x1: mx + h, y1: my + h };
  const tiles = await loadBox(box, 14, SIZE);        // feature coordinates in metres
  const texture = paint(await loadBox(box, 14, PX), PX, PX, PX / SIZE, false);

  // Obstacles: rasterise buildings, water and railways with the canvas.
  const mask = document.createElement('canvas'); mask.width = mask.height = W;
  const g = mask.getContext('2d', { willReadFrequently: true });
  const trace = (layer, keep, stroke) => {
    for (const t of tiles) for (const ft of t.layers[layer]?.features ?? []) {
      if (!keep(ft)) continue;
      const k = t.k / t.layers[layer].extent;
      g.beginPath();
      for (const r of ft.rings) r.forEach(([x, y], i) => g[i ? 'lineTo' : 'moveTo']((t.dx + x * k) / CELL, (t.dy + y * k) / CELL));
      stroke ? g.stroke() : g.fill('evenodd');
    }
  };
  const ground = ft => ft.tags.brunnel !== 'tunnel' && ft.tags.brunnel !== 'bridge';
  g.fillStyle = '#f00'; trace('building', ft => ft.type === 3);
  g.fillStyle = '#00f'; trace('water', ft => ft.type === 3 && ground(ft));
  g.strokeStyle = '#0f0'; g.lineWidth = 1.5; trace('transportation', ft => ft.type === 2 && isRail(ft.tags.class) && ground(ft), true);
  const img = g.getImageData(0, 0, W, W).data, block = new Uint8Array(W * W);
  for (let i = 0; i < W * W; i++) block[i] = img[4 * i] > 127 ? 1 : img[4 * i + 1] > 127 ? 2 : img[4 * i + 2] > 127 ? 3 : 0;

  // Street graph. Tiles are clipped at their edge, where both sides then share a node.
  const ids = new Map(), nx = [], ny = [], open = [], roads = [];
  const node = (x, y) => {
    const key = Math.round(x * 2) * 100000 + Math.round(y * 2);
    let i = ids.get(key);
    if (i === undefined) { ids.set(key, i = nx.length); nx.push(x); ny.push(y); open.push(0); }
    return i;
  };
  for (const t of tiles) for (const ft of t.layers.transportation?.features ?? []) {
    const v = speed(ft.tags); if (!v || ft.type !== 2) continue;
    const E = t.layers.transportation.extent, k = t.k / E, surface = ground(ft);
    for (const r of ft.rings) for (let i = 1; i < r.length; i++) {
      const seg = clip(r[i - 1], r[i], E); if (!seg) continue;
      const [ax, ay, bx, by] = seg, len = Math.hypot(bx - ax, by - ay) * k, n = Math.max(1, Math.ceil(len / 4));
      let p = -1;
      for (let j = 0; j <= n; j++) {
        const x = t.dx + (ax + (bx - ax) * j / n) * k, y = t.dy + (ay + (by - ay) * j / n) * k;
        if (x < 0 || y < 0 || x >= SIZE || y >= SIZE) { p = -1; continue; }
        const q = node(x, y);
        if (surface) open[q] = 1;
        if (p >= 0 && p !== q) roads.push(p, q, len / n * perMetre(v));
        p = q;
      }
    }
  }
  const cellOf = i => ((ny[i] / CELL) | 0) * W + ((nx[i] / CELL) | 0);
  const onStreet = new Uint8Array(W * W);
  for (let i = 0; i < nx.length; i++) if (open[i]) onStreet[cellOf(i)] = 1;

  function solve(ox, oy, offroad) {
    const slow = new Float32Array(W * W);
    for (let i = 0; i < slow.length; i++) // streets win over obstacles in their own cell
      slow[i] = CELL * perMetre(onStreet[i] || !block[i] ? offroad : block[i] === 1 ? offroad / 4 : offroad / 12);
    const N = W * W, edges = [];
    for (let i = 0; i < roads.length; i += 3)
      edges.push(N + roads[i], N + roads[i + 1], roads[i + 2], N + roads[i + 1], N + roads[i], roads[i + 2]);
    for (let i = 0; i < nx.length; i++) if (open[i]) {
      const c = cellOf(i), d = Math.hypot(nx[i] - (c % W + .5) * CELL, ny[i] - (((c / W) | 0) + .5) * CELL) * perMetre(offroad);
      edges.push(c, N + i, d, N + i, c, d);
    }
    const start = ((oy / CELL) | 0) * W + ((ox / CELL) | 0);
    const { T, prev } = dijkstra(W, W, slow, toCSR(N + nx.length, edges), [[start, 0]]);
    // A street cell takes the time of its street, not of its centre.
    const S = T.slice(0, N);
    for (let i = 0; i < nx.length; i++) if (open[i]) { const c = cellOf(i); S[c] = Math.min(S[c], T[N + i]); }
    const fixed = onStreet.slice(); fixed[start] = 1; S[start] = 0;
    const pos = id => id < N ? [(id % W + .5) * CELL, (((id / W) | 0) + .5) * CELL] : [nx[id - N], ny[id - N]];
    return {
      exact: S, soft: smoothBetween(W, W, S, fixed, 80),
      path(x, y) {
        const out = []; let id = ((y / CELL) | 0) * W + ((x / CELL) | 0);
        for (; id >= 0 && out.length < 5000; id = prev[id]) out.push(pos(id));
        return out;
      },
    };
  }
  return { kind: 'walk', box, W, H: W, cell: CELL, texture, labels: streetLabels(tiles), solve, nodes: nx.length };
}

function clip([ax, ay], [bx, by], E) { // Liang–Barsky against [0,E]²
  let t0 = 0, t1 = 1; const dx = bx - ax, dy = by - ay;
  for (const [p, q] of [[-dx, ax], [dx, E - ax], [-dy, ay], [dy, E - ay]]) {
    if (p === 0) { if (q < 0) return null; continue; }
    const r = q / p;
    if (p < 0) { if (r > t1) return null; if (r > t0) t0 = r; } else { if (r < t0) return null; if (r < t1) t1 = r; }
  }
  return t0 === t1 ? null : [ax + t0 * dx, ay + t0 * dy, ax + t1 * dx, ay + t1 * dy];
}
