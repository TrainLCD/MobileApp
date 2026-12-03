import type { Station } from '~/@types/graphql';
import { physicalVisitIndices } from '~/lib/imuShadow';
import { memoizeWeak } from './memoizeLastCalls';

export const sameStop = (a: Station, b: Station) =>
  (a.id != null && a.id === b.id) ||
  (a.groupId != null && a.groupId === b.groupId);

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
