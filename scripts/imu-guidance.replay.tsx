import { createHash } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { act, render } from '@testing-library/react-native';
import type { LocationObject } from 'expo-location';
import type { DeviceMotionMeasurement } from 'expo-sensors';
import { createStore, Provider } from 'jotai';
import { useEffect } from 'react';
import { AppState } from 'react-native';
import { type Station, TransportType } from '~/@types/graphql';
import { EnabledImuArrival } from '~/components/DevImuArrival';
import { useFirstStop } from '~/hooks/useFirstStop';
import { useHeaderCommonData } from '~/hooks/useHeaderCommonData';
import { useTransitionHeaderState } from '~/hooks/useTransitionHeaderState';
import type { MotionSample, RouteStop } from '~/lib/imuShadow';
import type { Recording } from '~/lib/imuShadowRecording';
import * as trackDistances from '~/lib/trackDistances';
import { etaAnchorAtom } from '~/store/atoms/etaFallback';
import { imuShadowEnabledAtom } from '~/store/atoms/imuShadow';
import { locationAtom } from '~/store/atoms/location';
import { enabledLanguagesAtom } from '~/store/atoms/navigation';
import {
  arrivedAtom,
  observeStationVisitAtom,
  selectedBoundAtom,
  selectedDirectionAtom,
  stationAtom,
  stationsAtom,
} from '~/store/atoms/station';
import { translate } from '~/translation';
import { getImuDecisionDiagnostics } from '~/utils/imuDecisionDiagnostics';
import katakanaToHiragana from '~/utils/kanaToHiragana';
import { createStation } from '~/utils/test/factories';

const { curatedRecording } =
  require('../utils/imu-replay/curated-recording.cjs') as {
    curatedRecording: (recording: Recording) => Promise<Recording>;
  };

let mockRoute: { stops: RouteStop[] };
let mockNext: Map<number, Station>;
const mockMotionListeners = new Set<(data: DeviceMotionMeasurement) => void>();
jest.mock('@react-navigation/native', () => ({ useIsFocused: () => true }));
jest.mock('~/hooks/useNextStation', () => ({
  useNextStation: (_ignorePass: boolean, origin?: Station) => {
    const { useCurrentStation } = jest.requireActual<
      typeof import('~/hooks/useCurrentStation')
    >('~/hooks/useCurrentStation');
    const current = useCurrentStation();
    return mockNext.get((origin ?? current)?.id ?? -1);
  },
}));
jest.mock('~/hooks/useEstimateArrivalTimesRoute', () => ({
  useEstimateArrivalTimesRoute: () => ({
    route: mockRoute,
    travelsInStoredOrder: true,
  }),
}));
jest.mock('~/lib/imuShadowSensor', () => ({
  ...jest.requireActual('~/lib/imuShadowSensor'),
  loadImuShadowSensor: async () => ({
    getPermissionsAsync: async () => ({ granted: true }),
    isAvailableAsync: async () => true,
    setUpdateInterval: jest.fn(),
    addListener: (listener: (data: DeviceMotionMeasurement) => void) => {
      mockMotionListeners.add(listener);
      return { remove: () => mockMotionListeners.delete(listener) };
    },
  }),
}));

function required<T>(value: T | null | undefined, description: string): T {
  if (value == null) throw new Error(`Missing ${description}`);
  return value;
}
const root = required(process.env.TRAINLCD_REPLAY_ROOT, 'TRAINLCD_REPLAY_ROOT');
const rail = { transportType: TransportType.Rail };
const active = AppState.currentState;
beforeEach(() => {
  jest.useFakeTimers({
    doNotFake: [
      'Date',
      'performance',
      'nextTick',
      'queueMicrotask',
      'setImmediate',
    ],
  });
  AppState.currentState = 'active';
});
afterEach(() => {
  AppState.currentState = active;
  jest.restoreAllMocks();
  jest.useRealTimers();
});

function HeaderCycle({
  onCurrent,
}: {
  onCurrent: (station: Station | null) => void;
}) {
  useFirstStop(true);
  useTransitionHeaderState();
  const header = useHeaderCommonData();
  const expectedText =
    header?.headerLangState === 'KANA'
      ? katakanaToHiragana(header.currentStation?.nameKatakana)
      : header?.currentStation?.name;
  const station =
    header?.arrived &&
    header.headerState.startsWith('CURRENT') &&
    header.stateText === translate('nowStoppingAt') &&
    header.stationText &&
    header.stationText === expectedText
      ? (header.currentStation ?? null)
      : null;
  useEffect(() => onCurrent(station), [onCurrent, station]);
  return null;
}

type CurrentChange = { atMs: number; stationId: number | null };

// Score the actual header interval, including leaving CURRENT before a tap or
// returning to it during a dwell. Labels never enter the guidance replay.
function scoreDwell(
  changes: CurrentChange[],
  stationId: number,
  departureMs: number,
  arrivalMs: number,
  endMs: number,
  includeLastSample = false
) {
  const visible = changes.filter(
    (change, i) =>
      change.stationId === stationId &&
      (change.atMs < endMs || (includeLastSample && change.atMs === endMs)) &&
      arrivalMs <= endMs &&
      (changes[i + 1]?.atMs ?? Number.POSITIVE_INFINITY) > arrivalMs
  );
  const first = changes.find((change) => change.stationId === stationId);
  return {
    firstOffsetMs: first ? first.atMs - arrivalMs : null,
    atTap: visible.some((change) => change.atMs <= arrivalMs),
    duringDwell: visible.length > 0,
    firstDuringDwellMs: visible.length
      ? Math.max(0, visible[0].atMs - arrivalMs)
      : null,
    currentStartedDuringRun: changes.some(
      (change) =>
        change.stationId != null &&
        change.atMs >= departureMs &&
        change.atMs < arrivalMs
    ),
  };
}

function summarizeDwells(rows: ReturnType<typeof scoreDwell>[]) {
  return {
    stops: rows.length,
    atArrivalTap: rows.filter((row) => row.atTap).length,
    correctDuringDwell: rows.filter((row) => row.duringDwell).length,
    missedDuringDwell: rows.filter((row) => !row.duringDwell).length,
    neverShown: rows.filter((row) => row.firstOffsetMs == null).length,
    firstShownEarly: rows.filter(
      (row) => row.firstOffsetMs != null && row.firstOffsetMs < 0
    ).length,
    runsWithCurrentOnset: rows.filter((row) => row.currentStartedDuringRun)
      .length,
  };
}

async function replay(
  stops: Station[],
  samples: { observedAtMs: number; sample: MotionSample }[],
  origin = stops[0],
  bound = stops[stops.length - 1],
  start: 'station' | 'movingFix' | 'midLeg' = 'station'
) {
  const store = createStore();
  store.set(enabledLanguagesAtom, ['JA']);
  store.set(stationsAtom, stops);
  store.set(stationAtom, origin);
  store.set(selectedBoundAtom, bound);
  store.set(selectedDirectionAtom, 'INBOUND');
  store.set(imuShadowEnabledAtom, true);
  let now = samples[0].observedAtMs;
  jest.spyOn(Date, 'now').mockImplementation(() => now);
  jest
    .spyOn(performance, 'now')
    .mockImplementation(() => now - samples[0].observedAtMs);
  const currentChanges: CurrentChange[] = [];
  const updates: {
    atMs: number;
    id: number;
    name: string;
    header: string | null;
  }[] = [];
  if (start === 'midLeg') store.set(arrivedAtom, false);
  // Only the moving-fix control has a recent GPS departure. Neither
  // position nor speed comes from a ride label.
  const initialFix =
    start === 'movingFix'
      ? ({
          timestamp: now - 6000,
          coords: { accuracy: 2000, speed: 8, latitude: 0, longitude: 0 },
        } as LocationObject)
      : null;
  if (initialFix) {
    store.set(observeStationVisitAtom, origin, now - 15000, 'gps');
    store.set(arrivedAtom, false);
    store.set(locationAtom, initialFix);
    store.set(etaAnchorAtom, {
      kind: 'DEPARTED',
      stationId: required(origin.id, 'origin'),
      observedAtMs: initialFix.timestamp,
    });
  }
  const previousDecision = getImuDecisionDiagnostics().recent.at(-1);
  const displayed: { station: Station | null } = { station: null };
  const onCurrent = (station: Station | null) => {
    displayed.station = station;
  };
  const view = render(
    <Provider store={store}>
      <HeaderCycle onCurrent={onCurrent} />
      <EnabledImuArrival />
    </Provider>
  );
  try {
    await act(async () => {});
    for (const { observedAtMs, sample } of samples) {
      const elapsedMs = Math.floor(observedAtMs) - Math.floor(now);
      now = observedAtMs;
      act(() => jest.advanceTimersByTime(elapsedMs));
      const timestamp = sample.timeMs / 1000;
      if (sample.rotationDegPerSecond == null || !sample.acceleration)
        throw new Error('Incomplete replay sample');
      await act(async () => {
        const measurement = {
          acceleration: { ...sample.acceleration, timestamp },
          accelerationIncludingGravity: {
            ...sample.accelerationIncludingGravity,
            timestamp,
          },
          rotation: sample.rotation,
          rotationRate: {
            alpha: sample.rotationDegPerSecond,
            beta: 0,
            gamma: 0,
            timestamp,
          },
        } as DeviceMotionMeasurement;
        for (const listener of mockMotionListeners) listener(measurement);
      });
      const station = displayed.station;
      const currentId = station?.id ?? null;
      if (currentChanges.at(-1)?.stationId !== currentId)
        currentChanges.push({ atMs: now, stationId: currentId });
      if (
        station?.id != null &&
        station.id !== (updates.at(-1)?.id ?? origin.id)
      ) {
        updates.push({
          atMs: now,
          id: station.id,
          name: station.name ?? String(station.id),
          header: station.name ?? null,
        });
      }
    }
    expect(store.get(locationAtom)).toBe(initialFix);
    const recent = getImuDecisionDiagnostics().recent;
    const decisions = recent.slice(
      previousDecision ? recent.indexOf(previousDecision) + 1 : 0
    );
    expect(decisions.length).toBeGreaterThan(0);
    return {
      updates,
      currentChanges,
      decisions: decisions.map(
        ({
          sensorMs,
          originId,
          targetId,
          phase,
          outcome,
          holdReason,
          observation,
        }) => ({
          sensorMs,
          originId,
          targetId,
          phase,
          outcome,
          holdReason,
          brakeReleaseConfirmed: observation?.brakeReleaseConfirmed,
        })
      ),
    };
  } finally {
    view.unmount();
  }
}

it('excludes an early header lost before arrival and a header first shown after departure', () => {
  const changes = [
    { atMs: 10, stationId: 1 },
    { atMs: 20, stationId: null },
    { atMs: 50, stationId: 1 },
  ];
  const result = scoreDwell(changes, 1, 5, 30, 50);
  expect(summarizeDwells([result])).toMatchObject({
    neverShown: 0,
    missedDuringDwell: 1,
    firstShownEarly: 1,
  });
  expect(result).toEqual({
    firstOffsetMs: -20,
    atTap: false,
    duringDwell: false,
    firstDuringDwellMs: null,
    currentStartedDuringRun: true,
  });
});

// Leave a full 24 s primary window and a margin for sample alignment.
// The marks select the replay range only. A fresh store and detector
// see neither the elapsed travel time nor the arrival mark.
const lateStart = (travelSeconds: number) => Math.floor(travelSeconds) - 25;

async function replayMidLeg(
  stops: Station[],
  motion: Parameters<typeof replay>[1],
  origin: Station,
  target: Station,
  bound: Station,
  departureMs: number,
  arrivalMs: number,
  nextDepartureMs: number | undefined,
  delay: number
) {
  const segment = motion.filter(
    ({ observedAtMs }) =>
      observedAtMs >= departureMs + delay * 1000 &&
      (nextDepartureMs == null || observedAtMs < nextDepartureMs)
  );
  const { updates, currentChanges } = await replay(
    stops,
    segment,
    origin,
    bound,
    delay < 0 ? 'station' : 'midLeg'
  );
  const targetId = required(target.id, 'target station ID');
  const score = scoreDwell(
    currentChanges,
    targetId,
    departureMs,
    arrivalMs,
    nextDepartureMs ?? motion[motion.length - 1].observedAtMs,
    nextDepartureMs == null
  );
  // The next CURRENT header must stay on the target until the segment ends.
  expect(updates.map((update) => update.id)).toEqual([targetId]);
  expect(currentChanges.map((change) => change.stationId)).toEqual([
    null,
    targetId,
  ]);
  // A platform control can display the target before departure and keep
  // displaying it through arrival without any change during the run.
  expect(score.firstOffsetMs).toBeGreaterThanOrEqual(0);
  expect(score.currentStartedDuringRun).toBe(false);
  expect(score.duringDwell).toBe(true);
  return { delay, ...score };
}

// StationAPI cumulative arrival/departure minutes for the matching stop sequence.
const routes = [
  {
    folder: 'handoff-2026-11-28/shinjuku',
    minutes: [
      [0, 0],
      [2.000122457378013, 2.600122457378013],
      [4.598516196355085, 5.198516196355085],
      [6.803205093003421, 7.403205093003421],
      [8.402675134733936, 9.002675134733936],
      [10.296416683795107, 10.296416683795107],
    ],
    names: ['新宿三丁目', '曙橋', '市ヶ谷', '九段下', '神保町', '小川町'],
  },
  {
    folder: 'marked-namboku-replay',
    minutes: [
      [0, 0],
      [1.7854781531225974, 2.3854781531225973],
      [3.987098676011464, 3.987098676011464],
    ],
    names: ['麻布十番', '六本木一丁目', '溜池山王'],
  },
  {
    folder: 'marked-oedo-replay',
    minutes: [
      [0, 0],
      [2.1559437389770717, 2.1559437389770717],
    ],
    names: ['練馬春日町', '豊島園'],
  },
];

it.each(
  routes.flatMap((route) =>
    ['fixed', 'route', 'midLeg', 'through'].map((schedule) => ({
      ...route,
      schedule,
    }))
  )
)(
  'replays $folder ($schedule)',
  async ({ folder, names, minutes, schedule }) => {
    const bytes = readFileSync(join(root, folder, 'input.json'));
    const data: {
      marks: number[];
      sets: Record<string, { samples: number[][] }>;
    } = JSON.parse(bytes.toString());
    const stops = names.map((name, i) =>
      createStation(90 + i, { name, line: rail })
    );
    mockNext = new Map(
      stops
        .slice(0, -1)
        .map((s, i) => [required(s.id, 'station ID'), stops[i + 1]])
    );
    mockRoute = {
      stops: stops.map((s, i) => ({
        stationId: s.id,
        stopsHere: true,
        cumulativeMinutes:
          schedule !== 'fixed' ? minutes[i][0] : (i * 91.29) / 60,
        departureCumulativeMinutes:
          schedule !== 'fixed' ? minutes[i][1] : (i * 91.29) / 60,
      })),
    };
    jest.spyOn(trackDistances, 'getTrackDistance').mockReturnValue(null);
    const epoch = 1_700_000_000_000;
    const samples = (data.sets.full0 ?? data.sets.ride).samples.map(
      ([seconds, x, y, z, gx, gy, gz, rotationDegPerSecond]) => ({
        observedAtMs: epoch + seconds * 1000,
        sample: {
          timeMs: seconds * 1000,
          acceleration: { x, y, z },
          accelerationIncludingGravity: { x: x + gx, y: y + gy, z: z + gz },
          rotationDegPerSecond,
        },
      })
    );
    expect(data.marks.length).toBe(2 * (stops.length - 1));
    if (schedule === 'midLeg') {
      const results = [];
      for (const [i, origin] of stops.slice(0, -1).entries()) {
        const nextDeparture = data.marks[2 * i + 2];
        // Only start a platform control inside the preceding dwell.
        // A shaky departure must not advance the header as the train speeds up.
        const travel = data.marks[2 * i + 1] - data.marks[2 * i];
        const delays = [0.2, 5, 14, 15, 30, 45, lateStart(travel)];
        if (i > 0) {
          const dwell = data.marks[2 * i] - data.marks[2 * i - 1];
          for (const seconds of [15, 20]) {
            if (seconds <= dwell) delays.push(-seconds);
          }
        }
        for (const delay of delays) {
          results.push(
            await replayMidLeg(
              stops,
              samples,
              origin,
              stops[i + 1],
              stops[stops.length - 1],
              epoch + data.marks[2 * i] * 1000,
              epoch + data.marks[2 * i + 1] * 1000,
              nextDeparture == null ? undefined : epoch + nextDeparture * 1000,
              delay
            )
          );
        }
      }
      process.stdout.write(
        `${JSON.stringify({
          folder,
          schedule,
          sha256: createHash('sha256').update(bytes).digest('hex'),
          summary: summarizeDwells(results),
          results,
        })}\n`
      );
      return;
    }
    const through = schedule === 'through';
    const { updates, decisions, currentChanges } = await replay(
      stops,
      through
        ? samples.filter((s) => s.sample.timeMs >= (data.marks[0] + 15) * 1000)
        : samples,
      stops[0],
      stops[stops.length - 1],
      through ? 'midLeg' : 'station'
    );
    const rows = stops.slice(1).map((s, i) => {
      const markedSeconds = data.marks[2 * i + 1];
      const update = updates.find((u) => u.id === s.id);
      const atTap = currentChanges
        .filter((change) => change.atMs <= epoch + markedSeconds * 1000)
        .at(-1);

      return {
        ...scoreDwell(
          currentChanges,
          required(s.id, 'station'),
          epoch + data.marks[2 * i] * 1000,
          epoch + markedSeconds * 1000,
          data.marks[2 * i + 2] == null
            ? samples[samples.length - 1].observedAtMs
            : epoch + data.marks[2 * i + 2] * 1000,
          data.marks[2 * i + 2] == null
        ),
        expected: s.name,
        markedSeconds,
        atMark:
          stops.find((station) => station.id === atTap?.stationId)?.name ??
          null,
        applied: update?.name ?? null,
        header: update?.header ?? null,
        appliedSeconds: update ? (update.atMs - epoch) / 1000 : null,
      };
    });
    const lastSeconds = samples[samples.length - 1].sample.timeMs / 1000;
    process.stdout.write(
      `${JSON.stringify({
        folder,
        schedule,
        sha256: createHash('sha256').update(bytes).digest('hex'),
        lastSeconds,
        summary: summarizeDwells(rows),
        rows,
        decisions,
      })}\n`
    );
    // A listener lost after the first station can also hide early transitions.
    // Check that each station was actually displayed during its own dwell.
    expect(
      rows.filter((row) => row.duringDwell).map((row) => row.expected)
    ).toEqual(names.slice(1));
    // A correct dwell alone can hide a skipped station followed by a rollback.
    expect(updates.map((u) => u.name)).toEqual(names.slice(1));
    expect(updates.map((u) => u.header)).toEqual(names.slice(1));
    if (through) {
      expect(summarizeDwells(rows).firstShownEarly).toBe(0);
      return;
    }
    if (folder === 'marked-namboku-replay') {
      // The first brake easing used to advance the header 12 seconds early.
      expect(rows[0].currentStartedDuringRun).toBe(false);
      expect(rows[0].firstOffsetMs).toBeGreaterThanOrEqual(0);
    }
    if (schedule === 'route') {
      if (folder === 'handoff-2026-11-28/shinjuku') {
        expect(summarizeDwells(rows).runsWithCurrentOnset).toBeLessThanOrEqual(
          1
        );
      }
      return;
    }
    if (folder === 'handoff-2026-11-28/shinjuku') {
      // The first stop after Akebonobashi spans the ETA gate but ends
      // before the independently marked Ichigaya arrival.
      const rejected = decisions.find(
        (d) =>
          d.targetId === stops[2].id && d.outcome === 'before-arrival-window'
      );
      const restart = decisions.find(
        (d) =>
          rejected && d.sensorMs > rejected.sensorMs && d.phase === 'running'
      );
      expect(restart).toBeDefined();
      expect(rows[1].appliedSeconds).toBeGreaterThan(
        required(restart, 'restart').sensorMs / 1000
      );
    }
    if (folder === 'marked-oedo-replay') {
      // Use a fixed start offset; arrival labels are read only for scoring.
      const moving = samples.filter((row) => row.sample.timeMs >= 20000);
      const resumed = await replay(
        stops,
        moving,
        stops[0],
        stops[1],
        'movingFix'
      );
      expect(resumed.updates.map((u) => u.name)).toEqual(names.slice(1));
      const offset = (resumed.updates[0].atMs - epoch) / 1000 - data.marks[1];
      process.stdout.write(
        `${JSON.stringify({ movingStartOffsetSeconds: offset })}\n`
      );
      expect(offset).toBeGreaterThanOrEqual(0);
      expect(resumed.updates[0].atMs).toBeLessThanOrEqual(
        samples[samples.length - 1].observedAtMs
      );
    }
    const terminal = rows[rows.length - 1];
    expect(terminal.appliedSeconds).toBeGreaterThanOrEqual(
      terminal.markedSeconds
    );
    expect(terminal.appliedSeconds).toBeLessThanOrEqual(lastSeconds);
    const early = rows.filter(
      (r) => r.appliedSeconds != null && r.appliedSeconds < r.markedSeconds
    );
    expect(early.length).toBeLessThanOrEqual(rows.length - 1);
  }
);

it.each([
  { useDistances: true, delay: null, through: false },
  { useDistances: false, delay: null, through: false },
  { useDistances: true, delay: 15, through: true },
  // Shift the brief rebound across score ticks and the 24 s boundary.
  ...[5, 15, 30, 33.5, 34.5, 35, 'late' as const].map((delay) => ({
    useDistances: true,
    delay,
    through: false,
  })),
])(
  'replays four archived timetables (distances=$useDistances, seconds after IMU departure=$delay, through=$through)',
  async ({ useDistances, delay, through }) => {
    const dir = join(root, 'handoff-2026-11-28/raw/shadow');
    const files = readdirSync(dir, { recursive: true, encoding: 'utf8' })
      .filter((n) => n.endsWith('.json'))
      .sort();
    expect(files).toHaveLength(4);
    let total = 0;
    for (const file of files) {
      const data: Recording = JSON.parse(readFileSync(join(dir, file), 'utf8'));
      const stops = data.stops.map((s) =>
        createStation(required(s.stationId, 'archived station ID'), {
          groupId: s.stationGroupId,
          line: rail,
        })
      );
      const byId = new Map(stops.map((s) => [s.id, s]));
      const legs = data.legs.map((l) => l.leg);
      mockNext = new Map(
        legs.map((l) => [
          l.fromId,
          required(byId.get(l.toId), 'target station'),
        ])
      );
      mockRoute = { stops: data.stops };
      jest
        .spyOn(trackDistances, 'getTrackDistance')
        .mockImplementation((a, b) =>
          useDistances
            ? (legs.find((l) => l.fromId === a && l.toId === b)?.distanceM ??
              null)
            : null
        );
      const arrivals = data.events.filter((e) => e.kind === 'arrival');
      const departures = data.events.filter(
        (event) => event.kind === 'departure'
      );
      const scored = await curatedRecording(data);
      const bound = required(
        byId.get(legs[legs.length - 1].toId),
        'bound station'
      );
      if (delay != null && !through) {
        // These recordings carry IMU departure events. For the late
        // start, measure the available replay range from the arrival tap.
        const results = [];
        for (const event of scored.events) {
          if (event.kind !== 'arrival') continue;
          const leg = legs[event.legIndex];
          const departure = required(
            departures.find((d) => d.legIndex === event.legIndex),
            'IMU departure'
          );
          results.push(
            await replayMidLeg(
              stops,
              data.motion,
              required(byId.get(leg.fromId), 'origin station'),
              required(byId.get(leg.toId), 'target station'),
              bound,
              departure.atMs,
              event.atMs,
              departures.find((d) => d.atMs > departure.atMs)?.atMs,
              delay === 'late'
                ? lateStart((event.atMs - departure.atMs) / 1000)
                : delay
            )
          );
        }
        total += results.length;
        process.stdout.write(
          `${JSON.stringify({ delay, summary: summarizeDwells(results), results })}\n`
        );
        continue;
      }
      const start =
        typeof delay === 'number' ? departures[0].atMs + delay * 1000 : null;
      const { updates, currentChanges } = await replay(
        stops,
        start == null
          ? data.motion
          : data.motion.filter((s) => s.observedAtMs >= start),
        required(byId.get(legs[0].fromId), 'origin station'),
        bound,
        through ? 'midLeg' : 'station'
      );
      expect(updates.map((u) => u.id)).toEqual(
        arrivals.map((e) => legs[e.legIndex].toId)
      );
      const dwellScores = arrivals.flatMap((arrival, i) => {
        if (!scored.events.includes(arrival)) return [];
        const start = required(
          departures.find((e) => e.legIndex === arrival.legIndex),
          'IMU departure'
        );
        const next = departures.find((e) => e.atMs > arrival.atMs);
        return [
          scoreDwell(
            currentChanges,
            updates[i].id,
            start.atMs,
            arrival.atMs,
            next?.atMs ?? data.motion[data.motion.length - 1].observedAtMs,
            next == null
          ),
        ];
      });
      expect(dwellScores.every((row) => row.duringDwell)).toBe(true);
      if (through) expect(summarizeDwells(dwellScores).firstShownEarly).toBe(0);
      total += arrivals.length;
      process.stdout.write(
        `${JSON.stringify({
          file,
          useDistances,
          delay,
          dwellEndSource: 'imu-departure-or-record-end',
          summary: summarizeDwells(dwellScores),
          dwellScores,
          offsetsMs: arrivals.flatMap((e, i) =>
            scored.events.includes(e) ? [updates[i].atMs - e.atMs] : []
          ),
        })}\n`
      );
    }
    expect(total).toBe(21);
  }
);
