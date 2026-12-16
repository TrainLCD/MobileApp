import { useAtomValue, useStore } from 'jotai';
import { useEffect, useState } from 'react';
import { StyleSheet } from 'react-native';
import {
  lastActualLabelAtom,
  pendingCancellationsAtom,
} from '~/store/atoms/actualLabel';
import { telemetryEnabledAtom } from '~/store/atoms/telemetry';
import { translate } from '~/translation';
import { observeRide } from '~/utils/rideObservation';
import Button from './Button';

const styles = StyleSheet.create({
  action: { paddingHorizontal: 8, paddingVertical: 6 },
});

export function ImuMarkUndo() {
  const store = useStore();
  const last = useAtomValue(lastActualLabelAtom);
  const pending = useAtomValue(pendingCancellationsAtom);
  const [sending, setSending] = useState(false);
  const enabled = useAtomValue(telemetryEnabledAtom);
  useEffect(() => {
    if (!enabled) store.set(pendingCancellationsAtom, []);
  }, [enabled, store]);
  const retry = enabled && pending[0];
  if (!last && !retry) return null;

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
  return undoButton;
}
