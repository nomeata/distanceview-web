#!/usr/bin/env python3
"""Bundle tiles into data/tiles.json for places where the page may not fetch from outside.
usage: snapshot-tiles.py out.json lat lon"""
import base64, gzip, json, math, sys, urllib.request
from concurrent.futures import ThreadPoolExecutor
out, lat, lon = sys.argv[1], float(sys.argv[2]), float(sys.argv[3])
def get(u):
    r = urllib.request.urlopen(urllib.request.Request(u, headers={"User-Agent": "distanceview-web/0.1"}), timeout=30).read()
    return gzip.decompress(r) if r[:2] == b"\x1f\x8b" else r
T = json.loads(get("https://tiles.openfreemap.org/planet"))["tiles"][0]
def xy(la, lo, z):
    n = 2 ** z
    return (lo + 180) / 360 * n, (1 - math.asinh(math.tan(math.radians(la))) / math.pi) / 2 * n
def slim(b):
    """Small-scale tiles: keep only the layers that the train maps draw."""
    out, p = b"", 0
    def varint(p):
        n = k = 0
        while True:
            c = b[p]; p += 1; n |= (c & 127) << k; k += 7
            if c < 128: return n, p
    while p < len(b):
        start = p
        _, p = varint(p)                     # tag of a layer message
        n, p = varint(p)
        _, q = varint(p)                     # its first field is the name (or version)
        name = b[p:p + 40]
        if any(bytes([len(k)]) + k in name for k in (b"water", b"boundary", b"place", b"landcover", b"waterway")):
            out += b[start:p + n]
        p += n
    return out
jobs = []
x, y = xy(lat, lon, 14)
jobs += [(14, i, j) for i in range(int(x - 1.5), int(x + 1.5) + 1) for j in range(int(y - 1.5), int(y + 1.5) + 1)]
a, b = xy(55.2, 5.5, 6), xy(47.05, 15.45, 6)
jobs += [(6, i, j) for i in range(int(a[0]), int(b[0]) + 1) for j in range(int(a[1]), int(b[1]) + 1)]
a, b = xy(70.6, -10.6, 5), xy(34.9, 32.6, 5)
jobs += [(5, i, j) for i in range(int(a[0]), int(b[0]) + 1) for j in range(int(a[1]), int(b[1]) + 1)]
with ThreadPoolExecutor(4) as ex:
    tiles = list(ex.map(lambda t: get(T.replace("{z}", str(t[0])).replace("{x}", str(t[1])).replace("{y}", str(t[2]))), jobs))
tiles = [slim(d) if j[0] < 14 else d for j, d in zip(jobs, tiles)]
json.dump({"%d/%d/%d" % t: base64.b64encode(d).decode() for t, d in zip(jobs, tiles)}, open(out, "w"))
print(len(jobs), "tiles", sum(map(len, tiles)), "bytes")
