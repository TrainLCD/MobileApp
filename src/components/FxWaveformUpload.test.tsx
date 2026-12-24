import { act, render } from '@testing-library/react-native';
import { createStore, Provider } from 'jotai';
import { STORAGE_KEYS } from '~/constants/storage';
import {
  clearWaveformQueues,
  legacyWaveformQueue,
  queueLength,
  restoreWaveformQueues,
  saveWaveformChunk,
  saveWaveformRetry,
  type WaveformChunk,
  waveformObservationQueue,
  waveformQueue,
} from '~/lib/rideWaveform';
import { storage } from '~/lib/storage';
import tuningState from '~/store/atoms/tuning';
import { FxWaveformUpload } from './FxWaveformUpload';

jest.mock('~/utils/isDevApp', () => ({ isDevApp: true, isCanaryApp: true }));
jest.mock('~/utils/telemetryConfig', () => ({
  isTelemetryEnabledByBuild: true,
}));

const context: WaveformChunk['context'] = {
  sessionId: 'recording',
  device: 'phone',
  platform: 'android',
  appVersion: 'test',
  channel: 'canary',
};
function batch(sequence: number): WaveformChunk {
  return {
    context,
    timestamp: 10000 + sequence,
    properties: {
      captureId: 'capture',
      sequence,
      final: false,
      samples: '[["pressure",10000,2.5,1001.25]]',
    },
    observation: {
      timestamp: 12345 + sequence,
      properties: {
        kind: 'waveform',
        sequence: 44 + sequence,
        batch: sequence,
      },
    },
  };
}
const legacy = legacyWaveformQueue();
const waves = waveformQueue();
const observations = waveformObservationQueue();
function saveLegacyBatch(sequence: number) {
  const { context, timestamp, properties } = batch(sequence);
  const key = `${String(timestamp).padStart(15, '0')}-capture-${sequence}`;
  legacy.set(key, JSON.stringify({ context, timestamp, properties }));
  return key;
}

function interruptAfterWaveformReceipt(sequence: number) {
  const chunk = batch(sequence);
  saveWaveformChunk(chunk);
  const key = waves
    .getAllKeys()
    .find((k) => k.endsWith(`-capture-${sequence}`));
  if (!key) throw new Error('Missing stored waveform');
  observations.set(
    key,
    JSON.stringify({
      context,
      observation: chunk.observation,
      waveformConfirmed: true,
    })
  );
}

function keepUnsplitBatch() {
  const chunk = batch(0);
  saveWaveformChunk(chunk);
  const key = waves.getAllKeys()[0];
  observations.set(
    key,
    JSON.stringify({
      context,
      observation: chunk.observation,
      waveformConfirmed: false,
    })
  );
  const original = waves.set.bind(waves);
  jest.spyOn(waves, 'set').mockImplementation((k, value) => {
    if (k === key) throw new Error('full');
    original(k, value);
  });
  return key;
}

const response = (sendRideWaveform: boolean, sessionId = 'recording') =>
  ({
    ok: true,
    json: async () => ({
      data: { sendRideWaveform, sendInteractionEvent: { sessionId } },
    }),
  }) as Response;
const requests = () =>
  jest
    .mocked(fetch)
    .mock.calls.map(([, init]) => JSON.parse(String(init?.body)).variables);

async function mount(hydrated = true) {
  const store = createStore();
  const consent = (telemetryEnabled: boolean) => {
    storage.set(STORAGE_KEYS.TELEMETRY_ENABLED, String(telemetryEnabled));
    store.set(tuningState, (prev) => ({ ...prev, telemetryEnabled }));
  };
  if (hydrated) consent(true);
  const view = render(
    <Provider store={store}>
      <FxWaveformUpload baseUrl="https://test.invalid" token="test" />
    </Provider>
  );
  await act(async () => {});
  return { consent, unmount: view.unmount };
}

beforeEach(() => {
  jest.useFakeTimers();
  jest.spyOn(global, 'fetch').mockResolvedValue(response(true));
});
afterEach(() => {
  clearWaveformQueues();
  storage.remove(STORAGE_KEYS.TELEMETRY_ENABLED);
  jest.restoreAllMocks();
  jest.useRealTimers();
  jest.clearAllMocks();
});

it('delivers later waves immediately and retries only the unmatched observation after a restart', async () => {
  saveWaveformChunk(batch(0));
  saveWaveformChunk(batch(1));
  jest.mocked(fetch).mockResolvedValueOnce(response(true, 'other'));
  const first = await mount();
  expect(requests().map((r) => r.input.sequence)).toEqual([0, 1]);
  expect(waves.length).toBe(0);
  expect(observations.length).toBe(1);
  const saved = observations.getString(observations.getAllKeys()[0]) ?? '';
  expect(JSON.parse(saved)).toEqual({
    context,
    observation: batch(0).observation,
    waveformConfirmed: true,
  });
  first.unmount();
  const next = await mount(false);
  expect(fetch).toHaveBeenCalledTimes(2);
  expect(observations.length).toBe(1);
  await act(async () => next.consent(true));
  expect(requests()[2]).toEqual({ observation: requests()[0].observation });
  expect(observations.length).toBe(0);
  expect(legacy.length).toBe(0);
  next.unmount();
});

it('retries only the waveform after an observation receipt survives a restart', async () => {
  saveWaveformChunk(batch(2));
  jest.mocked(fetch).mockResolvedValueOnce(response(false));
  const first = await mount();
  expect(observations.length).toBe(0);
  expect(waves.length).toBe(1);
  first.unmount();
  const next = await mount();
  expect(requests()[1]).toEqual({ input: requests()[0].input });
  expect(waves.length).toBe(0);
  next.unmount();
});

it('retries both fields independently after a lost response without blocking new waves', async () => {
  saveWaveformChunk(batch(0));
  jest.mocked(fetch).mockRejectedValueOnce(new Error('offline'));
  const view = await mount();
  expect([waves.length, observations.length]).toEqual([1, 1]);
  jest.mocked(fetch).mockResolvedValue(response(true, 'other'));
  await act(async () => jest.advanceTimersByTime(10_000));
  const [pair, ...retries] = requests();
  expect(retries).toEqual(
    expect.arrayContaining([
      { input: pair.input },
      { observation: pair.observation },
    ])
  );
  expect([waves.length, observations.length]).toEqual([0, 1]);
  saveWaveformChunk(batch(1));
  await act(async () => jest.advanceTimersByTime(0));
  expect(requests().at(-1)?.input.sequence).toBe(1);
  expect([waves.length, observations.length]).toEqual([0, 2]);
  view.unmount();
});

it('aborts both sends and never restores a late receipt after opt-out and re-enabling', async () => {
  saveWaveformChunk(batch(0));
  jest.mocked(fetch).mockResolvedValueOnce(response(true, 'other'));
  const first = await mount();
  first.unmount();
  saveWaveformChunk(batch(1));
  const pending: ((response: Response) => void)[] = [];
  jest
    .mocked(fetch)
    .mockImplementation(() => new Promise((resolve) => pending.push(resolve)));
  const next = await mount();
  const signals = jest
    .mocked(fetch)
    .mock.calls.slice(1)
    .map(([, init]) => init?.signal);
  expect(signals).toHaveLength(2);
  await act(async () => {
    next.consent(false);
    next.consent(true);
    for (const resolve of pending) resolve(response(true, 'other'));
  });
  expect(signals.every((signal) => signal?.aborted)).toBe(true);
  expect([legacy.length, waves.length, observations.length]).toEqual([0, 0, 0]);
  await act(async () => jest.advanceTimersByTime(120_000));
  expect(fetch).toHaveBeenCalledTimes(3);
  next.unmount();
});

it('keeps paired data out of reach of the v1 sender but imports older raw rows', async () => {
  const { context, timestamp, properties } = batch(0);
  const old = { context, timestamp, properties };
  legacy.set('000000000010000-capture-0', JSON.stringify(old));
  saveWaveformChunk(batch(1));
  expect(legacy.id).toBe('ride-waveforms-v1');
  expect(waves.id).not.toBe(legacy.id);
  expect(observations.id).not.toBe(legacy.id);
  const readable = legacy.getAllKeys().flatMap((key) => {
    const chunk = JSON.parse(legacy.getString(key) ?? '');
    expect(chunk.observation).toBeUndefined();
    expect(chunk.context.sessionId).toBeTruthy();
    expect(typeof chunk.properties.samples).toBe('string');
    try {
      JSON.parse(chunk.properties.samples);
      return [chunk];
    } catch {
      return [];
    }
  });
  expect(readable).toEqual([old]);
  const view = await mount();
  expect(requests().map((r) => r.input.sequence)).toEqual([0, 1]);
  expect(requests()[0]).not.toHaveProperty('observation');
  expect(requests()[1].observation.properties.batch).toBe(1);
  expect([legacy.length, waves.length, observations.length]).toEqual([0, 0, 0]);
  view.unmount();
});

it.each([false, true])(
  'keeps raw v1 batches readable offline and reconciles a v1 acknowledgement (%s)',
  async (ackedInV1) => {
    const { context, timestamp, properties } = batch(0);
    const key = '000000000010000-capture-0';
    const raw = JSON.stringify({ context, timestamp, properties });
    legacy.set(key, raw);
    jest.mocked(fetch).mockResolvedValueOnce(response(false));
    const first = await mount();
    first.unmount();
    expect(legacy.getAllKeys()).toEqual([key]);
    expect(legacy.getString(key)).toBe(raw);
    expect(requests().map((r) => r.input.sequence)).toEqual([0]);

    if (ackedInV1) legacy.remove(key);
    const next = await mount();
    expect(requests().map((r) => r.input.sequence)).toEqual(
      ackedInV1 ? [0] : [0, 0]
    );
    expect([legacy.length, waves.length]).toEqual([0, 0]);
    next.unmount();
  }
);

it('retains the raw v1 batch and protects a paired batch across a rollback', async () => {
  const { context, timestamp, properties } = batch(0);
  const key = '000000000010000-capture-0';
  const raw = JSON.stringify({ context, timestamp, properties });
  legacy.set(key, raw);
  const paired = '000000000010001-capture-1';
  legacy.set(paired, JSON.stringify(batch(1)));
  jest.mocked(fetch).mockResolvedValueOnce(response(false));
  const first = await mount();
  first.unmount();
  expect(legacy.getString(key)).toBe(raw);
  expect(legacy.contains(paired)).toBe(false);
  expect(legacy.length).toBe(2);
  expect(waves.getString(paired)).toBe(JSON.stringify(batch(1)));

  legacy.remove(key);
  const next = await mount();
  expect(requests().map((r) => r.input.sequence)).toEqual([0, 1]);
  expect(requests()[1].observation.properties.batch).toBe(1);
  expect([legacy.length, waves.length, observations.length]).toEqual([0, 0, 0]);
  next.unmount();
});

it('evicts the oldest raw batch across both versions at the shared limit', async () => {
  const { context, timestamp, properties } = batch(0);
  const key = '000000000010000-capture-0';
  legacy.set(key, JSON.stringify({ context, timestamp, properties }));
  jest.mocked(fetch).mockResolvedValueOnce(response(false));
  const first = await mount();
  first.unmount();
  for (let i = 1; i < 360; i++) saveWaveformChunk(batch(i));
  expect(legacy.contains(key)).toBe(true);
  saveWaveformChunk(batch(360));
  expect(legacy.contains(key)).toBe(false);
  expect(waves.length).toBe(360);
});

it.each(['rollback', 'capture'])(
  'counts only unacknowledged waves at the shared limit after an interrupted split (%s)',
  async (source) => {
    saveWaveformChunk(batch(0));
    interruptAfterWaveformReceipt(1);
    for (let i = 2; i < 360; i++) saveWaveformChunk(batch(i));
    if (source === 'rollback') saveLegacyBatch(360);
    else saveWaveformChunk(batch(360));

    const view = await mount();
    const sent = requests().flatMap((r) => (r.input ? [r.input.sequence] : []));
    expect(sent).toHaveLength(360);
    expect(sent[0]).toBe(0);
    expect(sent.at(-1)).toBe(360);
    expect(sent).not.toContain(1);
    expect(
      requests().filter((r) => r.observation?.properties.batch === 1)
    ).toHaveLength(1);
    expect([legacy.length, waves.length, observations.length]).toEqual([
      0, 0, 0,
    ]);
    view.unmount();
  }
);

it('respects withdrawal in v1 even if v1 re-enabled telemetry and recorded new rows', async () => {
  saveWaveformChunk(batch(0));
  jest.mocked(fetch).mockResolvedValueOnce(response(true, 'other'));
  const first = await mount();
  first.unmount();
  saveWaveformChunk(batch(1));
  expect([waves.length, observations.length]).toEqual([1, 1]);
  legacy.clearAll();
  const { context, timestamp, properties } = batch(2);
  legacy.set(
    '000000000010002-capture-2',
    JSON.stringify({ context, timestamp, properties })
  );
  const next = await mount();
  expect(requests().map((r) => r.input?.sequence)).toEqual([0, 2]);
  expect([legacy.length, waves.length, observations.length]).toEqual([0, 0, 0]);
  next.unmount();
});

it('does not reread the companion backlog on each eviction after recovery', () => {
  for (let i = 0; i < 360; i++) {
    const chunk = batch(i);
    saveWaveformChunk(chunk);
    const key = `${String(chunk.timestamp).padStart(15, '0')}-capture-${i}`;
    saveWaveformRetry(key, chunk, undefined);
  }
  restoreWaveformQueues();
  const read = jest.spyOn(observations, 'getString');
  saveWaveformChunk(batch(360));
  saveWaveformChunk(batch(361));
  expect(read).not.toHaveBeenCalled();
  expect([waves.length, observations.length]).toEqual([360, 360]);
});

it('preserves pending observation retries independently of 360 new offline waveform batches', async () => {
  saveWaveformChunk(batch(0));
  jest.mocked(fetch).mockResolvedValueOnce(response(true, 'other'));
  const first = await mount();
  first.unmount();
  for (let i = 1; i <= 361; i++) saveWaveformChunk(batch(i));
  expect(waves.length).toBe(360);
  expect(observations.length).toBe(1);
  const next = await mount();
  expect(requests()).toContainEqual({ observation: requests()[0].observation });
  expect([legacy.length, waves.length, observations.length]).toEqual([0, 0, 0]);
  next.unmount();
});

it('keeps a v1 batch through a failed migration and retries without crashing guidance', async () => {
  const { context, timestamp, properties } = batch(0);
  const key = '000000000010000-capture-0';
  legacy.set(key, JSON.stringify({ context, timestamp, properties }));
  jest.spyOn(waves, 'set').mockImplementationOnce(() => {
    throw new Error('full');
  });
  const view = await mount();
  expect(legacy.contains(key)).toBe(true);
  expect(fetch).not.toHaveBeenCalled();
  await act(async () => jest.advanceTimersByTime(10_000));
  expect(fetch).toHaveBeenCalledTimes(1);
  expect(requests()[0].input).toMatchObject({ ...context, sequence: 0 });
  expect([legacy.length, waves.length]).toEqual([0, 0]);
  view.unmount();
});

it('drains readable v1 batches when the index stays unwritable, including after a network retry', async () => {
  const first = saveLegacyBatch(0);
  const second = saveLegacyBatch(1);
  jest.spyOn(waves, 'set').mockImplementation(() => {
    throw new Error('full');
  });
  jest.mocked(fetch).mockResolvedValueOnce(response(false));
  const view = await mount();
  expect(fetch).not.toHaveBeenCalled();
  await act(async () => jest.advanceTimersByTime(10_000));
  expect(requests().map((r) => r.input.sequence)).toEqual([0]);
  expect(legacy.contains(first)).toBe(true);
  expect(legacy.contains(second)).toBe(true);
  await act(async () => jest.advanceTimersByTime(10_000));
  expect(requests().map((r) => r.input.sequence)).toEqual([0, 1, 0]);
  expect(requests()[2]).toEqual(requests()[0]);
  expect([legacy.length, waves.length, observations.length]).toEqual([0, 0, 0]);
  view.unmount();
});

it('retries the original pair if storage fills during a split and stays full at restart', async () => {
  saveLegacyBatch(0);
  const chunk = batch(1);
  saveWaveformChunk(chunk);
  const key = waves.getAllKeys()[0];
  observations.set(
    key,
    JSON.stringify({
      context,
      observation: chunk.observation,
      waveformConfirmed: false,
    })
  );
  jest.spyOn(waves, 'set').mockImplementation(() => {
    throw new Error('full');
  });
  const view = await mount();
  await act(async () => jest.advanceTimersByTime(10_000));
  expect(requests().map((r) => r.input.sequence)).toEqual([0, 1]);
  expect(requests()[1].observation.properties.batch).toBe(1);
  expect([legacy.length, waves.length, observations.length]).toEqual([0, 0, 0]);
  view.unmount();
});

it('rebuilds a temporary v1 index without duplicating it when storage recovers', async () => {
  const key = saveLegacyBatch(0);
  saveWaveformChunk(batch(1));
  saveLegacyBatch(2);
  jest.spyOn(waves, 'set').mockImplementationOnce(() => {
    throw new Error('full');
  });
  jest.mocked(fetch).mockResolvedValueOnce(response(false));
  const first = await mount();
  await act(async () => jest.advanceTimersByTime(10_000));
  expect(legacy.contains(key)).toBe(true);
  first.unmount();
  const next = await mount();
  expect(requests().map((r) => r.input.sequence)).toEqual([0, 0, 1, 2]);
  expect([legacy.length, waves.length, observations.length]).toEqual([0, 0, 0]);
  next.unmount();
});

it.each(['rollback', 'capture'])(
  'preserves the separate observation when a failed split loses its waveform to the cap (%s)',
  async (source) => {
    const key = keepUnsplitBatch();
    for (let i = 1; i < 360; i++) saveWaveformChunk(batch(i));
    if (source === 'rollback') saveLegacyBatch(360);
    else saveWaveformChunk(batch(360));
    restoreWaveformQueues();
    expect(waves.length).toBe(360);
    expect(waves.contains(key)).toBe(false);
    expect(observations.contains(key)).toBe(true);

    const view = await mount();
    const sent = requests().filter(
      (r) => r.observation?.properties.batch === 0
    );
    expect(sent).toHaveLength(1);
    expect(sent[0]).not.toHaveProperty('input');
    expect(requests().filter((r) => r.input)).toHaveLength(360);
    expect([legacy.length, waves.length, observations.length]).toEqual([
      0, 0, 0,
    ]);
    view.unmount();
  }
);

it.each([false, true])(
  'waits for the paired request if its waveform is evicted in flight (acknowledged: %s)',
  async (acknowledged) => {
    const key = keepUnsplitBatch();
    let finish: ((res: Response) => void) | undefined;
    jest.mocked(fetch).mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        })
    );
    const view = await mount();
    for (let i = 1; i <= 360; i++) saveWaveformChunk(batch(i));
    expect(waves.contains(key)).toBe(false);
    expect(observations.contains(key)).toBe(true);
    await act(async () => jest.advanceTimersByTime(10_000));
    expect(fetch).toHaveBeenCalledTimes(1);
    await act(async () =>
      finish?.(acknowledged ? response(true) : response(false, 'other'))
    );
    await act(async () => jest.advanceTimersByTime(10_000));
    const sent = requests().filter(
      (r) => r.observation?.properties.batch === 0
    );
    expect(sent).toHaveLength(acknowledged ? 1 : 2);
    expect(sent[0].input.sequence).toBe(0);
    if (!acknowledged)
      expect(sent[1]).toEqual({ observation: sent[0].observation });
    expect([legacy.length, waves.length, observations.length]).toEqual([
      0, 0, 0,
    ]);
    view.unmount();
  }
);

it.each(['waveform', 'observation'])(
  'persists a partial %s receipt even when the original pair cannot be rewritten',
  async (field) => {
    keepUnsplitBatch();
    jest
      .mocked(fetch)
      .mockResolvedValueOnce(
        field === 'waveform' ? response(true, 'other') : response(false)
      );
    const first = await mount();
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(queueLength(observations)).toBe(field === 'waveform' ? 1 : 0);
    first.unmount();
    const next = await mount();
    await act(async () => jest.advanceTimersByTime(10_000));
    const remaining = field === 'waveform' ? 'observation' : 'input';
    const [pair, retry] = requests();
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(retry).toEqual({ [remaining]: pair[remaining] });
    expect([legacy.length, waves.length, observations.length]).toEqual([
      0, 0, 0,
    ]);
    next.unmount();
  }
);

it('sends other observations while a stored pair is waiting for a reply', async () => {
  keepUnsplitBatch();
  interruptAfterWaveformReceipt(1);
  let finish: ((res: Response) => void) | undefined;
  jest.mocked(fetch).mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      })
  );
  const view = await mount();
  expect(requests().map((r) => r.observation.properties.batch)).toEqual([0, 1]);
  expect(requests()[1]).not.toHaveProperty('input');
  await act(async () => finish?.(response(true)));
  expect([legacy.length, waves.length, observations.length]).toEqual([0, 0, 0]);
  view.unmount();
});

it.each(['waveform', 'observation'])(
  'retries only the unconfirmed field if both stores reject writes after %s acceptance',
  async (field) => {
    keepUnsplitBatch();
    jest.spyOn(observations, 'set').mockImplementation(() => {
      throw new Error('full');
    });
    jest
      .mocked(fetch)
      .mockResolvedValueOnce(
        field === 'waveform' ? response(true, 'other') : response(false)
      );
    const view = await mount();
    await act(async () => jest.advanceTimersByTime(10_000));
    const [pair, retry] = requests();
    const remaining = field === 'waveform' ? 'observation' : 'input';
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(retry).toEqual({ [remaining]: pair[remaining] });
    expect([legacy.length, waves.length, observations.length]).toEqual([
      0, 0, 0,
    ]);
    view.unmount();
  }
);

it('excludes observation receipts from the 360 independent retry slots after restart', async () => {
  const key = keepUnsplitBatch();
  saveWaveformRetry(key, batch(0), 'observation');
  restoreWaveformQueues();
  for (let i = 1; i <= 360; i++) {
    const chunk = batch(i);
    const pending = `${String(chunk.timestamp).padStart(15, '0')}-capture-${i}`;
    saveWaveformChunk(chunk);
    expect(saveWaveformRetry(pending, chunk, 'waveform')).toBe(true);
    waves.remove(pending);
  }
  expect(queueLength(observations)).toBe(360);
  const view = await mount();
  const sent = requests()
    .filter((r) => r.observation)
    .map((r) => r.observation.properties.batch);
  expect(sent).toEqual(Array.from({ length: 360 }, (_, i) => i + 1));
  expect(
    requests()
      .filter((r) => r.input)
      .map((r) => r.input.sequence)
  ).toEqual([0]);
  expect([legacy.length, waves.length, observations.length]).toEqual([0, 0, 0]);
  view.unmount();
});

it.each(['restored', 'retry', 'interrupted', 'new', 'accepted'])(
  'distinguishes expired observations from unsent pairs across restarts (%s)',
  async (source) => {
    const key = keepUnsplitBatch();
    if (source === 'restored') restoreWaveformQueues();
    if (source !== 'restored' && source !== 'interrupted')
      observations.remove(key);
    for (let i = 1; i <= 360; i++) {
      const chunk = batch(i);
      const pending = `${String(chunk.timestamp).padStart(15, '0')}-capture-${i}`;
      if (source === 'interrupted' && i === 360) {
        // The process stopped after writing the receipt but before trimming.
        interruptAfterWaveformReceipt(i);
        break;
      }
      saveWaveformChunk(chunk);
      saveWaveformRetry(pending, chunk, 'waveform');
      waves.remove(pending);
    }
    if (source === 'retry') saveWaveformRetry(key, batch(0), undefined);
    if (source === 'accepted') saveWaveformRetry(key, batch(0), 'waveform');
    restoreWaveformQueues();
    expect(queueLength(observations)).toBe(360);
    expect(waves.contains(key)).toBe(source !== 'accepted');
    const view = await mount();
    const sent = requests();
    expect(sent.filter((r) => r.input).map((r) => r.input.sequence)).toEqual(
      source === 'accepted' ? [] : [0]
    );
    const expected = Array.from({ length: 360 }, (_, i) => i + 1);
    if (source === 'new') expected.unshift(0);
    expect(
      sent
        .filter((r) => r.observation)
        .map((r) => r.observation.properties.batch)
    ).toEqual(expected);
    expect([legacy.length, waves.length, observations.length]).toEqual([
      0, 0, 0,
    ]);
    view.unmount();
  }
);

it('keeps the companion when a write listener fails after the split was stored', async () => {
  const chunk = batch(0);
  saveWaveformChunk(chunk);
  const key = waves.getAllKeys()[0];
  const original = waves.set.bind(waves);
  jest.spyOn(waves, 'set').mockImplementationOnce((key, value) => {
    original(key, value);
    throw new Error('listener');
  });
  saveWaveformRetry(key, chunk, undefined);
  const next = await mount();
  expect(requests()).toHaveLength(2);
  expect(requests().filter((r) => r.input)).toHaveLength(1);
  expect(requests().filter((r) => r.observation)).toHaveLength(1);
  expect([legacy.length, waves.length, observations.length]).toEqual([0, 0, 0]);
  next.unmount();
});

it('includes unwritable v1 indexes in the shared limit and clears them on revocation', async () => {
  const oldest = saveLegacyBatch(0);
  const next = saveLegacyBatch(1);
  for (let i = 2; i < 360; i++) saveWaveformChunk(batch(i));
  const original = waves.set.bind(waves);
  jest.spyOn(waves, 'set').mockImplementation((key, value) => {
    if (value === true) throw new Error('full');
    original(key, value);
  });
  const view = await mount();
  saveWaveformChunk(batch(360));
  expect(legacy.contains(oldest)).toBe(false);
  expect(legacy.contains(next)).toBe(true);
  await act(async () => {
    view.consent(false);
    view.consent(true);
    jest.advanceTimersByTime(20_000);
  });
  expect(fetch).not.toHaveBeenCalled();
  expect([legacy.length, waves.length, observations.length]).toEqual([0, 0, 0]);
  view.unmount();
});

it.each([false, true])(
  'resumes a split interrupted before updating its source row (waveform confirmed: %s)',
  async (waveformConfirmed) => {
    const chunk = batch(0);
    saveWaveformChunk(chunk);
    const key = waves.getAllKeys()[0];
    observations.set(
      key,
      JSON.stringify({
        context,
        observation: chunk.observation,
        waveformConfirmed,
      })
    );
    const view = await mount();
    expect(requests().filter((r) => r.observation)).toHaveLength(1);
    expect(requests().filter((r) => r.input)).toHaveLength(
      waveformConfirmed ? 0 : 1
    );
    expect([legacy.length, waves.length, observations.length]).toEqual([
      0, 0, 0,
    ]);
    view.unmount();
  }
);

it('does not let a cancelled fetch block a new consent interval', async () => {
  saveWaveformChunk(batch(0));
  let finish: ((res: Response) => void) | undefined;
  jest.mocked(fetch).mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      })
  );
  const view = await mount();
  await act(async () => {
    view.consent(false);
    view.consent(true);
    saveWaveformChunk(batch(1));
    jest.advanceTimersByTime(0);
  });
  expect(requests().map((r) => r.input.sequence)).toEqual([0, 1]);
  await act(async () => finish?.(response(true, 'other')));
  expect([legacy.length, waves.length, observations.length]).toEqual([0, 0, 0]);
  view.unmount();
});

it('does not resurrect a batch evicted while its acknowledgement was in flight', async () => {
  saveWaveformChunk(batch(0));
  let finish: ((res: Response) => void) | undefined;
  jest.mocked(fetch).mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      })
  );
  const view = await mount();
  for (let i = 1; i <= 360; i++) saveWaveformChunk(batch(i));
  await act(async () => finish?.(response(false, 'other')));
  expect([waves.length, observations.length]).toEqual([360, 0]);
  expect(waves.getAllKeys().some((k) => k.endsWith('-capture-0'))).toBe(false);
  view.unmount();
});

it('bounds the companion backlog separately and keeps original batch numbers', async () => {
  for (let i = 0; i < 360; i++) saveWaveformChunk(batch(i));
  jest.mocked(fetch).mockResolvedValue(response(true, 'other'));
  const view = await mount();
  saveWaveformChunk(batch(360));
  await act(async () => jest.advanceTimersByTime(0));
  const keys = observations.getAllKeys().sort();
  expect(waves.length).toBe(0);
  expect(keys).toHaveLength(360);
  expect(keys[0]).toMatch(/-capture-1$/);
  expect(keys.at(-1)).toMatch(/-capture-360$/);
  view.unmount();
});

it('purges both queues and older rows at startup when consent was revoked', async () => {
  saveWaveformChunk(batch(0));
  jest.mocked(fetch).mockResolvedValueOnce(response(true, 'other'));
  const first = await mount();
  first.unmount();
  saveWaveformChunk(batch(1));
  legacy.set('000000000010002-capture-2', JSON.stringify(batch(2)));
  storage.set(STORAGE_KEYS.TELEMETRY_ENABLED, 'false');
  const next = await mount(false);
  expect([legacy.length, waves.length, observations.length]).toEqual([0, 0, 0]);
  await act(async () => next.consent(true));
  expect(fetch).toHaveBeenCalledTimes(1);
  next.unmount();
});

it('splits an unacknowledged pair when the combined request times out', async () => {
  saveWaveformChunk(batch(0));
  jest
    .mocked(fetch)
    .mockImplementationOnce(
      (_url, init) =>
        new Promise((_resolve, reject) =>
          init?.signal?.addEventListener('abort', () =>
            reject(new Error('timeout'))
          )
        )
    );
  const view = await mount();
  await act(async () => jest.advanceTimersByTime(30_000));
  expect(jest.mocked(fetch).mock.calls[0][1]?.signal?.aborted).toBe(true);
  expect([waves.length, observations.length]).toEqual([1, 1]);
  await act(async () => jest.advanceTimersByTime(10_000));
  const [pair, ...retries] = requests();
  expect(retries).toHaveLength(2);
  expect(retries).toEqual(
    expect.arrayContaining([
      { input: pair.input },
      { observation: pair.observation },
    ])
  );
  expect([legacy.length, waves.length, observations.length]).toEqual([0, 0, 0]);
  view.unmount();
});
