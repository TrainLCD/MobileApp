import type { Station } from '~/@types/graphql';
import { physicalVisitIndices } from '~/lib/imuShadow';
import { memoizeWeak } from './memoizeLastCalls';

// A station group can include two scheduled stops on the same line (Haneda T1/T2).
// Through-service junctions can have different IDs and platform coordinates.
export const distinctStopsOnLine = (a: Station, b: Station) =>
  a.id != null &&
  b.id != null &&
  a.id !== b.id &&
  a.line?.id != null &&
  a.line.id === b.line?.id &&
  !!a.name &&
  !!b.name &&
  a.name !== b.name &&
  a.stationNumbers?.some(
    (first) =>
      first.stationNumber &&
      b.stationNumbers?.some(
        (second) =>
          second.lineSymbol === first.lineSymbol &&
          second.stationNumber &&
          second.stationNumber !== first.stationNumber
      )
  ) === true;

export const sameStop = (a: Station, b: Station) =>
  (a.id != null && a.id === b.id) ||
  (a.groupId != null && a.groupId === b.groupId && !distinctStopsOnLine(a, b));

export const stationVisitIndices = memoizeWeak((stations: Station[]) =>
  physicalVisitIndices(stations, sameStop)
);

// A group or platform ID can occur again on the return trip. GPS cannot tell
// which visit is current when those visits share the anchor's identity.
export const uniqueVisitIndex = <T>(
  visits: readonly T[],
  matches: (visit: T) => boolean
) => {
  const first = visits.findIndex(matches);
  if (first < 0) return -1;
  for (let i = first + 1; i < visits.length; i++) {
    if (matches(visits[i])) return -1;
  }
  return first;
};
