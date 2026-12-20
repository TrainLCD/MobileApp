import { useAtomValue, useStore } from 'jotai';
import { useMemo } from 'react';
import type { Station } from '~/@types/graphql';
import { point, rideGuidanceAtom } from '~/lib/rideGuidance/engine';
import { locationAtom } from '~/store/atoms/location';
import getCurrentStationIndex from '~/utils/currentStationIndex';
import dropEitherJunctionStation from '~/utils/dropJunctionStation';
import getIsPass from '~/utils/isPass';
import { findPassedStation } from '~/utils/passedStation';
import reverseStations from '~/utils/reverseStations';
import {
  selectedDirectionAtom,
  stationAtom,
  stationsAtom,
} from '../store/atoms/station';
import { useLoopLine } from './useLoopLine';

/**
 * 到着圏を取りこぼした通過駅のうち、現在地がすでに通り過ぎたものを返す。
 * useRefreshStation が現在駅を後方に取り残さないための自己修復に使う。
 *
 * ループ線は対象外にする。進行方向順の並びが終端で折り返すため、
 * 区間の選び方が非ループ線と同じにならない。
 */
export const usePassedStation = (): Station | undefined => {
  const engine = useStore().get(rideGuidanceAtom);
  const mode = engine.mode;
  const recording = !!engine.observer;
  const location = useAtomValue(locationAtom);
  const stationsFromState = useAtomValue(stationsAtom);
  const selectedDirection = useAtomValue(selectedDirectionAtom);
  const currentStation = useAtomValue(stationAtom);
  const { isLoopLine } = useLoopLine();

  const latitude = location?.coords.latitude;
  const longitude = location?.coords.longitude;
  const accuracy = location?.coords.accuracy;
  const observedAt = location?.timestamp;

  const orderedStations = useMemo(() => {
    if (selectedDirection == null || isLoopLine) {
      return null;
    }
    const stations = dropEitherJunctionStation(
      stationsFromState,
      selectedDirection
    );
    return selectedDirection === 'INBOUND'
      ? stations
      : reverseStations(stations);
  }, [isLoopLine, selectedDirection, stationsFromState]);

  return useMemo(() => {
    if (
      !orderedStations ||
      !currentStation ||
      latitude == null ||
      longitude == null
    )
      return undefined;
    const reference = () =>
      findPassedStation(
        orderedStations,
        currentStation,
        latitude,
        longitude,
        accuracy,
        observedAt
      );
    if (mode === 'typescript' && !recording) return reference();
    const start = getCurrentStationIndex(orderedStations, currentStation);
    if (start < 0) return undefined;
    // A normal all-stops service needs no bridge call. End at the first
    // scheduled stop, preserving the junction order used by the route.
    let end = start + 1;
    while (
      end < orderedStations.length - 1 &&
      getIsPass(orderedStations[end], observedAt)
    )
      end++;
    if (end <= start + 1) return undefined;
    const sections = orderedStations.slice(start, end + 1);
    const offset = engine.query(
      {
        op: 'passed',
        point: { latitude, longitude },
        accuracy: accuracy ?? null,
        sections: sections.map(point),
      },
      () => {
        const station = reference();
        return station ? sections.indexOf(station) : -1;
      }
    );
    return sections[offset];
  }, [
    engine,
    mode,
    recording,
    accuracy,
    currentStation,
    latitude,
    longitude,
    observedAt,
    orderedStations,
  ]);
};
