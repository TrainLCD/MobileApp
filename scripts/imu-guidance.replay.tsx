import { createHash } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { act, render } from '@testing-library/react-native';
import type { LocationObject } from 'expo-location';
import type { DeviceMotionMeasurement } from 'expo-sensors';
import { createStore, Provider } from 'jotai';
import { AppState } from 'react-native';
import { type Station, TransportType } from '~/@types/graphql';
import { EnabledImuArrival } from '~/components/DevImuArrival';
import { useTransitionHeaderState } from '~/hooks/useTransitionHeaderState';
import type { MotionSample, RouteStop } from '~/lib/imuShadow';
import type { Recording } from '~/lib/imuShadowRecording';
import * as trackDistances from '~/lib/trackDistances';
import { etaAnchorAtom } from '~/store/atoms/etaFallback';
import {
  imuMagneticGuidanceAtom,
  imuShadowEnabledAtom,
} from '~/store/atoms/imuShadow';
import { locationAtom } from '~/store/atoms/location';
import {
  headerStateAtom,
  stationForHeaderAtom,
} from '~/store/atoms/navigation';
import {
  arrivedAtom,
  displayArrivedAtom,
  observeStationVisitAtom,
  selectedBoundAtom,
  selectedDirectionAtom,
  stationAtom,
  stationsAtom,
} from '~/store/atoms/station';
import { getImuDecisionDiagnostics } from '~/utils/imuDecisionDiagnostics';
import { createStation } from '~/utils/test/factories';

let mockRoute: { stops: RouteStop[] };
let mockNext: Map<number, Station>;
let mockReceive: ((data: DeviceMotionMeasurement) => void) | undefined;
jest.mock('@react-navigation/native', () => ({ useIsFocused: () => true }));
jest.mock('~/hooks/useNextStation', () => ({
  useNextStation: (_ignorePass: boolean, origin?: Station) =>
    mockNext.get(origin?.id ?? -1),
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
    addListener: (listener: typeof mockReceive) => {
      mockReceive = listener;
      return {
        remove: () => {
          mockReceive = undefined;
        },
      };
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
  AppState.currentState = 'active';
});
afterEach(() => {
  AppState.currentState = active;
  jest.restoreAllMocks();
});

function HeaderCycle() {
  useTransitionHeaderState();
  return null;
}

async function replay(
  stops: Station[],
  samples: { observedAtMs: number; sample: MotionSample }[],
  origin = stops[0],
  bound = stops[stops.length - 1],
  startMoving = false
) {
  const store = createStore();
  store.set(stationsAtom, stops);
  store.set(stationAtom, origin);
  store.set(selectedBoundAtom, bound);
  store.set(selectedDirectionAtom, 'INBOUND');
  store.set(imuShadowEnabledAtom, true);
  store.set(imuMagneticGuidanceAtom, false);
  let now = samples[0].observedAtMs;
  jest.spyOn(Date, 'now').mockImplementation(() => now);
  jest
    .spyOn(performance, 'now')
    .mockImplementation(() => now - samples[0].observedAtMs);
  const updates: {
    atMs: number;
    id: number;
    name: string;
    header: string | null;
  }[] = [];
  // Simulate opening guidance in motion, with a recent moving fix from
  // the observed origin. Neither position nor speed comes from a ride label.
  const initialFix = startMoving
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
  const view = render(
    <Provider store={store}>
      <HeaderCycle />
      <EnabledImuArrival />
    </Provider>
  );
  try {
    await act(async () => {});
    for (const { observedAtMs, sample } of samples) {
      now = observedAtMs;
      const timestamp = sample.timeMs / 1000;
      if (sample.rotationDegPerSecond == null || !sample.acceleration)
        throw new Error('Incomplete replay sample');
      await act(async () =>
        mockReceive?.({
          acceleration: { ...sample.acceleration, timestamp },
          accelerationIncludingGravity: {
            ...sample.accelerationIncludingGravity,
            timestamp,
          },
          rotationRate: {
            alpha: sample.rotationDegPerSecond,
            beta: 0,
            gamma: 0,
            timestamp,
          },
        } as DeviceMotionMeasurement)
      );
      const station = store.get(stationForHeaderAtom);
      if (
        station?.id != null &&
        station.id !== (updates.at(-1)?.id ?? origin.id) &&
        store.get(displayArrivedAtom) &&
        store.get(headerStateAtom).startsWith('CURRENT')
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

const routes = [
  {
    folder: 'handoff-2026-11-28/shinjuku',
    names: ['新宿三丁目', '曙橋', '市ヶ谷', '九段下', '神保町', '小川町'],
  },
  {
    folder: 'marked-namboku-replay',
    names: ['麻布十番', '六本木一丁目', '溜池山王'],
  },
  { folder: 'marked-oedo-replay', names: ['練馬春日町', '豊島園'] },
];

it.each(routes)('replays $folder with fixed ETA', async ({ folder, names }) => {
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
      cumulativeMinutes: (i * 91.29) / 60,
      departureCumulativeMinutes: (i * 91.29) / 60,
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
  const { updates, decisions } = await replay(stops, samples);
  expect(data.marks.length).toBe(2 * (stops.length - 1));
  const rows = stops.slice(1).map((s, i) => {
    const markedSeconds = data.marks[2 * i + 1];
    const update = updates.find((u) => u.id === s.id);
    return {
      expected: s.name,
      markedSeconds,
      atMark:
        updates.filter((u) => u.atMs <= epoch + markedSeconds * 1000).at(-1)
          ?.name ?? stops[0].name,
      applied: update?.name ?? null,
      header: update?.header ?? null,
      appliedSeconds: update ? (update.atMs - epoch) / 1000 : null,
    };
  });
  const lastSeconds = samples[samples.length - 1].sample.timeMs / 1000;
  process.stdout.write(
    `${JSON.stringify({
      folder,
      sha256: createHash('sha256').update(bytes).digest('hex'),
      lastSeconds,
      rows,
      decisions,
    })}\n`
  );
  if (folder === 'handoff-2026-11-28/shinjuku') {
    // The first stop after Akebonobashi spans the ETA gate but ends
    // before the independently marked Ichigaya arrival.
    const rejected = decisions.find(
      (d) => d.targetId === stops[2].id && d.outcome === 'before-arrival-window'
    );
    const restart = decisions.find(
      (d) => rejected && d.sensorMs > rejected.sensorMs && d.phase === 'running'
    );
    expect(restart).toBeDefined();
    expect(rows[1].appliedSeconds).toBeGreaterThan(
      required(restart, 'restart').sensorMs / 1000
    );
  }
  if (folder === 'marked-oedo-replay') {
    // Use a fixed start offset; arrival labels are read only for scoring.
    const moving = samples.filter((row) => row.sample.timeMs >= 20000);
    const resumed = await replay(stops, moving, stops[0], stops[1], true);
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
  expect(updates.map((u) => u.name)).toEqual(names.slice(1));
  expect(updates.map((u) => u.header)).toEqual(names.slice(1));
  const terminal = rows[rows.length - 1];
  expect(terminal.appliedSeconds).toBeGreaterThanOrEqual(
    terminal.markedSeconds
  );
  expect(terminal.appliedSeconds).toBeLessThanOrEqual(lastSeconds);
  const early = rows.filter(
    (r) => r.appliedSeconds != null && r.appliedSeconds < r.markedSeconds
  );
  expect(early.length).toBeLessThanOrEqual(rows.length - 1);
});

it.each([true, false])(
  'replays the four archived timetables with distances enabled=%s',
  async (useDistances) => {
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
      const { updates } = await replay(
        stops,
        data.motion,
        required(byId.get(legs[0].fromId), 'origin station'),
        required(byId.get(legs[legs.length - 1].toId), 'bound station')
      );
      const arrivals = data.events.filter((e) => e.kind === 'arrival');
      expect(updates.map((u) => u.id)).toEqual(
        arrivals.map((e) => legs[e.legIndex].toId)
      );
      total += arrivals.length;
      process.stdout.write(
        `${JSON.stringify({
          file,
          useDistances,
          offsetsMs: arrivals.map((e, i) => updates[i].atMs - e.atMs),
        })}\n`
      );
    }
    expect(total).toBe(21);
  }
);
