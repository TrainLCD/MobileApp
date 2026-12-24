// Score only uninterrupted, visible periods against effective, named marks.
// Never infer a label from a display, a correction or the detector under test.
import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { diagnose } from '../../scripts/diagnose-thq-ride.mjs';
import { scoringLabels } from '../../utils/imu-replay/curated-recording.cjs';
import { fetchWaveforms, replayWaveforms } from './replay-thq-waveform.mjs';

function splitObservations(rows) {
  const sections = [];
  let previous;
  let route;
  let manual = false;
  for (const row of rows) {
    if (previous?.rideId !== row.rideId) manual = false;
    // The producer sends the station list once per revision. A sequence
    // gap ends display coverage but does not invalidate that list.
    if (
      previous?.rideId !== row.rideId ||
      previous?.routeRevision !== row.routeRevision ||
      row.rideId == null ||
      row.routeRevision == null
    )
      route = undefined;
    if (
      !previous ||
      previous.sequence + 1 !== row.sequence ||
      [
        'rideId',
        'routeRevision',
        'selectedLineId',
        'selectedTrainGroupId',
        'selectedTrainTypeId',
        'direction',
        'boundId',
        'imuEnabled',
        'magneticPreference',
        'autoMode',
      ].some((k) => row[k] !== previous[k]) ||
      previous.kind === 'manual_correction'
    ) {
      sections.push({ manual, route, events: [] });
    }
    const section = sections.at(-1);
    if (row.kind === 'route') {
      route = row;
      section.route = route;
    }
    section.events.push(row);
    if (row.kind === 'manual_correction') manual = true;
    previous = row;
  }
  return sections;
}

function intervals(events) {
  const displays = [];
  let active;
  let period = 0;
  for (const e of events) {
    if (e.kind === 'display_end') {
      if (active) active.end = e.ms;
      active = null;
    } else if (e.kind === 'display') {
      if (active && e.reason === 'change') active.end = e.ms;
      else period++;
      active = { ...e, period, end: e.ms };
      displays.push(active);
    } else if (active) active.end = e.ms;
  }
  // Ignore transient commits replaced in the same millisecond.
  const visible = displays.filter((e) => e.end > e.ms);
  for (const [i, e] of visible.entries()) {
    const next = visible[i + 1];
    if (next?.period === e.period) e.next = next;
  }
  return visible;
}

function scoreSection({ events, manual, route }, eligible) {
  const displays = intervals(events);
  const covers = (start, end) => {
    const first = displays.find((e) => e.ms <= start && start < e.end);
    return (
      first &&
      end > start &&
      displays.some((e) => e.period === first.period && e.end >= end)
    );
  };
  const meta = events[0];
  const stops = route ? JSON.parse(route.visits).filter((v) => v.served) : [];
  const ids = (v) =>
    v.platforms
      .filter((p) => p.served)
      .map((p) => p.id)
      .filter((id) => id != null);
  function uniqueIndex(id) {
    const i = stops.findIndex((v) => ids(v).includes(id));
    return i >= 0 && stops.findLastIndex((v) => ids(v).includes(id)) === i
      ? i
      : null;
  }
  const marks = events.filter(
    (e) =>
      ['actual_arrival', 'actual_departure'].includes(e.kind) &&
      eligible.has(`label/${e.ms}-${e.sequence}`)
  );
  const rows = [];
  let lastMiss = null;
  for (const [i, a] of marks.entries()) {
    if (a.kind !== 'actual_arrival') continue;
    const d = marks[i + 1];
    const previous = marks[i - 1];
    const row = {
      stationId: a.stationId,
      stationName: a.stationName,
      visitId: a.visitId,
      arrival: a.ms,
      correctMs: null,
    };
    rows.push(row);
    if (
      !a.stationName ||
      a.stationId == null ||
      !a.visitId ||
      d?.kind !== 'actual_departure' ||
      d.visitId !== a.visitId ||
      d.stationId !== a.stationId ||
      !d.stationName ||
      d.ms <= a.ms
    )
      continue;
    row.departure = d.ms;
    const overlap = (e) =>
      Math.max(0, Math.min(e.end, d.ms) - Math.max(e.ms, a.ms));
    const visible = displays.filter((e) => overlap(e) > 0);
    if (!covers(a.ms, d.ms)) continue;
    const index = uniqueIndex(a.stationId);
    const matches = (e) =>
      e.stationId === a.stationId ||
      (index != null && ids(stops[index]).includes(e.stationId));
    const correct = visible.filter((e) => e.state === 'CURRENT' && matches(e));
    row.correctMs = correct.reduce((sum, e) => sum + overlap(e), 0);
    row.firstOffsetMs =
      correct[0]?.reason === 'change' ? correct[0].ms - a.ms : null;
    if (row.correctMs === 0) lastMiss ??= a.visitId;
    else if (lastMiss) {
      row.restoredAfter = lastMiss;
      lastMiss = null;
    }
    const lower =
      previous?.kind === 'actual_departure' ? previous.ms : events[0].ms;
    const upper = marks[i + 2]?.ms ?? events.at(-1).ms;
    const leg = displays.filter(
      (e) => e.ms >= lower && e.ms < upper && e.reason === 'change'
    );
    const approaches = leg.filter(
      (e) => e.state === 'ARRIVING' && matches(e) && e.ms < d.ms
    );
    row.approachMs = approaches[0]?.ms ?? null;
    row.approachEvidence = events
      .filter(
        (e) =>
          e.kind === 'approach' && matches(e) && e.ms >= lower && e.ms < d.ms
      )
      .map(({ ms, source, afterEta }) => ({ ms, source, afterEta }));
    row.cancelled = approaches
      .filter(
        (e) =>
          e.next &&
          e.end < d.ms &&
          !(e.next.state === 'CURRENT' && matches(e.next)) &&
          !(e.next.state === 'ARRIVING' && matches(e.next))
      )
      .map((e) => e.end);
    const next = leg.find(
      (e) =>
        e.state === 'NEXT' && e.ms >= (correct[0]?.ms ?? a.ms) && !matches(e)
    );
    row.nextOffsetMs = next ? next.ms - d.ms : null;
    row.nextApproachMs = next
      ? (leg.find(
          (e) =>
            e.state === 'ARRIVING' &&
            e.stationId === next.stationId &&
            e.ms >= next.ms
        )?.ms ?? null)
      : null;
    row.outputs = events
      .filter(
        (e) =>
          ['notification', 'speech'].includes(e.kind) &&
          matches(e) &&
          e.ms >= lower &&
          e.ms < d.ms
      )
      .map(({ kind, state, ms }) => ({ kind, state, ms }));
    row.outputCounts = {
      arrivalRequests: row.outputs.filter(
        (e) => e.kind === 'notification' && e.state === 'ARRIVED'
      ).length,
      approachRequests: row.outputs.filter(
        (e) => e.kind === 'notification' && e.state === 'APPROACHING'
      ).length,
      approachSpeech: row.outputs.filter(
        (e) => e.kind === 'speech' && e.state === 'ARRIVING'
      ).length,
      nextSpeech: row.outputs.filter(
        (e) => e.kind === 'speech' && e.state === 'NEXT'
      ).length,
    };
    if (
      index != null &&
      previous?.kind === 'actual_departure' &&
      previous.stationName &&
      covers(previous.ms, a.ms)
    ) {
      const prev = uniqueIndex(previous.stationId);
      if (
        prev != null &&
        (prev + 1 === index ||
          (route.isLoopLine && prev === stops.length - 1 && index === 0))
      ) {
        row.arrivalsDuringRun = leg
          .filter(
            (e) => e.state === 'CURRENT' && e.ms < a.ms && e.ms > previous.ms
          )
          .map((e) => e.stationId);
      }
    }
  }
  const jumps = [];
  let prior = null;
  let period;
  for (const e of displays) {
    if (e.period !== period) prior = null;
    period = e.period;
    if (e.state !== 'CURRENT') continue;
    const index = uniqueIndex(e.stationId);
    if (index != null && prior != null && prior !== index) {
      const delta = route.isLoopLine
        ? (index - prior + stops.length) % stops.length
        : index - prior;
      if (delta !== 1)
        jumps.push({
          at: e.ms,
          from: prior,
          to: index,
          kind:
            delta < 0 || (route.isLoopLine && delta === stops.length - 1)
              ? 'backwards'
              : 'skipped',
        });
    }
    prior = index;
  }
  const {
    rideId,
    routeRevision,
    platform,
    osVersion,
    appVersion,
    selectedLineId,
    selectedTrainGroupId,
    selectedTrainTypeId,
    imuEnabled,
    magneticPreference,
    autoMode,
  } = meta;
  return {
    rideId,
    routeRevision,
    platform,
    osVersion,
    appVersion,
    selectedLineId,
    selectedTrainGroupId,
    selectedTrainTypeId,
    imuEnabled,
    magneticPreference,
    autoMode,
    manual,
    rows,
    jumps,
    skipped: jumps.filter((j) => j.kind === 'skipped').length,
    backwards: jumps.filter((j) => j.kind === 'backwards').length,
    runningIntervals: rows.filter((r) => r.arrivalsDuringRun).length,
    arrivalsDuringRun: rows.reduce(
      (sum, r) => sum + (r.arrivalsDuringRun?.length ?? 0),
      0
    ),
    evaluated: rows.filter((r) => r.correctMs != null).length,
    missed: rows.filter((r) => r.correctMs === 0).length,
  };
}

export function scoreRide(observations, labels) {
  const eligible = new Set(
    labels.filter((l) => !l.cancelled && !l.excluded).map((l) => l.labelId)
  );
  return splitObservations(observations).map((section) =>
    scoreSection(section, eligible)
  );
}

// Compare detector edges only. A stop near a label is not evidence that
// the device reached the correct station or even displayed an arrival.
export function compareCaptures(reference, candidate) {
  const byId = new Map(candidate.map((c) => [c.captureId, c]));
  return reference.map(({ captureId, labelScores }) => {
    const current = byId.get(captureId);
    assert.ok(current, 'Missing comparison capture');
    const scores = new Map(current.labelScores.map((s) => [s.labelId, s]));
    const lost = [];
    const gained = [];
    for (const label of labelScores) {
      const other = scores.get(label.labelId);
      assert.ok(
        other &&
          other.kind === label.kind &&
          other.timestamp === label.timestamp,
        'Mismatched comparison labels'
      );
      if (label.matched !== other.matched)
        (label.matched ? lost : gained).push({
          labelId: label.labelId,
          kind: label.kind,
        });
    }
    return { captureId, labels: labelScores.length, lost, gained };
  });
}

export async function evaluate(
  [session, from, to, trial, baseline],
  env = process.env
) {
  assert.ok(
    session && from && to && trial,
    'Expected SESSION FROM TO TRIAL_JS [BASELINE_JS]'
  );
  const endpoint = env.THQ_GRAPHQL_URL;
  const token = env.THQ_OBSERVER_AUTH_TOKEN ?? env.THQ_OBSERVER_TOKEN;
  const { timeline } = await diagnose([session, from, to], env);
  const observations = timeline
    .filter((e) => e.stream === 'ride')
    .map((e) => ({ ...e, ms: Date.parse(e.at) }));
  const labels = await scoringLabels(endpoint, token, session);
  const batches = await fetchWaveforms(
    endpoint,
    token,
    session,
    Date.parse(from),
    Date.parse(to)
  );
  const replay = (path) =>
    batches.length
      ? replayWaveforms(batches, session, path, labels, observations)
      : [];
  const candidate = replay(trial);
  const reference = baseline ? replay(baseline) : undefined;
  return {
    device: scoreRide(observations, labels),
    replay: candidate,
    alignedAndroid: batches.length
      ? replayWaveforms(batches, session, trial, labels, observations, true)
      : [],
    baseline: reference,
    detectorComparison: reference
      ? compareCaptures(reference, candidate)
      : undefined,
  };
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(resolve(process.argv[1])).href
) {
  console.log(JSON.stringify(await evaluate(process.argv.slice(2)), null, 2));
}
