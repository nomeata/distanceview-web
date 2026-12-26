#!/usr/bin/env python3
"""Merge many national GTFS feeds into one weekday of European trains, same output as build-trains.py.

usage: build-europe.py YYYYMMDD out.json feed.zip [feed.zip ...]     (feeds may also be directories)

- keeps rail routes only, and only trains that run at least MIN_KM from end to end (no S-Bahn)
- leaves out stations that mostly live off those shorter trains: they would look far too remote
- all times are converted to Central European Time
- a feed that does not cover the date contributes its best nearby day of the same weekday
- stations of different feeds that are the same place are merged
"""
import csv, datetime, io, json, math, os, re, sys, unicodedata, zipfile
from collections import Counter, defaultdict
from concurrent.futures import ProcessPoolExecutor
from zoneinfo import ZoneInfo

MIN_KM = 60
BBOX = (35.0, 70.5, -10.5, 32.5)
iso = lambda d: datetime.date(int(d[:4]), int(d[4:6]), int(d[6:]))
DAYS = "monday tuesday wednesday thursday friday saturday sunday".split()


def km(a, b):
    p = math.pi / 180
    return 12742 * math.asin(math.sqrt(math.sin((b[0] - a[0]) * p / 2) ** 2 +
           math.cos(a[0] * p) * math.cos(b[0] * p) * math.sin((b[1] - a[1]) * p / 2) ** 2))


class Feed:
    def __init__(self, path):
        self.dir, self.zip = path, None if os.path.isdir(path) else zipfile.ZipFile(path)

    def rows(self, name, cols):
        """Yield tuples of the wanted columns ('' where missing)."""
        try:
            f = open(f"{self.dir}/{name}.txt", "rb") if not self.zip else self.zip.open(f"{name}.txt")
        except (KeyError, FileNotFoundError):
            return
        r = csv.reader(io.TextIOWrapper(f, encoding="utf-8-sig", newline="", errors="replace"))
        head = [h.strip() for h in next(r, [])]
        at = [head.index(c) if c in head else -1 for c in cols]
        for row in r:
            yield [row[i] if 0 <= i < len(row) else "" for i in at]


def mins(t):
    h, m, *_ = t.split(":")
    return int(h) * 60 + int(m)


def read(job):
    path, date = job
    f, want = Feed(path), iso(date)
    dow = want.weekday()
    rail = {r for r, t in f.rows("routes", ["route_id", "route_type"])
            if t == "2" or t.isdigit() and 100 <= int(t) <= 117 and int(t) not in (104,)}
    trips, count = {}, Counter()
    for r, s, t in f.rows("trips", ["route_id", "service_id", "trip_id"]):
        if r in rail:
            trips[t] = s
            count[s] += 1
    span = [want + datetime.timedelta(7 * k) for k in range(-6, 7)]
    runs = {d: set() for d in span}
    for s, a, b, on in f.rows("calendar", ["service_id", "start_date", "end_date", DAYS[dow]]):
        if s in count and on == "1":
            a, b = iso(a), iso(b)
            for d in span:
                if a <= d <= b:
                    runs[d].add(s)
    for s, d, e in f.rows("calendar_dates", ["service_id", "date", "exception_type"]):
        if s in count and (d := iso(d)) in runs:
            (runs[d].add if e == "1" else runs[d].discard)(s)
    n = {d: sum(count[s] for s in runs[d]) for d in span}
    top = max(n.values())
    # the wanted day unless the feed is (nearly) empty there; else the closest day that is well filled
    use = min((d for d in span if n[d] >= .7 * top), key=lambda d: abs((d - want).days))
    trips = {t for t, s in trips.items() if s in runs[use]}

    stops = {i: (p or i, name, lat, lon) for i, p, name, lat, lon in
             f.rows("stops", ["stop_id", "parent_station", "stop_name", "stop_lat", "stop_lon"])}
    zone = next((z for z, in f.rows("agency", ["agency_timezone"]) if z), "Europe/Berlin")
    noon = datetime.datetime(use.year, use.month, use.day, 12)
    shift = int((noon.replace(tzinfo=ZoneInfo("Europe/Berlin")).utcoffset() - noon.replace(tzinfo=ZoneInfo(zone)).utcoffset()).total_seconds() // 60)

    seqs = defaultdict(list)
    for t, a, d, s, q in f.rows("stop_times", ["trip_id", "arrival_time", "departure_time", "stop_id", "stop_sequence"]):
        if t in trips and (a or d):
            seqs[t].append((int(q), s, mins(a or d) + shift, mins(d or a) + shift))
    places, out, calls, kept = {}, [], Counter(), Counter()
    for s in seqs.values():
        s.sort()
        line = []
        for _, i, a, d in s:
            if i not in stops:
                continue
            p, name, lat, lon = stops[i]
            if p not in places:
                _, n2, la, lo = stops.get(p, stops[i])
                try:
                    places[p] = (n2 or name, float(la or lat), float(lo or lon))
                except ValueError:
                    continue
            la, lo = places[p][1:]
            if BBOX[0] < la < BBOX[1] and BBOX[2] < lo < BBOX[3] and not (line and line[-1][0] == p):
                line.append((p, a, max(a, d)))
        if len(line) < 2 or any(b[1] < a[2] for a, b in zip(line, line[1:])):
            continue
        calls.update({x[0] for x in line})
        ends = [places[x[0]][1:] for x in line]
        if max(km(ends[0], e) for e in ends) >= MIN_KM:
            out.append(line)
            kept.update({x[0] for x in line})
    out = [[x for x in l if 3 * kept[x[0]] >= calls[x[0]]] for l in out]
    out = [l for l in out if len(l) > 1]
    used = {x[0] for l in out for x in l}
    return path, use, zone, {p: v for p, v in places.items() if p in used}, out


def norm(s):
    s = unicodedata.normalize("NFKD", s.lower())
    s = "".join(c for c in s if not unicodedata.combining(c))
    return re.sub(r"\b(hbf|hauptbahnhof|bahnhof|bf|gare( de)?|station|centraal|hl\.? ?n\.?|st)\b|[^\w]", "", s)


def main():
    date, out, feeds = sys.argv[1], sys.argv[2], sys.argv[3:]
    stations, patterns, trips = [], {}, set()
    cells = defaultdict(list)
    with ProcessPoolExecutor(4) as ex:
        for path, use, zone, places, lines in ex.map(read, [(f, date) for f in feeds]):
            index = {}
            for p, (name, la, lo) in places.items():
                cy, cx = int(la * 100), int(lo * 100)
                best, bd = None, 9
                for y in range(cy - 1, cy + 2):
                    for x in range(cx - 1, cx + 2):
                        for i in cells[y, x]:
                            d = km((la, lo), stations[i][1:])
                            if d < bd and (d < .2 or d < .8 and norm(name) == norm(stations[i][0])):
                                best, bd = i, d
                if best is None:
                    best = len(stations)
                    stations.append([name.strip().title() if name.isupper() and len(name) > 4 else name.strip(), round(la, 4), round(lo, 4)])
                    cells[cy, cx].append(best)
                index[p] = best
            before = len(trips)
            for l in lines:
                l = [(index[p], a, d) for p, a, d in l]
                l = [x for i, x in enumerate(l) if not i or x[0] != l[i - 1][0]]
                if len(l) < 2:
                    continue
                pat = patterns.setdefault(tuple(x[0] for x in l), len(patterns))
                t = [pat, l[0][2]]
                for a, b in zip(l, l[1:]):
                    t += [b[1] - a[2], b[2] - b[1]]
                trips.add(tuple(t))
            print(f"{os.path.basename(path):62} {use} {zone:18} {len(places):5} stations {len(trips) - before:6} trains", flush=True)
    trips = sorted(trips)
    json.dump({"date": date, "stations": stations, "patterns": list(patterns), "trips": trips},
              open(out, "w"), ensure_ascii=False, separators=(",", ":"))
    print(len(stations), "stations", len(patterns), "patterns", len(trips), "trains",
          sum((len(t) - 2) // 2 for t in trips), "connections")


main()
