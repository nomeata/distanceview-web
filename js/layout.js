// Route layout: every station keeps its travel time as radius, but its direction follows the way there.
const TAU = 2 * Math.PI;
const wrap = a => a - TAU * Math.round(a / TAU);

/** via[i]: previous station on the way to i (-1: none), minutes[i]: travel time, bearing[i]: compass angle.
 *  Returns the drawn angle of every station. Leaves of the tree of trips stay in tree order, so that
 *  branches never cross, keep a minimum gap, and are otherwise as close to the compass as possible. */
export function routeAngles(via, minutes, bearing, root) {
  const n = via.length, kids = Array.from({ length: n }, () => []), order = [];
  for (let i = 0; i < n; i++) if (i !== root && via[i] >= 0) kids[via[i]].push(i);
  for (const stack = [root]; stack.length;) { const u = stack.pop(); order.push(u); stack.push(...kids[u]); }

  // Mean direction of each subtree, then unwrap angles relative to the parent's.
  const c = new Float64Array(n), s = new Float64Array(n), want = Float64Array.from(bearing), mean = new Float64Array(n);
  for (let k = order.length - 1; k >= 0; k--) {
    const u = order[k];
    if (u !== root) { c[u] += Math.cos(bearing[u]); s[u] += Math.sin(bearing[u]); c[via[u]] += c[u]; s[via[u]] += s[u]; }
    mean[u] = Math.atan2(s[u], c[u]);
  }
  const top = kids[root].sort((a, b) => mean[a] - mean[b]);
  if (!top.length) return Float64Array.from(bearing);
  let cut = 0, widest = -1; // start counting in the emptiest direction
  top.forEach((u, i) => { const g = i ? mean[u] - mean[top[i - 1]] : mean[u] + TAU - mean[top[top.length - 1]]; if (g > widest) { widest = g; cut = i; } });
  kids[root] = [...top.slice(cut), ...top.slice(0, cut).map(u => (mean[u] += TAU, u))];
  for (const u of order) {
    if (u !== root) {
      want[u] = mean[u] + wrap(bearing[u] - mean[u]);
      for (const v of kids[u]) mean[v] = mean[u] + wrap(mean[v] - mean[u]);
      kids[u].sort((a, b) => mean[a] - mean[b]);
    }
  }
  const leaves = [];
  for (const stack = [root]; stack.length;) { const u = stack.pop(); if (!kids[u].length) leaves.push(u); for (let i = kids[u].length - 1; i >= 0; i--) stack.push(kids[u][i]); }

  // Gaps: near leaves need a wider angle than far ones to stay apart on the page.
  const gap = leaves.map(u => 1 / Math.max(30, minutes[u])), sum = gap.reduce((a, b) => a + b, 0), at = [];
  let acc = 0; leaves.forEach((_, i) => { gap[i] *= .85 * TAU / sum; at.push(acc); acc += gap[i]; });
  // Isotonic regression (pool adjacent violators) on what remains after taking off the gaps.
  const val = [], wt = [];
  leaves.forEach((u, i) => {
    let v = want[u] - at[i], w = 1;
    while (val.length && val[val.length - 1] >= v) { const w2 = wt.pop(), v2 = val.pop(); v = (v * w + v2 * w2) / (w + w2); w += w2; }
    val.push(v); wt.push(w);
  });
  // All leaves must fit into one turn.
  const lo = val[0], room = TAU - acc, spread = val[val.length - 1] - lo, squeeze = spread > room ? room / spread : 1, mid = lo + spread / 2;
  const angle = Float64Array.from(bearing), a = new Float64Array(n).fill(Infinity), b = new Float64Array(n).fill(-Infinity);
  let k = 0, left = 0;
  leaves.forEach((u, i) => {
    if (left === 0) left = wt[k++]; left--;
    a[u] = b[u] = angle[u] = mid + (val[k - 1] - mid) * squeeze + at[i];
  });
  for (let j = order.length - 1; j > 0; j--) { // inner stations: inside the range of what lies behind them
    const u = order[j];
    if (kids[u].length) angle[u] = Math.min(b[u], Math.max(a[u], mean[u]));
    const p = via[u]; a[p] = Math.min(a[p], a[u]); b[p] = Math.max(b[p], b[u]);
  }
  return angle;
}
