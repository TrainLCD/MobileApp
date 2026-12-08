import type { WaveformChunk } from '~/lib/rideWaveform';
import { sendRideWaveform } from './sendRideWaveform';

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
