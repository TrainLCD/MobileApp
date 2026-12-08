"""Prepare causal 10 Hz TrainTrack motion and independent arrival labels for replay."""
import argparse
import csv
import json
from itertools import groupby
from pathlib import Path

import numpy as np


def read_vectors(path, start, end):
    with path.open() as stream:
        reader = csv.reader(stream)
        header = next(reader)
        indices = [header.index(key) for key in ('seconds_from_journey_start', 'x', 'y', 'z')]
        rows = []
        for row in reader:
            time = float(row[indices[0]])
            if time > end:
                break
            if time >= start:
                rows.append([time, *(float(row[i]) for i in indices[1:])])
    return np.asarray(rows).reshape(-1, 4)


def downsample(rows):
    if not len(rows):
        return rows
    return rows[np.r_[True, np.diff(np.floor(rows[:, 0] * 10)) > 0]]


def prepare_trip(directory, labels):
    legs = []
    for departure, arrival in zip(labels[::2], labels[1::2], strict=True):
        assert (departure['type'], arrival['type']) == ('departure', 'arrival')
        legs.append([float(row['seconds_from_journey_start']) for row in (departure, arrival)])
    start, end = legs[0][0] - 20, legs[-1][1] + 20
    acc, gravity, gyro, field = [
        read_vectors(directory / f'{name}.csv', start, end)
        for name in ('Accelerometer', 'Gravity', 'Gyroscope', 'Magnetometer')
    ]
    acc, field = downsample(acc), downsample(field)
    if not all(len(rows) for rows in (acc, gravity, gyro, field)):
        return None
    times = acc[:, 0]
    # Match each acceleration with the latest gravity and gyro readings available then.
    g = gravity[:, 0].searchsorted(times, 'right') - 1
    r = gyro[:, 0].searchsorted(times, 'right') - 1
    valid = (g >= 0) & (r >= 0) & (times-gravity[g, 0] <= 0.05) & (times-gyro[r, 0] <= 0.05)
    samples = np.column_stack((acc, gravity[g, 1:], np.rad2deg(np.linalg.norm(gyro[r, 1:], axis=1))))
    magnitudes = np.column_stack((field[:, 0], np.linalg.norm(field[:, 1:], axis=1)))
    return dict(id=labels[0]['trip'], journey=labels[0]['journey'], legs=legs,
                samples=samples[valid].tolist(), field=magnitudes.tolist())


def magnetic_trips(roots):
    directories = sorted({path.parent for root in roots for path in root.rglob('Magnetometer.csv')})
    if not directories:
        raise ValueError('No TrainTrack magnetometer recordings found')
    for directory in directories:
        with (directory / 'Labels.csv').open() as stream:
            for _, group in groupby(csv.DictReader(stream), key=lambda row: row['trip']):
                labels = list(group)
                if labels[0]['train_type'] == 'metro':
                    record = prepare_trip(directory, labels)
                    if record is not None:
                        yield record


def motion_trips(dataset, holdouts):
    for cohort, id_, journey in json.loads((holdouts / 'records.json').read_text()):
        root = dataset / cohort
        segments = json.loads((root / 'cropped' / id_ / 'segments.json').read_text())
        samples = json.loads((root / 'input.json').read_text())['sets'][id_]['samples']
        legs = [[float(row['start_timestamp']), float(row['end_timestamp'])] for row in segments]
        yield dict(id=id_, journey=journey, legs=legs, samples=samples, field=[])


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('output', type=Path)
    source = parser.add_mutually_exclusive_group(required=True)
    source.add_argument('--recordings', type=Path, nargs='+', help='TrainTrack directories with magnetic data')
    source.add_argument('--motion-cohorts', type=Path, nargs=2, metavar=('DATASET', 'HOLDOUTS'))
    args = parser.parse_args()
    records = magnetic_trips(args.recordings) if args.recordings else motion_trips(*args.motion_cohorts)
    args.output.write_text(json.dumps(list(records), separators=(',', ':'), allow_nan=False))
