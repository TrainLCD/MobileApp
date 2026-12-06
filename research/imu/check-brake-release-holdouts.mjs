// Replay the shipped classifiers with each recording's journey excluded from training.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join, resolve } from 'node:path';

const [compiled, dataset, holdouts] = process.argv.slice(2);
const require = createRequire(resolve(compiled));
const { ImuStopTrial } = require(resolve(compiled));
const model = require('../../assets/imu/brake-release-forest.json');
const read = (file) => JSON.parse(readFileSync(file, 'utf8'));
const cases = read(join(holdouts, 'records.json'));
let sections = 0;
let moving = 0;
for (const [cohort, id, journey] of cases) {
  const dir = join(dataset, cohort);
  const legs = read(join(dir, 'cropped', id, 'segments.json'));
  const { samples } = read(join(dir, 'input.json')).sets[id];
  model.trees = read(join(holdouts, `${journey}.json`)).trees;
  const runs = [false, true].map((useAuxiliary) => {
    const trial = new ImuStopTrial();
    if (useAuxiliary)
      trial.guidanceLeg = { distanceM: null, etaSeconds: 91.29 };
    let departure = null;
    let previousPhase;
    const updates = [];
    for (const [t, x, y, z, gx, gy, gz, rotationDegPerSecond] of samples) {
      const phase = trial.step({
        timeMs: t * 1000,
        acceleration: { x, y, z },
        accelerationIncludingGravity: { x: x + gx, y: y + gy, z: z + gz },
        rotationDegPerSecond,
      })?.guardedRestart;
      if (!phase || phase === previousPhase) continue;
      previousPhase = phase;
      if (phase === 'running') departure ??= t;
      if (
        phase === 'stop' &&
        departure != null &&
        t - departure >= 91.29 * 0.6
      ) {
        updates.push(t);
        departure = null;
      }
    }
    return updates;
  });
  // Include all eligible transitions, even after the last scheduled stop.
  assert.deepEqual(runs[1], runs[0], id);
  const applied = runs[1].slice(0, legs.length);
  const duringTravel = applied.filter((t) =>
    legs.some(
      (leg) => t >= Number(leg.start_timestamp) && t < Number(leg.end_timestamp)
    )
  ).length;
  sections += legs.length;
  moving += duringTravel;
  console.log(JSON.stringify({ id, journey, updates: runs[1], duringTravel }));
}
console.log({ recordings: cases.length, sections, moving });
