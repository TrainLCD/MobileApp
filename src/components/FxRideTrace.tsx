import { useIsFocused } from '@react-navigation/native';
import { atom, useAtomValue, useStore } from 'jotai';
import { useLayoutEffect } from 'react';
import { TransportType } from '~/@types/graphql';
import { useLoopLine } from '~/hooks/useLoopLine';
import { selectedLineAtom } from '~/store/atoms/line';
import { autoModeEnabledAtom } from '~/store/atoms/navigation';
import {
  currentStationVisitAtom,
  rideIdentityAtom,
  selectedBoundAtom,
  selectedDirectionAtom,
  stationAtom,
  stationsAtom,
} from '~/store/atoms/station';
import { telemetryEnabledAtom } from '~/store/atoms/telemetry';
import { measureRide, rideTransportAtom } from '~/utils/rideMetrics';
import { observeRide } from '~/utils/rideObservation';
import { describeRoute, endRideTrace, rideTrace } from '~/utils/rideTrace';

const eligible = atom(
  (get) =>
    get(telemetryEnabledAtom) &&
    !get(autoModeEnabledAtom) &&
    !!get(selectedBoundAtom) &&
    !!get(selectedDirectionAtom) &&
    !!get(stationAtom) &&
    get(stationsAtom).length > 0 &&
    (get(rideTransportAtom) === TransportType.Rail ||
      get(rideTransportAtom) === TransportType.Bus)
);

export function FxRideTrace() {
  const store = useStore();
  const enabled = useAtomValue(eligible);
  const focused = useIsFocused();
  useLayoutEffect(() => {
    let finish: (() => void) | undefined;
    const update = () => {
      if (store.get(eligible)) finish ??= measureRide(store);
      else {
        finish?.();
        finish = undefined;
        endRideTrace(store);
      }
    };
    const unsubscribe = store.sub(eligible, update);
    update();
    return () => {
      unsubscribe();
      finish?.();
      endRideTrace(store);
    };
  }, [store]);
  return enabled && focused ? <ActiveTrace /> : null;
}

function ActiveTrace() {
  const store = useStore();
  const { isLoopLine } = useLoopLine();
  const key = useAtomValue(rideIdentityAtom);
  const line = useAtomValue(selectedLineAtom);
  const station = useAtomValue(stationAtom);
  const visit = useAtomValue(currentStationVisitAtom);
  useLayoutEffect(() => {
    if (
      !store.get(eligible) ||
      key !== store.get(rideIdentityAtom) ||
      line !== store.get(selectedLineAtom) ||
      station !== store.get(stationAtom) ||
      visit !== store.get(currentStationVisitAtom)
    )
      return;
    const trace = rideTrace(store);
    const at = Date.now();
    if (!trace.routeSent) {
      trace.routeSent = true;
      const forward =
        store.get(selectedDirectionAtom) ===
        (isLoopLine ? 'OUTBOUND' : 'INBOUND');
      const visits = describeRoute(store.get(stationsAtom), forward, at);
      void observeRide(store, 'route', at, {
        isLoopLine,
        forward,
        visits: JSON.stringify(visits),
      });
    }
    if (trace.reported !== trace.context) {
      trace.reported = trace.context;
      void observeRide(store, 'visit', at, {
        visitSource: visit?.source ?? null,
      });
    }
  }, [store, isLoopLine, key, line, station, visit]);
  return null;
}
