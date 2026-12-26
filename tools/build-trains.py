#!/usr/bin/env python3
"""Compress one weekday of the gtfs.de rail feeds into a small JSON for the browser.

usage: build-trains.py YYYYMMDD out.json feed_dir [feed_dir ...]

out = {date, stations:[[name,lat,lon]...], patterns:[[stationIdx...],...],
       trips:[[pattern, dep0, (run, dwell)...]...]}  times in minutes.
A trip's numbers after dep0 alternate: ride to next stop, dwell there.
"""
import csv, datetime, json, sys
from collections import Counter, defaultdict

date, out, feeds = sys.argv[1], sys.argv[2], sys.argv[3:]
dow = datetime.datetime.strptime(date, "%Y%m%d").strftime("%A").lower()
BBOX = (47.2, 55.1, 5.8, 15.1)
rd = lambda d, f: csv.DictReader(open(f"{d}/{f}.txt", encoding="utf-8-sig", newline=""))
mins = lambda t: int(t[:-6]) * 60 + int(t[-5:-3])

stations, index, patterns, trips = [], {}, {}, set()
for d in feeds:
    active = {r["service_id"] for r in rd(d, "calendar")
              if r[dow] == "1" and r["start_date"] <= date <= r["end_date"]}
    for r in rd(d, "calendar_dates"):
        if r["date"] == date:
            (active.add if r["exception_type"] == "1" else active.discard)(r["service_id"])
    run = {r["trip_id"] for r in rd(d, "trips") if r["service_id"] in active}
    stops = {r["stop_id"]: r for r in rd(d, "stops")}
    # Some stations are called just "Hauptbahnhof"; their platforms often say which one.
    names = defaultdict(Counter)
    for r in stops.values():
        names[r["parent_station"] or r["stop_id"]][r["stop_name"]] += 1

    def station(sid):
        s = stops[sid]
        key = s["parent_station"] or sid
        if key not in index:
            s = stops.get(key, s)
            la, lo = float(s["stop_lat"]), float(s["stop_lon"])
            ok = BBOX[0] < la < BBOX[1] and BBOX[2] < lo < BBOX[3]
            index[key] = len(stations) if ok else None
            if ok:
                name = s["stop_name"]
                if name.startswith("Hauptbahnhof") and "," not in name:
                    name = next((n for n, _ in names[key].most_common() if not n.startswith("Hauptbahnhof")), name)
                stations.append([name, round(la, 4), round(lo, 4)])
        return index[key]

    seqs = defaultdict(list)
    for r in rd(d, "stop_times"):
        if r["trip_id"] in run:
            seqs[r["trip_id"]].append((int(r["stop_sequence"]), r["stop_id"],
                                       mins(r["arrival_time"]), mins(r["departure_time"])))
    for s in seqs.values():
        s = [(station(x[1]), x[2], x[3]) for x in sorted(s)]
        s = [x for x in s if x[0] is not None]
        if len(s) < 2:
            continue
        pat = patterns.setdefault(tuple(x[0] for x in s), len(patterns))
        t = [pat, s[0][2]]
        for a, b in zip(s, s[1:]):
            t += [b[1] - a[2], b[2] - b[1]]
        trips.add(tuple(t))

trips = sorted(trips, key=lambda t: (t[0], t[1]))
json.dump({"date": date, "stations": stations, "patterns": list(patterns), "trips": trips},
          open(out, "w"), ensure_ascii=False, separators=(",", ":"))
print(len(stations), "stations", len(patterns), "patterns", len(trips), "trips",
      sum((len(t) - 2) // 2 for t in trips), "connections")
