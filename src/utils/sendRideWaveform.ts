import type { WaveformChunk, WaveformObservation } from '~/lib/rideWaveform';

const mutation = `mutation SendRideWaveform($input: RideWaveformInput!) {
  sendRideWaveform(input: $input)
}`;

// Keep the v1 waveform schema and send both fields in one round trip when possible.
const withObservation = `mutation SendRideWaveform($input: RideWaveformInput!, $observation: InteractionEventInput!) {
  sendRideWaveform(input: $input)
  sendInteractionEvent(input: $observation) { sessionId }
}`;

const observationOnly = `mutation SendWaveformObservation($observation: InteractionEventInput!) {
  sendInteractionEvent(input: $observation) { sessionId }
}`;

type Confirmed = 'waveform' | 'observation';

async function send(
  baseUrl: string,
  token: string,
  chunk: WaveformChunk | WaveformObservation,
  signal: AbortSignal,
  onPartial?: (confirmed: Confirmed) => void
): Promise<boolean> {
  try {
    const input =
      'properties' in chunk
        ? {
            ...chunk.context,
            ...chunk.properties,
            version: 1,
            timestamp: chunk.timestamp,
            samples: JSON.parse(chunk.properties.samples),
          }
        : undefined;
    const observation = chunk.observation && {
      ...chunk.context,
      ...chunk.observation,
      eventName: 'ride_observation',
    };
    const response = await fetch(`${baseUrl}/graphql`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
      },
      signal,
      body: JSON.stringify({
        query: !input
          ? observationOnly
          : observation
            ? withObservation
            : mutation,
        variables: { input, observation },
      }),
    });
    if (!response.ok) return false;
    const result = await response.json();
    // Only an error scoped to the other mutation field permits a partial
    // acknowledgement. An unscoped error leaves the whole request pending.
    const unaffected = (other: string) =>
      !result?.errors?.length ||
      (Boolean(input && observation) &&
        result.errors.every(
          (error: { path?: string[] }) => error?.path?.[0] === other
        ));
    const waveformOK =
      result?.data?.sendRideWaveform === true &&
      unaffected('sendInteractionEvent');
    const observationOK =
      result?.data?.sendInteractionEvent?.sessionId ===
        chunk.context.sessionId && unaffected('sendRideWaveform');
    if (!input) return observationOK;
    if (!observation) return waveformOK;
    if (waveformOK !== observationOK)
      onPartial?.(waveformOK ? 'waveform' : 'observation');
    return waveformOK && observationOK;
  } catch {
    return false;
  }
}

export function sendRideWaveform(
  baseUrl: string,
  token: string,
  chunk: WaveformChunk,
  signal: AbortSignal,
  onPartial?: (confirmed: Confirmed) => void
) {
  return send(baseUrl, token, chunk, signal, onPartial);
}

export function sendWaveformObservation(
  baseUrl: string,
  token: string,
  chunk: WaveformObservation,
  signal: AbortSignal
) {
  return send(baseUrl, token, chunk, signal);
}
