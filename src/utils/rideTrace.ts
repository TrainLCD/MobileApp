import type { createStore } from 'jotai';
import type { Station } from '~/@types/graphql';
import { getTrackDistance } from '~/lib/trackDistances';
import { selectedLineAtom } from '~/store/atoms/line';
import {
  rideIdentityAtom,
  stationAtom,
  stationObservationTimeAtom,
  stationsAtom,
} from '~/store/atoms/station';
import getIsPass from './isPass';
import { sameStop, stationVisitIndices } from './stationVisits';

type Store = ReturnType<typeof createStore>;
export function describeRoute(
  stations: Station[],
  forward: boolean,
  at: number
) {
  const ordered = forward ? stations : [...stations].reverse();
  let previous: number | null = null;
  let distance: number | null = null;
  return stationVisitIndices(ordered).map((visit, index) => {
    const rows = visit.map((i) => ordered[i]);
    const first = rows[0].id;
    const meters =
      previous != null && first != null
        ? getTrackDistance(previous, first)
        : null;
    if (distance != null)
      distance =
        meters != null && meters > 0 && Number.isFinite(meters)
          ? distance + meters
          : null;
    previous = rows.at(-1)?.id ?? null;
    const platforms = rows.map((s) => ({
      id: s.id ?? null,
      group: s.groupId ?? null,
      line: s.line?.id ?? null,
      service: s.trainType?.groupId ?? null,
      condition: s.stopCondition ?? null,
      served: !getIsPass(s, at),
    }));
    const served = platforms.some((p) => p.served);
    const distanceM = served ? distance : null;
    if (served) distance = 0;
    return { index, platforms, served, distanceM };
  });
}

type Context = {
  rideId: number;
  routeRevision: number;
  visitOrder: number;
  originId: number | null;
  visitAt: number | null;
};
type Trace = {
  key: symbol;
  line: number | null;
  context: Context;
  routeSent: boolean;
  leg?: string;
  station: Station | null;
  reported?: Context;
};
const traces = new WeakMap<Store, Trace>();
let serial = 0;

export function endRideTrace(store: Store) {
  traces.delete(store);
}

// Called only for consented events, never during render. The app's ride key
// survives identical refetches, but changes on manual correction and rerouting.
export function rideTrace(store: Store) {
  const { key } = store.get(rideIdentityAtom);
  const line = store.get(selectedLineAtom)?.id ?? null;
  const station = store.get(stationAtom) ?? null;
  const originId = station?.id ?? null;
  const visitAt = store.get(stationObservationTimeAtom) ?? null;
  let trace = traces.get(store);
  if (!trace || trace.key !== key || trace.line !== line) {
    trace = {
      key,
      line,
      routeSent: false,
      station,
      context: {
        rideId: trace?.context.rideId ?? ++serial,
        routeRevision: (trace?.context.routeRevision ?? 0) + 1,
        visitOrder: 0,
        originId,
        visitAt,
      },
    };
    traces.set(store, trace);
  } else {
    const prev = trace.context;
    if (prev.originId !== originId || prev.visitAt !== visitAt) {
      const sameVisit =
        (visitAt != null && prev.visitAt === visitAt) ||
        (trace.station &&
          station &&
          prev.originId !== originId &&
          (visitAt == null || prev.visitAt == null) &&
          sameStop(trace.station, station) &&
          stationVisitIndices(store.get(stationsAtom)).some(
            (rows) =>
              rows.some(
                (i) => store.get(stationsAtom)[i].id === prev.originId
              ) && rows.some((i) => store.get(stationsAtom)[i].id === originId)
          ));
      trace.station = station;
      trace.leg = undefined;
      const advanced =
        !sameVisit &&
        (prev.originId !== originId ||
          (visitAt != null && prev.visitAt != null));
      trace.context = {
        ...prev,
        visitOrder: prev.visitOrder + Number(advanced),
        originId,
        visitAt,
      };
    }
  }
  return trace;
}
