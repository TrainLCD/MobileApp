import { useAtomValue, useStore } from 'jotai';
import { useEffect, useState } from 'react';
import { StyleSheet, View } from 'react-native';
import {
  activeObservationStationAtom,
  lastActualLabelAtom,
  observationStationAtom,
  pendingCancellationsAtom,
} from '~/store/atoms/observationStation';
import { pictureInPictureActiveAtom } from '~/store/atoms/pictureInPicture';
import { telemetryEnabledAtom } from '~/store/atoms/telemetry';
import { isJapanese, translate } from '~/translation';
import { type ActualStopMark, observeRide } from '~/utils/rideObservation';
import Button from './Button';
import Typography from './Typography';

const styles = StyleSheet.create({
  panel: {
    position: 'absolute',
    bottom: '4%',
    right: 8,
    zIndex: 20,
    elevation: 8,
    backgroundColor: '#252525',
    borderRadius: 8,
    padding: 6,
  },
  buttons: { flexDirection: 'row', gap: 4 },
  text: { color: 'white', textAlign: 'center' },
  action: { paddingHorizontal: 8, paddingVertical: 6 },
});

// Keep the normal guidance visible while an observer marks a stop.
export function RideMarkControls() {
  const store = useStore();
  const mark = useAtomValue(activeObservationStationAtom);
  const pip = useAtomValue(pictureInPictureActiveAtom);
  useEffect(() => {
    if (
      !mark &&
      store.get(observationStationAtom) &&
      !store.get(activeObservationStationAtom)
    )
      store.set(observationStationAtom, null);
  }, [store, mark]);
  const last = useAtomValue(lastActualLabelAtom);
  const pending = useAtomValue(pendingCancellationsAtom);
  const [sending, setSending] = useState(false);
  const enabled = useAtomValue(telemetryEnabledAtom);
  useEffect(() => {
    if (!enabled) store.set(pendingCancellationsAtom, []);
  }, [enabled, store]);
  const retry = enabled && pending[0];
  if ((!enabled && !last?.cancelLocal) || (!mark && !last && !retry) || pip)
    return null;

  const sendCancellation = async (targetLabelId: string) => {
    if (sending || !store.get(telemetryEnabledAtom)) return;
    setSending(true);
    try {
      const delivered = await observeRide(store, 'cancel_actual', Date.now(), {
        targetLabelId,
      });
      if (delivered) {
        store.set(pendingCancellationsAtom, (ids) =>
          ids.filter((id) => id !== targetLabelId)
        );
      } else if (store.get(telemetryEnabledAtom)) {
        store.set(pendingCancellationsAtom, (ids) =>
          ids.includes(targetLabelId) ? ids : [...ids, targetLabelId]
        );
      }
    } finally {
      setSending(false);
    }
  };
  const undo = () => {
    if (sending || !last || store.get(lastActualLabelAtom) !== last) return;
    last.cancelLocal?.();
    store.set(lastActualLabelAtom, null);
    if (last.linked && enabled) void sendCancellation(last.labelId);
    if (
      mark?.arrivalMarked &&
      store.get(activeObservationStationAtom) === mark &&
      last.kind === 'actual_arrival' &&
      last.stationId === mark.station.id &&
      last.visitId === mark.visitId
    )
      store.set(observationStationAtom, { ...mark, arrivalMarked: false });
  };
  const undoButton = (
    <>
      {last && (
        <Button style={styles.action} disabled={sending} onPress={undo}>
          {translate('undoActualMark')}
        </Button>
      )}
      {retry && (
        <Button
          style={styles.action}
          disabled={sending}
          onPress={() => void sendCancellation(retry)}
        >
          {translate('retryUndoActualMark')}
        </Button>
      )}
    </>
  );
  if (!mark) return <View style={styles.panel}>{undoButton}</View>;

  const record = (kind: ActualStopMark) => {
    if (
      store.get(activeObservationStationAtom) !== mark ||
      (kind === 'actual_arrival' && mark.arrivalMarked)
    )
      return;
    observeRide(store, kind, Date.now(), {
      ...(mark.visitId ? { visitId: mark.visitId } : {}),
      stationId: mark.station.id ?? null,
      stationName: mark.station.name ?? null,
      lineId: mark.station.line?.id ?? null,
      source: 'station_tap',
    });
    store.set(
      observationStationAtom,
      kind === 'actual_arrival' ? { ...mark, arrivalMarked: true } : null
    );
  };
  return (
    <View style={styles.panel}>
      <Typography style={styles.text}>
        {isJapanese
          ? mark.station.name
          : mark.station.nameRoman || mark.station.name}
      </Typography>
      <View style={styles.buttons}>
        <Button
          style={styles.action}
          disabled={mark.arrivalMarked}
          onPress={() => record('actual_arrival')}
        >
          {translate('markObservedArrival')}
        </Button>
        <Button
          style={styles.action}
          onPress={() => record('actual_departure')}
        >
          {translate('markObservedDeparture')}
        </Button>
        <Button
          style={styles.action}
          onPress={() => store.set(observationStationAtom, null)}
        >
          {translate('close')}
        </Button>
      </View>
      {undoButton}
    </View>
  );
}
