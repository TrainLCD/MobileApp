import { useIsFocused } from '@react-navigation/native';
import { useAtomValue, useStore } from 'jotai';
import { useContext, useLayoutEffect, useRef } from 'react';
import { useIsAppActive } from '~/hooks/useIsAppActive';
import { latency, outputTime } from '~/lib/rideGuidance/timing';
import { RunningSettingsVisibleContext } from '~/providers/RunningSettingsContext';
import { telemetryEnabledAtom } from '~/store/atoms/telemetry';
import { observeRide } from '~/utils/rideObservation';
import type { CommonHeaderProps } from './Header.types';

type Props = {
  data: CommonHeaderProps;
  layout: 'landscape' | 'portrait' | 'square' | 'square_stops' | 'led';
  phase?: string;
  stationId?: number | null;
};
export function RideDisplayObservation(props: Props) {
  const enabled = useAtomValue(telemetryEnabledAtom);
  return enabled && props.data.selectedBound ? (
    <ActiveObservation {...props} />
  ) : null;
}

function ActiveObservation({ data, layout, phase, stationId }: Props) {
  const store = useStore();
  const focused = useIsFocused();
  const active = useIsAppActive();
  const state =
    phase ?? (data.firstStop ? 'DESTINATION' : data.headerState.split('_')[0]);
  const station =
    stationId !== undefined
      ? stationId
      : state === 'DESTINATION'
        ? null
        : state === 'CURRENT'
          ? data.currentStation.id
          : (data.displayNextStation ?? data.nextStation)?.id;
  const lineId = data.currentLine?.id ?? null;
  const trainTypeId = data.trainType?.typeId ?? null;
  const trainGroupId = data.trainType?.groupId ?? null;
  const boundId = data.selectedBound?.id ?? null;
  const settingsOpen = useContext(RunningSettingsVisibleContext);
  const visible = focused && active && !settingsOpen;
  const previous = useRef<string | null>(null);

  useLayoutEffect(() => {
    if (!visible) {
      if (previous.current !== null)
        observeRide(store, 'display_end', Date.now(), { layout });
      previous.current = null;
      return;
    }
    const snapshot = {
      layout,
      state,
      stationId: station ?? null,
      lineId,
      trainTypeId,
      trainGroupId,
      boundId,
    };
    const key = JSON.stringify(snapshot);
    if (previous.current === key) return;
    const reason = previous.current === null ? 'initial' : 'change';
    previous.current = key;
    const timing = outputTime(store, 'display', state, station);
    observeRide(store, 'display', Date.now(), {
      ...snapshot,
      reason,
      ...latency(store, reason === 'initial' ? undefined : timing),
    });
  }, [
    visible,
    store,
    state,
    station,
    lineId,
    trainTypeId,
    trainGroupId,
    boundId,
    layout,
  ]);

  useLayoutEffect(
    () => () => {
      if (previous.current !== null)
        observeRide(store, 'display_end', Date.now(), {});
      previous.current = null;
    },
    [store]
  );
  return null;
}
