import type { NotificationBatch } from './sensitiveNotificationMoudle';

const approach = { title: 'TrainLCD', body: 'approach' };
const arrival = { title: 'TrainLCD', body: 'arrival' };

function setup(os = 'android', currentState = 'active') {
  const native = jest.fn(async () => {});
  const schedule = jest.fn(
    async ({ identifier }: { identifier?: string }) => identifier ?? 'single'
  );
  const setHandler = jest.fn();
  let id = 0;
  jest.doMock('react-native', () => ({
    Platform: { OS: os, Version: '17' },
    NativeModules: {
      SensitiveNotificationModule: { sendNotification: native },
    },
    AppState: { currentState },
  }));
  jest.doMock('expo', () => ({ uuid: { v4: () => String(++id) } }));
  jest.doMock('expo-notifications', () => ({
    setNotificationHandler: setHandler,
    scheduleNotificationAsync: schedule,
  }));
  const { default: send } =
    require('./sensitiveNotificationMoudle') as typeof import('./sensitiveNotificationMoudle');
  const handler = setHandler.mock.calls[0][0];
  const batch: NotificationBatch = { isCurrent: () => true };
  return { send, native, schedule, handler, batch };
}

beforeEach(() => jest.useFakeTimers());
afterEach(() => {
  jest.useRealTimers();
  jest.clearAllMocks();
  jest.resetModules();
});

it('Android waits for foreground presentation only within a single decision', async () => {
  const { send, schedule, handler, batch } = setup();
  const first = send(approach, batch);
  const second = send(arrival, batch);
  await send({ title: 'TrainLCD', body: 'unrelated' });
  handler.handleSuccess('unrelated');
  expect(schedule).toHaveBeenCalledTimes(2);
  expect(schedule).toHaveBeenNthCalledWith(1, {
    identifier: '1',
    content: { ...approach, sound: true },
    trigger: null,
  });
  handler.handleSuccess('1');
  await first;
  expect(schedule).toHaveBeenNthCalledWith(3, {
    identifier: '2',
    content: { ...arrival, sound: true },
    trigger: null,
  });
  handler.handleSuccess('2');
  await second;
  expect(jest.getTimerCount()).toBe(0);
});

it('continues after a scheduling failure or a presentation error', async () => {
  const { send, schedule, handler, batch } = setup();
  schedule.mockRejectedValueOnce(new Error('schedule failed'));
  const first = send(approach, batch);
  const second = send(arrival, batch);
  await expect(first).rejects.toThrow('schedule failed');
  expect(schedule).toHaveBeenCalledTimes(2);
  handler.handleError('2');
  await second;
  expect(jest.getTimerCount()).toBe(0);
});

it('releases a missing callback and ignores late completion for a different request', async () => {
  const { send, schedule, handler, batch } = setup();
  const first = send(approach, batch);
  const second = send(arrival, batch);
  jest.advanceTimersByTime(3000);
  await first;
  expect(schedule).toHaveBeenCalledTimes(2);
  handler.handleSuccess('1');
  expect(jest.getTimerCount()).toBe(1);
  handler.handleSuccess('2');
  await second;
  expect(jest.getTimerCount()).toBe(0);
});

it('retires unsent notices when a manual correction or another service replaces the ride', async () => {
  const { send, schedule, handler, batch } = setup();
  const first = send(approach, batch);
  const second = send(arrival, batch);
  batch.isCurrent = () => false;
  handler.handleSuccess('1');
  await Promise.all([first, second]);
  expect(schedule).toHaveBeenCalledTimes(1);
});

it('does not wait for the foreground handler in the Android background', async () => {
  const { send, schedule, batch } = setup('android', 'background');
  await Promise.all([send(approach, batch), send(arrival, batch)]);
  expect(schedule).toHaveBeenCalledTimes(2);
  expect(jest.getTimerCount()).toBe(0);
});

it('submits both iOS time-sensitive requests in order without scheduling an Expo fallback', async () => {
  const { send, native, schedule, batch } = setup('ios');
  await Promise.all([send(approach, batch), send(arrival, batch)]);
  expect(native.mock.calls).toEqual([
    ['TrainLCD', 'approach'],
    ['TrainLCD', 'arrival'],
  ]);
  expect(schedule).not.toHaveBeenCalled();
});

it('checks the current setting before handing the queued arrival to iOS', async () => {
  const { send, native, schedule, batch } = setup('ios');
  let enabled = true;
  const beforeSend = jest.fn((current: boolean) => current && enabled);
  const first = send(approach, batch);
  const second = send(arrival, batch, beforeSend);
  expect(beforeSend).not.toHaveBeenCalled();
  enabled = false;
  await Promise.all([first, second]);
  expect(beforeSend).toHaveBeenCalledWith(true);
  expect(native.mock.calls).toEqual([['TrainLCD', 'approach']]);
  expect(schedule).not.toHaveBeenCalled();
});
