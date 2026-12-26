// Vector tiles (OpenFreeMap / OpenMapTiles schema): loading, and painting them into a texture.
import { decodeTile } from './mvt.js';

const R = 40075016.686;                       // mercator circumference in metres at the equator
export const project = (lat, lon) => [        // -> [0,1]² web mercator
  (lon + 180) / 360,
  (1 - Math.asinh(Math.tan(lat * Math.PI / 180)) / Math.PI) / 2];
export const unproject = (x, y) => [Math.atan(Math.sinh(Math.PI * (1 - 2 * y))) * 180 / Math.PI, x * 360 - 180];
export const metresPerUnit = lat => R * Math.cos(lat * Math.PI / 180);

let template = null, snapshot = null;
export const isSnapshot = () => !!snapshot;
export async function initTiles() {
  // An optional bundled snapshot lets the page run where outside requests are blocked.
  const r = await fetch('data/tiles.json').catch(() => null);
  if (r?.ok) snapshot = await r.json();
}

const cache = new Map();
function loadTile(z, x, y) {
  const key = `${z}/${x}/${y}`;
  if (!cache.has(key)) cache.set(key, (async () => {
    if (snapshot?.[key]) return decodeTile(Uint8Array.from(atob(snapshot[key]), c => c.charCodeAt(0)));
    template ??= fetch('https://tiles.openfreemap.org/planet').then(r => r.json()).then(j => j.tiles[0]);
    const url = (await template).replace('{z}', z).replace('{x}', x).replace('{y}', y);
    const r = await fetch(url);
    if (!r.ok) throw new Error(`tile ${key}: ${r.status}`);
    return decodeTile(new Uint8Array(await r.arrayBuffer()));
  })().catch(e => { cache.delete(key); template = null; throw e; }));
  return cache.get(key);
}

// All tiles that cover box = {x0,y0,x1,y1} (mercator units); each feature point is given in box pixels.
export async function loadBox(box, z, width) {
  const n = 2 ** z, jobs = [], s = width / (box.x1 - box.x0);
  for (let x = Math.floor(box.x0 * n); x <= Math.floor(box.x1 * n); x++)
    for (let y = Math.floor(box.y0 * n); y <= Math.floor(box.y1 * n); y++)
      jobs.push(loadTile(z, x, y).then(layers => ({
        layers, k: s / n, dx: (x / n - box.x0) * s, dy: (y / n - box.y0) * s })));
  return Promise.all(jobs);
}

const FILL = {
  landcover: t => ({ wood: '#b9d3a4', grass: '#d3e3bd', farmland: '#f1edda', wetland: '#c9ddcf', sand: '#f2e6bf', rock: '#dddad4', ice: '#eef6fa' })[t.class],
  landuse: t => ({ residential: '#ece7df', suburb: '#ece7df', neighbourhood: '#ece7df', industrial: '#e4dfe4', commercial: '#efe0dc', retail: '#f3dcd4', cemetery: '#c3d6b6', pitch: '#a9d3a5', school: '#f1e8c6', hospital: '#f5dcdc', railway: '#dedbd8' })[t.class],
  park: () => null,
  water: () => '#8fc3dd',
  building: () => '#c9b9a6',
};
const ROAD = { // class: [width in metres, colour]
  motorway: [16, '#e8836b'], trunk: [12, '#f0a070'], primary: [11, '#f7c46c'], secondary: [10, '#f9dc80'],
  tertiary: [9, '#fdf0a8'], minor: [7, '#ffffff'], service: [4, '#ffffff'], track: [2.5, '#b58f5a'],
  path: [2, '#c96f4a'], pedestrian: [5, '#f4eefb'],
};
export const isRail = c => c === 'rail' || c === 'transit';

export function paint(tiles, width, height, pxPerMetre, country) {
  const cv = document.createElement('canvas');
  cv.width = width; cv.height = height;
  const g = cv.getContext('2d');
  g.fillStyle = '#f4f0e6'; g.fillRect(0, 0, width, height);
  g.lineJoin = 'round';
  const each = (layer, f) => {
    for (const t of tiles) {
      const L = t.layers[layer]; if (!L) continue;
      const k = t.k / L.extent;
      g.save();
      g.beginPath(); g.rect(t.dx - .5, t.dy - .5, t.k + 1, t.k + 1); g.clip();
      const path = ft => {
        g.beginPath();
        for (const r of ft.rings) r.forEach(([x, y], i) => g[i ? 'lineTo' : 'moveTo'](t.dx + x * k, t.dy + y * k));
      };
      for (const ft of L.features) f(ft, path);
      g.restore();
    }
  };
  for (const layer of ['landcover', 'landuse', 'water', 'building'])
    each(layer, (ft, path) => {
      const c = ft.type === 3 && ft.tags.brunnel !== 'tunnel' && FILL[layer](ft.tags);
      if (c) { path(ft); g.fillStyle = c; g.fill('evenodd'); }
    });
  each('waterway', (ft, path) => {
    if (ft.tags.brunnel === 'tunnel') return;
    path(ft); g.strokeStyle = '#8fc3dd'; g.lineWidth = country ? 2 : (ft.tags.class === 'river' ? 6 : 2) * pxPerMetre; g.stroke();
  });
  if (country) {
    each('boundary', (ft, path) => {
      const l = ft.tags.admin_level; if (l > 4 || ft.tags.maritime) return;
      path(ft); g.strokeStyle = l === 2 ? '#7d5a86' : '#b79fbd'; g.lineWidth = l === 2 ? 5 : 2; g.stroke();
    });
    return cv;
  }
  const lines = [];
  for (const casing of [true, false])
    each('transportation', (ft, path) => {
      if (ft.type !== 2 || ft.tags.brunnel === 'tunnel') return;
      const c = ft.tags.class;
      if (isRail(c)) {
        path(ft); g.strokeStyle = casing ? '#6d6a6a' : '#fff'; g.lineWidth = (casing ? 3 : 1.4) * pxPerMetre;
        g.setLineDash(casing ? [] : [6, 6]); g.stroke(); g.setLineDash([]); return;
      }
      const s = ROAD[ft.tags.subclass === 'pedestrian' ? 'pedestrian' : c]; if (!s) return;
      const small = s[0] < 3;
      if (casing && small) return;
      path(ft);
      g.strokeStyle = casing ? '#a89f90' : s[1];
      g.lineWidth = (s[0] + (casing ? 2 : 0)) * pxPerMetre;
      g.setLineDash(small ? [5, 3] : []); g.stroke(); g.setLineDash([]);
    });
  return cv;
}

// Label candidates for street names: [text, x, y, rank] in box pixels.
export function streetLabels(tiles) {
  const best = new Map();
  for (const t of tiles) for (const ft of t.layers.transportation_name?.features ?? []) {
    const name = ft.tags.name; if (!name || ft.type !== 2) continue;
    const k = t.k / t.layers.transportation_name.extent;
    for (const r of ft.rings) {
      let len = 0; for (let i = 1; i < r.length; i++) len += Math.hypot(r[i][0] - r[i - 1][0], r[i][1] - r[i - 1][1]);
      if (len <= (best.get(name)?.[3] ?? 0)) continue;
      const m = r[r.length >> 1], a = r[(r.length >> 1) - 1] ?? m;
      best.set(name, [name, t.dx + (m[0] + a[0]) / 2 * k, t.dy + (m[1] + a[1]) / 2 * k, len]);
    }
  }
  return [...best.values()].sort((a, b) => b[3] - a[3]);
}

// Cities and towns, most important first: [name, x, y] in box pixels.
export function cities(tiles) {
  const out = new Map();
  for (const t of tiles) for (const { tags, rings } of t.layers.place?.features ?? []) {
    if (tags.class !== 'city' && tags.class !== 'town') continue;
    const name = tags['name:latin'] ?? tags.name, k = t.k / t.layers.place.extent, [x, y] = rings[0][0];
    if (name && !out.has(name)) out.set(name, [name, t.dx + x * k, t.dy + y * k, (tags.rank ?? 99) + (tags.class === 'town' ? 50 : 0) - (tags.capital === 2 ? 5 : 0)]);
  }
  return [...out.values()].sort((a, b) => a[3] - b[3]);
}
