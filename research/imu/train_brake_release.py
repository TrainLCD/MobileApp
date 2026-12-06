"""Train the auxiliary brake-release forest from the prepared TrainTrack cohorts."""
import argparse
import json
from pathlib import Path

import numpy as np
from sklearn.ensemble import ExtraTreesClassifier

# Preserve the training order and restrict inputs to the public cohorts.
COHORTS = [
    'magnetic-stop-validation', 'recovery-diagnostic-validation',
    'recovery-validation', 'restart-validation', 'stop-release-validation',
    'handoff-2026-11-28/public-eval',
]


def feature_rows(samples):
    data = np.asarray([row[:8] for row in samples], dtype=float)
    acceleration = data[:, 1:4]
    gravity = data[:, 4:7]
    up = gravity / np.maximum(np.linalg.norm(gravity, axis=1)[:, None], 1e-6)
    vertical = (acceleration * up).sum(axis=1)
    horizontal = acceleration - up * vertical[:, None]
    signals = np.column_stack((vertical, np.linalg.norm(horizontal, axis=1),
                               data[:, 7], np.linalg.norm(acceleration, axis=1)))
    rows, times = [], []
    for i in range(160, len(data), 5):
        features = []
        for far, near in [(10, 0), (30, 0), (80, 30), (160, 80)]:
            window = np.nan_to_num(signals[i-far:i-near])
            features.extend([*np.mean(np.abs(window), axis=0), *np.std(window, axis=0),
                             *np.mean(np.abs(np.diff(window, axis=0)), axis=0),
                             np.linalg.norm(horizontal[i-far:i-near].mean(axis=0))])
        times.append(data[i-1, 0])
        rows.append(features)
    return np.asarray(times), np.asarray(rows)


def training_records(root):
    seen = set()
    for cohort in COHORTS:
        directory = root / cohort
        for recording, data in json.loads((directory / 'input.json').read_text())['sets'].items():
            if recording in seen:
                continue
            seen.add(recording)
            legs = json.loads((directory / 'cropped' / recording / 'segments.json').read_text())
            journey, = {str(leg['journey_id']) for leg in legs}
            times, features = feature_rows(data['samples'])
            if not len(times):
                continue
            labels = np.full(len(times), -1)
            for i, leg in enumerate(legs):
                dep, arr = float(leg['start_timestamp']), float(leg['end_timestamp'])
                next_dep = float(legs[i+1]['start_timestamp']) if i+1 < len(legs) else arr+7
                labels[(times >= dep+6) & (times < arr-4)] = 0
                labels[(times >= arr+1) & (times < min(next_dep-1, arr+10))] = 1
            yield directory.relative_to(root).as_posix(), recording, journey, features[labels >= 0], labels[labels >= 0]


def train(records, output):
    rows = [record[3] for record in records]
    targets = [record[4] for record in records]
    forest = ExtraTreesClassifier(n_estimators=80, class_weight='balanced', min_samples_leaf=8,
                                  max_depth=12, random_state=227, n_jobs=2)
    forest.fit(np.concatenate(rows), np.concatenate(targets))
    trees = []
    for estimator in forest.estimators_:
        tree = estimator.tree_
        nodes = []
        for i, left in enumerate(tree.children_left):
            if left < 0:
                weights = tree.value[i, 0]
                nodes.append([float(weights[1] / weights.sum())])
            else:
                assert left == i+1
                nodes.append([int(tree.feature[i]), float(tree.threshold[i]), int(tree.children_right[i])])
        trees.append(nodes)
    output.write_text(json.dumps({'trees': trees}, separators=(',', ':')) + '\n')


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('root', type=Path)
    parser.add_argument('output', type=Path)
    parser.add_argument('--holdout-dir', type=Path, help='Also export a separate forest excluding each journey')
    args = parser.parse_args()
    records = list(training_records(args.root))
    train(records, args.output)
    if args.holdout_dir:
        args.holdout_dir.mkdir(parents=True, exist_ok=True)
        for journey in sorted({r[2] for r in records}):
            train([r for r in records if r[2] != journey], args.holdout_dir / f'{journey}.json')
        cases = [r[:3] for r in records]
        (args.holdout_dir / 'records.json').write_text(json.dumps(cases))
