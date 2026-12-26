// Travel-time fields on a regular grid: Dijkstra over "grid cells + extra nodes", and block smoothing.

class Heap { // binary heap of (key, id)
  constructor(n) { this.k = new Float32Array(n); this.v = new Int32Array(n); this.n = 0; }
  push(key, val) {
    if (this.n === this.k.length) {
      const k = new Float32Array(this.n * 2), v = new Int32Array(this.n * 2);
      k.set(this.k); v.set(this.v); this.k = k; this.v = v;
    }
    let i = this.n++;
    while (i) { const p = (i - 1) >> 1; if (this.k[p] <= key) break; this.k[i] = this.k[p]; this.v[i] = this.v[p]; i = p; }
    this.k[i] = key; this.v[i] = val;
  }
  pop() {
    this.key = this.k[0]; const top = this.v[0], key = this.k[--this.n], val = this.v[this.n];
    let i = 0;
    for (;;) {
      let c = 2 * i + 1; if (c >= this.n) break;
      if (c + 1 < this.n && this.k[c + 1] < this.k[c]) c++;
      if (this.k[c] >= key) break;
      this.k[i] = this.k[c]; this.v[i] = this.v[c]; i = c;
    }
    this.k[i] = key; this.v[i] = val; return top;
  }
}

/** slow[c]: minutes to cross cell c. links: {start: Int32Array, to, cost} in CSR form for all ids
 *  (cells are 0..W*H-1, extra nodes follow). seeds: [[id, minutes]...]. */
export function dijkstra(W, H, slow, links, seeds) {
  const N = W * H, total = links ? links.start.length - 1 : N;
  const T = new Float32Array(total).fill(Infinity), prev = new Int32Array(total).fill(-1);
  const heap = new Heap(1 << 16);
  for (const [id, t] of seeds) if (t < T[id]) { T[id] = t; heap.push(t, id); }
  // 16 neighbours: knight moves keep the "circles" of open ground round to about 3%
  const DX = [1, -1, 0, 0, 1, 1, -1, -1, 2, 2, -2, -2, 1, 1, -1, -1], DY = [0, 0, 1, -1, 1, -1, 1, -1, 1, -1, 1, -1, 2, -2, 2, -2];
  const LEN = DX.map((d, i) => Math.hypot(d, DY[i]));
  while (heap.n) {
    const u = heap.pop(), t = heap.key;
    if (t > T[u]) continue;
    if (u < N) {
      const x = u % W, y = (u / W) | 0;
      for (let k = 0; k < 16; k++) {
        const X = x + DX[k], Y = y + DY[k];
        if (X < 0 || Y < 0 || X >= W || Y >= H) continue;
        const v = Y * W + X;
        let s = (slow[u] + slow[v]) / 2;
        if (k > 7) { // knight moves must not jump thin barriers
          const a = slow[(y + (DY[k] / 2 | 0)) * W + x + (DX[k] / 2 | 0)], b = slow[(Y - (DY[k] / 2 | 0)) * W + X - (DX[k] / 2 | 0)];
          s = Math.max(s, a, b);
        }
        const nt = Math.fround(t + LEN[k] * s);
        if (nt < T[v]) { T[v] = nt; prev[v] = u; heap.push(nt, v); }
      }
    }
    if (links) for (let e = links.start[u]; e < links.start[u + 1]; e++) {
      const v = links.to[e], nt = Math.fround(t + links.cost[e]);
      if (nt < T[v]) { T[v] = nt; prev[v] = u; heap.push(nt, v); }
    }
  }
  return { T, prev };
}

/** Keep T where fixed[], solve Laplace's equation elsewhere. By the maximum principle the result
 *  has no peaks away from the fixed cells: this removes the "bubbles" inside blocks. */
export function smoothBetween(W, H, T, fixed, rounds) {
  const S = T.slice(0, W * H), w = 1.85;
  for (let it = 0; it < rounds; it++)
    for (let c = 0; c < 2; c++)
      for (let y = 1; y < H - 1; y++)
        for (let x = 1 + ((y + c) & 1); x < W - 1; x += 2) {
          const i = y * W + x;
          if (!fixed[i]) S[i] += w * ((S[i - 1] + S[i + 1] + S[i - W] + S[i + W]) / 4 - S[i]);
        }
  return S;
}

export function toCSR(n, edges) { // edges: flat [u, v, cost, ...]
  const start = new Int32Array(n + 1), m = edges.length / 3, to = new Int32Array(m), cost = new Float32Array(m);
  for (let i = 0; i < edges.length; i += 3) start[edges[i] + 1]++;
  for (let i = 0; i < n; i++) start[i + 1] += start[i];
  const at = start.slice();
  for (let i = 0; i < edges.length; i += 3) { const k = at[edges[i]]++; to[k] = edges[i + 1]; cost[k] = edges[i + 2]; }
  return { start, to, cost };
}
