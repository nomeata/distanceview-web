// Type-ahead list under a text field (browsers' own <datalist> is unreliable on phones).

/** Lower case, no accents, words separated by single spaces: "Köln Hbf (tief)" -> "koln hbf tief" */
export const plain = s => s.toLowerCase().replace(/ß/g, 'ss').replace(/ø/g, 'o').replace(/ł/g, 'l')
  .normalize('NFD').replace(/\p{M}/gu, '').replace(/[^\p{L}\p{N}]+/gu, ' ').trim();

/** find(text, signal) -> [{name, detail, ...}] or a promise of it; pick(item) is called with the choice. */
export function typeAhead(input, list, { find, pick, wait, note }) {
  let items = [], at = -1, timer = 0, ctl = null, before = '', wantFirst = false;
  const close = () => { clearTimeout(timer); ctl?.abort(); ctl = null; items = []; at = -1; wantFirst = false; list.hidden = true; list.replaceChildren(); input.ariaExpanded = 'false'; input.removeAttribute('aria-activedescendant'); };
  const message = text => { const li = document.createElement('li'); li.textContent = text; li.className = 'note'; list.replaceChildren(li); list.hidden = false; };
  const mark = i => {
    at = i; [...list.children].forEach((li, k) => { li.ariaSelected = String(k === i); if (k === i) li.scrollIntoView({ block: 'nearest' }); });
    if (i >= 0) input.setAttribute('aria-activedescendant', `${list.id}-${i}`); else input.removeAttribute('aria-activedescendant');
  };
  const choose = item => { close(); before = input.value = item.name; input.blur(); pick(item); };
  async function search() {
    ctl?.abort(); const mine = ctl = new AbortController(), text = input.value.trim();
    if (!text) return close();
    let found;
    try { found = await find(text, mine.signal); } catch (e) { if (mine === ctl) { items = []; message(note()); } return; }
    if (mine !== ctl) return; // something newer was typed meanwhile
    items = found; at = -1;
    if (wantFirst && items.length) return choose(items[0]);
    if (!items.length) return message(`Nothing found for “${text}”`);
    list.replaceChildren(...items.map((it, i) => {
      const li = document.createElement('li'); li.id = `${list.id}-${i}`; li.role = 'option'; li.ariaSelected = 'false'; li.textContent = it.name;
      if (it.detail) { const s = document.createElement('small'); s.textContent = it.detail; li.append(s); }
      li.onclick = () => choose(it); return li;
    }));
    list.hidden = false; list.scrollTop = 0; input.ariaExpanded = 'true';
  }
  // "input" also fires while a phone keyboard is still composing a word, unlike "change" or key events.
  input.addEventListener('input', () => { clearTimeout(timer); wantFirst = false; items = []; ctl?.abort(); ctl = null; const ms = wait(); ms ? timer = setTimeout(search, ms) : search(); });
  input.addEventListener('focus', () => { before = input.value; input.select(); document.body.classList.add('searching'); });
  input.addEventListener('blur', () => { input.value = before; document.body.classList.remove('searching'); close(); });
  list.addEventListener('mousedown', e => e.preventDefault()); // keep the focus, so that the tap is not lost to "blur"
  input.addEventListener('keydown', e => {
    if (e.isComposing) return;
    if (e.key === 'Enter') { e.preventDefault(); if (items.length) choose(items[Math.max(0, at)]); else { clearTimeout(timer); wantFirst = true; search(); } }
    else if (e.key === 'Escape') input.blur();
    else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { if (items.length) { e.preventDefault(); mark((at + (e.key === 'ArrowDown' ? 1 : at < 0 ? 0 : -1) + items.length) % items.length); } }
  });
}

/** Stations by name: cities first, then names that start with the text, then names containing all its words. */
export function stationFinder(scene) {
  const names = scene.names.map(plain), cityOf = scene.labels.map(([name, i]) => [plain(name), name, i]);
  return text => {
    const q = plain(text), words = q.split(' '), out = [], seen = new Set();
    if (!q) return out;
    const add = (i, name, detail) => { if (!seen.has(i) && out.length < 12) { seen.add(i); out.push({ station: i, name, detail }); } };
    for (const [p, name, i] of cityOf) if (p.startsWith(q) && out.length < 5) add(i, name, scene.names[i] === name ? '' : scene.names[i]);
    for (const test of [i => names[i].startsWith(q), i => words.every(w => (' ' + names[i]).includes(' ' + w)), i => words.every(w => names[i].includes(w))])
      for (const i of scene.rank) { if (out.length >= 12) break; if (test(i)) add(i, scene.names[i]); }
    return out;
  };
}

/** Addresses and places, from Photon (OpenStreetMap data, made for search as you type). */
export async function findPlace(text, signal, [lat, lon]) {
  const m = text.match(/^(-?\d+(?:\.\d+)?)[,\s]+(-?\d+(?:\.\d+)?)$/);
  if (m) return Math.abs(m[1]) < 85 && Math.abs(m[2]) <= 180 ? [{ name: `${m[1]}, ${m[2]}`, at: [+m[1], +m[2]] }] : [];
  if (text.length < 3) return [];
  const r = await fetch(`https://photon.komoot.io/api/?limit=8&lat=${lat.toFixed(2)}&lon=${lon.toFixed(2)}&q=${encodeURIComponent(text)}`, { signal });
  if (!r.ok) throw new Error(r.status);
  const seen = new Set();
  return (await r.json()).features.map(({ properties: p, geometry: g }) => {
    const street = p.street ?? (p.osm_key === 'highway' ? p.name : ''), name = p.name ?? [street, p.housenumber].filter(Boolean).join(' ');
    const detail = [p.name && p.street ? [p.street, p.housenumber].filter(Boolean).join(' ') : '', p.district, p.city, p.state, p.country].filter((x, i, a) => x && x !== name && a.indexOf(x) === i).join(', ');
    return { name, detail, at: [g.coordinates[1], g.coordinates[0]] };
  }).filter(x => x.name && !seen.has(x.name + x.detail) && seen.add(x.name + x.detail));
}
