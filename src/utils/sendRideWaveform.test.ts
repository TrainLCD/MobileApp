import type { WaveformChunk } from '~/lib/rideWaveform';
import { sendRideWaveform, sendWaveformObservation } from './sendRideWaveform';

const chunk: WaveformChunk = {
  context: {
    sessionId: 'ride',
    device: 'phone',
    appVersion: 'test',
    channel: 'canary',
    platform: 'ios',
  },
  properties: {
    captureId: 'capture',
    sequence: 7,
    final: true,
    samples: '[["pressure",10000,2.5,1001.25]]',
  },
  timestamp: 10000,
};

afterEach(() => jest.restoreAllMocks());

it('sends native JSON with the original session and accepts only a confirmed write', async () => {
  const fetchMock = jest.spyOn(global, 'fetch').mockResolvedValue({
    ok: true,
    json: async () => ({ data: { sendRideWaveform: true } }),
  } as Response);
  const signal = new AbortController().signal;
  expect(
    await sendRideWaveform('https://test.invalid', 'test', chunk, signal)
  ).toBe(true);
  const [url, init] = fetchMock.mock.calls[0];
  expect(url).toBe('https://test.invalid/graphql');
  expect(init?.signal).toBe(signal);
  const request = JSON.parse(String(init?.body));
  expect(request.variables.input).toEqual({
    ...chunk.context,
    ...chunk.properties,
    version: 1,
    timestamp: 10000,
    samples: [['pressure', 10000, 2.5, 1001.25]],
  });
  for (const json of [
    { data: { sendRideWaveform: false } },
    { data: { sendRideWaveform: true }, errors: [{ message: 'failed' }] },
    {},
  ]) {
    fetchMock.mockResolvedValueOnce({
      ok: true,
      json: async () => json,
    } as Response);
    expect(
      await sendRideWaveform('https://test.invalid', 'test', chunk, signal)
    ).toBe(false);
  }
});

const observation = {
  timestamp: 12345,
  properties: { kind: 'waveform', sequence: 44, batch: 7 },
};

it('keeps the original clock, session and sequence on partial acknowledgement', async () => {
  const fetchMock = jest.spyOn(global, 'fetch');
  const signal = new AbortController().signal;
  for (const sessionId of [undefined, 'other', 'ride']) {
    fetchMock.mockResolvedValueOnce({
      ok: true,
      json: async () => ({
        data: { sendRideWaveform: true, sendInteractionEvent: { sessionId } },
      }),
    } as Response);
    expect(
      await sendRideWaveform(
        'https://test.invalid',
        'test',
        { ...chunk, observation },
        signal
      )
    ).toBe(sessionId === 'ride');
    const { variables } = JSON.parse(
      String(fetchMock.mock.calls.at(-1)?.[1]?.body)
    );
    expect(variables.observation).toEqual({
      ...chunk.context,
      ...observation,
      eventName: 'ride_observation',
    });
    expect(variables.input).not.toHaveProperty('observation');
  }
});

it.each([
  [true, 'other', undefined, 'waveform'],
  [true, undefined, 'sendInteractionEvent', 'waveform'],
  [false, 'ride', undefined, 'observation'],
  [false, 'ride', 'sendRideWaveform', 'observation'],
  [true, 'ride', 'sendInteractionEvent', 'waveform'],
] as const)(
  'records only the confirmed mutation field (%s, %s, %s)',
  async (raw, sessionId, failure, confirmed) => {
    jest.spyOn(global, 'fetch').mockResolvedValue({
      ok: true,
      json: async () => ({
        data: { sendRideWaveform: raw, sendInteractionEvent: { sessionId } },
        errors: failure && [{ path: [failure], message: 'rejected' }],
      }),
    } as Response);
    const partial = jest.fn();
    expect(
      await sendRideWaveform(
        'https://test.invalid',
        'test',
        { ...chunk, observation },
        new AbortController().signal,
        partial
      )
    ).toBe(false);
    expect(partial.mock.calls).toEqual([[confirmed]]);
  }
);

it('does not assume either field succeeded on a request-level error', async () => {
  jest.spyOn(global, 'fetch').mockResolvedValue({
    ok: true,
    json: async () => ({
      data: {
        sendRideWaveform: true,
        sendInteractionEvent: { sessionId: 'ride' },
      },
      errors: [{ message: 'request failed' }],
    }),
  } as Response);
  const partial = jest.fn();
  expect(
    await sendRideWaveform(
      'https://test.invalid',
      'test',
      { ...chunk, observation },
      new AbortController().signal,
      partial
    )
  ).toBe(false);
  expect(partial).not.toHaveBeenCalled();
});

it('retries the observation alone with its capture context and checks the original session', async () => {
  const fetchMock = jest.spyOn(global, 'fetch');
  const { context } = chunk;
  for (const sessionId of ['other', 'ride']) {
    fetchMock.mockResolvedValueOnce({
      ok: true,
      json: async () => ({ data: { sendInteractionEvent: { sessionId } } }),
    } as Response);
    expect(
      await sendWaveformObservation(
        'https://test.invalid',
        'test',
        { context, observation },
        new AbortController().signal
      )
    ).toBe(sessionId === 'ride');
    const request = JSON.parse(String(fetchMock.mock.calls.at(-1)?.[1]?.body));
    expect(request.query).not.toContain('sendRideWaveform');
    expect(request.variables).toEqual({
      observation: {
        ...context,
        ...observation,
        eventName: 'ride_observation',
      },
    });
  }
});
