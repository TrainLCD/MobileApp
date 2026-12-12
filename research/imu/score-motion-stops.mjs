// Replay a compiled production detector. The labelled intervals are used only for scoring.
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join, resolve } from 'node:path';

const [compiled, recordings, holdouts, etaArg] = process.argv.slice(2);
const etaSeconds = etaArg == null ? null : Number(etaArg);
if (etaSeconds != null && (!Number.isFinite(etaSeconds) || etaSeconds <= 0))
  throw new Error('Expected a positive ETA in seconds');
const read = (file) => JSON.parse(readFileSync(file, 'utf8'));
const require = createRequire(resolve(compiled));
const { ImuStopTrial } = require(resolve(compiled));
const { hasReachedImuArrivalTime, MAX_GAP_SECONDS } = require('./imuShadow.js');
const forest = require('../../assets/imu/brake-release-forest.json');
const fullForest = forest.trees;
const trainedJourneys = new Set(
  read(join(holdouts, 'records.json')).map((row) => row[2])
);

function detect({ samples, field }) {
  const trial = new ImuStopTrial();
  // Only sensor transitions set the leg clock. Labels stay in the scorer.
  let departureMs = null;
  let previousMs = null;
  if (etaSeconds != null)
    trial.guidanceLeg = {
      distanceM: null,
      etaSeconds,
      getDepartureSensorMs: () => departureMs,
    };
  const stops = [];
  let previous = 'waiting';
  let index = 0;
  for (const [t, x, y, z, gx, gy, gz, rotationDegPerSecond] of samples) {
    while (index < field.length && field[index][0] <= t) {
      const [seconds, magnitude] = field[index++];
      trial.addField(seconds * 1000, magnitude);
    }
    const timeMs = t * 1000;
    if (
      etaSeconds != null &&
      previousMs != null &&
      timeMs - previousMs > MAX_GAP_SECONDS * 1000
    ) {
      departureMs = null;
    }
    previousMs = timeMs;
    const observation = trial.step(
      {
        timeMs,
        acceleration: { x, y, z },
        accelerationIncludingGravity: { x: x + gx, y: y + gy, z: z + gz },
        rotationDegPerSecond,
      },
      field.length > 0
    );
    if (!observation) continue;
    const phase = observation.guardedRestart;
    if (etaSeconds != null && phase === 'running')
      departureMs ??=
        observation.accelerationStartMs ??
        observation.vibrationStartMs ??
        timeMs;
    if (phase === 'waiting') departureMs = null;
    if (phase === 'stop' && previous !== phase) {
      stops.push(t);
      if (
        etaSeconds != null &&
        departureMs != null &&
        hasReachedImuArrivalTime(etaSeconds, (timeMs - departureMs) / 1000)
      ) {
        trial.markArrivalApplied();
        departureMs = null;
      }
    }
    previous = phase;
  }
  return stops;
}

const counts = () => ({
  scored: 0,
  noMotionAtArrival: 0,
  missed: 0,
  early: 0,
  duplicate: 0,
  withinFiveSeconds: 0,
  atOrAfterArrival: 0,
});
const total = counts();
for (const record of read(recordings)) {
  forest.trees = trainedJourneys.has(record.journey)
    ? read(join(holdouts, record.journey + '.json')).trees
    : fullForest;
  const events = detect(record);
  const result = counts();
  const missedLegs = [];
  for (const [i, [departure, arrival]] of record.legs.entries()) {
    if (!record.samples.some(([t]) => Math.abs(t - arrival) <= 0.5)) {
      result.noMotionAtArrival++;
      continue;
    }
    const end = Math.min(
      record.legs[i + 1]?.[0] ?? arrival + 15,
      record.samples.at(-1)[0]
    );
    // A stop exactly at the next departure belongs to the next leg.
    const during = events.filter(
      (t) =>
        t >= departure &&
        t <= end &&
        t < (record.legs[i + 1]?.[0] ?? Number.POSITIVE_INFINITY)
    );
    const matched = during.filter((t) => t >= arrival - 5);
    result.scored++;
    if (matched.length === 0) missedLegs.push(i + 1);
    result.early += during.length - matched.length;
    result.duplicate += Math.max(0, matched.length - 1);
    result.atOrAfterArrival += Number(matched.some((t) => t >= arrival));
    result.withinFiveSeconds += Number(matched.some((t) => t <= arrival + 5));
  }
  result.missed = missedLegs.length;
  for (const key of Object.keys(total)) total[key] += result[key];
  console.log(JSON.stringify({ recording: record.id, missedLegs, ...result }));
}
console.log(JSON.stringify({ total }));
