import { useAtomValue, useStore } from 'jotai';
import { useEffect } from 'react';
import { StyleSheet, View } from 'react-native';
import {
  activeObservationStationAtom,
  observationStationAtom,
} from '~/store/atoms/observationStation';
import { pictureInPictureActiveAtom } from '~/store/atoms/pictureInPicture';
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
  if (!mark || pip) return null;

  const record = (kind: ActualStopMark) => {
    if (
      store.get(activeObservationStationAtom) !== mark ||
      (kind === 'actual_arrival' && mark.arrivalMarked)
    )
      return;
    observeRide(store, kind, Date.now(), {
      stationId: mark.station.id ?? null,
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
    </View>
  );
}
