import { useEffect } from 'react';
import type { Station } from '~/@types/graphql';
import { useFirstStop } from '~/hooks/useFirstStop';
import { useHeaderCommonData } from '~/hooks/useHeaderCommonData';
import { useTransitionHeaderState } from '~/hooks/useTransitionHeaderState';
import { translate } from '~/translation';
import katakanaToHiragana from '~/utils/kanaToHiragana';
export function HeaderCycle({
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

export type CurrentChange = { atMs: number; stationId: number | null };

// Score the actual header interval, including leaving CURRENT before a tap or
// returning to it during a dwell. Labels never enter the guidance replay.
export function scoreDwell(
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
