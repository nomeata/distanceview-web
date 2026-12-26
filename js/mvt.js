// Minimal Mapbox Vector Tile decoder: bytes -> {layer: {extent, features: [{type, tags, rings}]}}
const utf8 = new TextDecoder();

class Reader {
  constructor(buf, pos = 0, end = buf.length) { this.b = buf; this.p = pos; this.end = end; }
  varint() {
    let r = 0, m = 1, c;
    do { c = this.b[this.p++]; r += (c & 127) * m; m *= 128; } while (c & 128);
    return r;
  }
  sub() { const n = this.varint(), r = new Reader(this.b, this.p, this.p + n); this.p += n; return r; }
  string() { const n = this.varint(), s = utf8.decode(this.b.subarray(this.p, this.p + n)); this.p += n; return s; }
  skip(wire) {
    if (wire === 0) this.varint();
    else if (wire === 1) this.p += 8;
    else if (wire === 2) this.p += this.varint();
    else this.p += 4;
  }
  each(f) {
    while (this.p < this.end) {
      const k = this.varint(), before = this.p;
      f(k >> 3, this);
      if (this.p === before) this.skip(k & 7);
    }
  }
}

const zigzag = n => (n % 2 ? -(n + 1) / 2 : n / 2);

function readValue(r) {
  let v = null;
  const dv = new DataView(r.b.buffer, r.b.byteOffset);
  r.each((f, r) => {
    if (f === 1) v = r.string();
    else if (f === 2) { v = dv.getFloat32(r.p, true); r.p += 4; }
    else if (f === 3) { v = dv.getFloat64(r.p, true); r.p += 8; }
    else if (f === 4 || f === 5) v = r.varint();
    else if (f === 6) v = zigzag(r.varint());
    else if (f === 7) v = !!r.varint();
  });
  return v;
}

function readGeometry(r) {
  const rings = [];
  let x = 0, y = 0, cur = null;
  while (r.p < r.end) {
    const c = r.varint(), id = c & 7;
    if (id === 7) { cur.push([...cur[0]]); continue; }
    for (let n = c >> 3; n > 0; n--) {
      x += zigzag(r.varint()); y += zigzag(r.varint());
      if (id === 1) rings.push(cur = []);
      cur.push([x, y]);
    }
  }
  return rings;
}

export function decodeTile(bytes) {
  const layers = {};
  new Reader(bytes).each((f, r) => {
    if (f !== 3) return;
    let name = '', extent = 4096;
    const keys = [], values = [], raw = [];
    r.sub().each((f, r) => {
      if (f === 1) name = r.string();
      else if (f === 2) raw.push(r.sub());
      else if (f === 3) keys.push(r.string());
      else if (f === 4) values.push(readValue(r.sub()));
      else if (f === 5) extent = r.varint();
    });
    const features = raw.map(fr => {
      const tags = {}; let type = 0, rings = [];
      fr.each((f, r) => {
        if (f === 2) { const s = r.sub(); while (s.p < s.end) { const k = keys[s.varint()]; tags[k] = values[s.varint()]; } }
        else if (f === 3) type = r.varint();
        else if (f === 4) rings = readGeometry(r.sub());
      });
      return { type, tags, rings };
    });
    layers[name] = { extent, features };
  });
  return layers;
}
