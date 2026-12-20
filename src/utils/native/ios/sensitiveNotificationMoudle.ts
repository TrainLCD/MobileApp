import { uuid } from 'expo';
import * as Notifications from 'expo-notifications';
import { AppState, NativeModules, Platform } from 'react-native';

const { SensitiveNotificationModule } = NativeModules;

const ELIGIBLE_PLATFORM =
  Platform.OS === 'ios' && Number.parseFloat(Platform.Version) >= 15.0;

type Message = { title: string; body: string };

// Only notices from the same decision wait for each other. An unrelated
// ride must never be blocked by a previous notification.
export type NotificationBatch = {
  isCurrent: () => boolean;
  pending?: Promise<unknown>;
};

const presented = new Map<string, () => void>();
const finish = (id: string) => presented.get(id)?.();

Notifications.setNotificationHandler({
  handleNotification: async () => ({
    shouldShowAlert: true,
    shouldPlaySound: true,
    shouldSetBadge: false,
    shouldShowBanner: true,
    shouldShowList: true,
  }),
  handleSuccess: finish,
  handleError: finish,
});

// Expo's Android foreground handler has a three-second deadline. If the
// activity backgrounds during scheduling, its callback may never reach JS.
const PRESENTATION_TIMEOUT_MS = 3000;

const schedule = async (
  { title, body }: Message,
  ordered: boolean
): Promise<unknown> => {
  if (ELIGIBLE_PLATFORM) {
    return SensitiveNotificationModule.sendNotification(title, body);
  }
  const content = { title, body, sound: true };
  if (
    !ordered ||
    Platform.OS !== 'android' ||
    AppState.currentState !== 'active'
  )
    return Notifications.scheduleNotificationAsync({ content, trigger: null });

  // Scheduling returns before the foreground handler presents the alert.
  // Register first so even a synchronous completion releases the next notice.
  const identifier = uuid.v4();
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await new Promise<string>((resolve, reject) => {
      const done = () => resolve(identifier);
      presented.set(identifier, done);
      timer = setTimeout(done, PRESENTATION_TIMEOUT_MS);
      Notifications.scheduleNotificationAsync({
        identifier,
        content,
        trigger: null,
      }).catch(reject);
    });
  } finally {
    clearTimeout(timer);
    presented.delete(identifier);
  }
};

const sendNotificationAsync = (
  message: Message,
  batch?: NotificationBatch,
  beforeSend?: (current: boolean) => boolean
): Promise<unknown> => {
  if (!batch) return schedule(message, false);
  const send = () => {
    // Let the publisher release an unsent reservation even when the
    // selection changed while waiting for the previous presentation.
    const current = batch.isCurrent();
    const enabled = beforeSend?.(current) ?? true;
    return enabled && current ? schedule(message, true) : Promise.resolve();
  };
  batch.pending = batch.pending ? batch.pending.then(send, send) : send();
  return batch.pending;
};

export default sendNotificationAsync;
