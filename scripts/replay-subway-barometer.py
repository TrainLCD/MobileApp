"""Offline event replay. Source and schema: https://www.gtfs.jp/niya_net/opendata-subway.html"""

import csv
import io
import sys
import zipfile
from collections import Counter, deque
from itertools import groupby, product


def seconds(value):
    h, m, s = map(float, value.split(":"))
    return 3600 * h + 60 * m + s


def pressure_states(samples, window, limit, *, app_window=False):
    history = deque()
    stopped = False
    for t, p in samples:
        if app_window and history and t - history[-1][0] > 3:
            history.clear()
            stopped = False
        history.append((t, p))
        while len(history) > 1 and history[1][0] <= t - window:
            history.popleft()
        values = [v for stamp, v in history if not app_window or stamp >= t - window]
        if t - history[0][0] >= window:
            span = max(values) - min(values)
            stopped = span <= limit * (1.8 if stopped else 1)
        yield stopped if t - history[0][0] >= window else None


def intervals(times, states):
    # Half-open intervals, last sample has no known duration.
    result = []
    for state, group in groupby(zip(times, states), key=lambda pair: pair[1]):
        start = next(group)[0]
        if result:
            result[-1][1] = start
        result.append([start, times[-1], state])
    return [(a, b) for a, b, s in result if s and b > a]


def score(times, truth, pred):
    stops = intervals(times, truth)
    events = intervals(times, pred)
    # No observed arrival for a stop already underway when recording began.
    start = stops[0][1] if stops and stops[0][0] == times[0] else times[0]
    stops = [(a, b) for a, b in stops if a >= start]
    events = [(a, b) for a, b in events if a >= start]
    m = Counter()
    used = set()
    for s, e in stops:
        m["stops"] += 1
        for i, (a, b) in enumerate(events):
            if i in used or b <= s or a >= e:
                continue
            used.add(i)
            if a < s:
                m["early"] += 1
                m["early_s"] += s - a
            else:
                m["on"] += 1
                m["delay_s"] += a - s
            break
        else:
            m["miss"] += 1
            m["miss_s"] += e - s
    for i, (a, b) in enumerate(events):
        if i not in used:
            if any(s <= a < e for s, e in stops):
                m["repeat"] += 1
            else:
                m["false"] += 1
                m["false_s"] += (
                    b - a - sum(max(0, min(b, e) - max(a, s)) for s, e in stops)
                )
    # Includes early triggers and late release, even across the initial departure.
    for a, b in intervals(times, pred):
        a = max(a, start)
        if b > a:
            m["running_s"] += (
                b - a - sum(max(0, min(b, e) - max(a, s)) for s, e in stops)
            )
    return m


def load(path):
    records = []
    with zipfile.ZipFile(path) as z:
        for name in sorted(z.namelist()):
            if name.startswith("__MACOSX") or not name.endswith(".csv"):
                continue
            rows = list(csv.DictReader(io.StringIO(z.read(name).decode("cp932"))))
            times = [seconds(r["時刻"]) for r in rows]
            assert all(b > a for a, b in zip(times, times[1:]))
            assert all(
                r["停車(正解)"] in ("停車", "走行")
                and r["停車(判定)"] in ("停車中", "走行中")
                for r in rows
            )
            records.append(
                (
                    name.split("/")[0],
                    times,
                    [r["停車(正解)"] == "停車" for r in rows],
                    list(zip(times, (float(r["気圧"]) for r in rows))),
                )
            )
    return records


def main():
    records = load(sys.argv[1])
    training = {"Chiyoda1", "Marunouchi1"}

    def loss(params):
        errors = 0
        for ride, t, y, p in records:
            if ride in training:
                m = score(t, y, list(pressure_states(p, *params)))
                errors += sum(m[k] for k in ("miss", "false", "early", "repeat"))
        return errors

    params = min(product((6, 9, 12, 15), (0.04, 0.06, 0.08, 0.10, 0.12)), key=loss)
    print("window_s, range_hPa", params)
    keys = "stops miss miss_s early early_s false false_s on delay_s repeat running_s".split()
    print("ride method", *keys)
    for ride in sorted({r[0] for r in records} - training):
        total = Counter()
        starts = Counter()
        for group, times, truth, samples in records:
            if group != ride:
                continue
            total.update(score(times, truth, list(pressure_states(samples, *params))))
            states = list(pressure_states(samples, *params, app_window=True))
            starts.update(
                states[i] for i in range(1, len(times)) if truth[i] and not truth[i - 1]
            )
        print(ride, "prototype", *(round(total[k], 1) for k in keys))
        print(
            ride,
            "app window at arrival: stable, variable, warming",
            starts[True],
            starts[False],
            starts[None],
        )


if __name__ == "__main__":
    main()
