"""StationAPI の data ディレクトリから振り返り用の駅番号表を生成します。"""

import csv
import json
import sys
from collections import defaultdict
from pathlib import Path


def rows_by_id(path, key):
    rows = {}
    with path.open(encoding="utf-8-sig", newline="") as source:
        for row in csv.DictReader(source):
            code = int(row[key])
            if code in rows:
                raise ValueError(f"{path} で {key} {code} が重複しています")
            rows[code] = row
    return rows


def numbering(station, line):
    # StationAPI の get_line_symbols は、記号と形の両方がある列だけを返す。
    slots = range(1, 5)
    symbols = {
        line[f"line_symbol{i}"].strip()
        for i in slots
        if line[f"line_symbol{i}"].strip() and line[f"line_symbol{i}_shape"].strip()
    }
    # get_station_numbers と同じ列同士を組み合わせ、useRideRecorder と同じ順で選ぶ。
    for i in slots:
        number = station[f"station_number{i}"].strip()
        symbol = line[f"line_symbol{i}"].strip()
        if not number or (symbols and symbol not in symbols):
            continue
        shape = line[f"line_symbol{i}_shape"].strip()
        return symbol, shape, f"{symbol}-{number}" if symbol else number
    return None


def generate(data):
    lines = rows_by_id(data / "2!lines.csv", "line_cd")
    stations = rows_by_id(data / "3!stations.csv", "station_cd")
    groups = defaultdict(lambda: defaultdict(dict))
    for station_id, station in stations.items():
        line_id = int(station["line_cd"])
        match = numbering(station, lines[line_id])
        if match:
            symbol, shape, number = match
            groups[line_id][symbol, shape][station_id] = number
    if not groups:
        raise ValueError("駅番号が1件もありません")

    # 同じ記号と形は路線内でまとめ、差分を路線ごとに確認できるようにする。
    result = []
    for line_id in sorted(groups):
        entries = [
            {"lineSymbol": symbol, "lineSymbolShape": shape, "numbers": numbers}
            for (symbol, shape), numbers in groups[line_id].items()
        ]
        result.append(f'  "{line_id}": {json.dumps(entries, ensure_ascii=False)}')
    return "{\n" + ",\n".join(result) + "\n}\n"


if __name__ == "__main__":
    if len(sys.argv) != 2:
        sys.exit(f"Usage: python3 {sys.argv[0]} ../StationAPI/data")
    output = Path(__file__).resolve().parents[1] / "assets/ride-station-numbers.json"
    output.write_text(generate(Path(sys.argv[1])), encoding="utf-8")
