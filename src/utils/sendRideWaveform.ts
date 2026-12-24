import type { WaveformChunk } from '~/lib/rideWaveform';

const mutation = `mutation SendRideWaveform($input: RideWaveformInput!) {
  sendRideWaveform(input: $input)
}`;

// Preserve the v1 waveform schema. Both writes must be acknowledged before
// removing the batch, and retries use the original session and sequence.
const withObservation = `mutation SendRideWaveform($input: RideWaveformInput!, $observation: InteractionEventInput!) {
  sendRideWaveform(input: $input)
  sendInteractionEvent(input: $observation) { sessionId }
}`;

export async function sendRideWaveform(
  baseUrl: string,
  token: string,
  chunk: WaveformChunk,
  signal: AbortSignal
): Promise<boolean> {
  try {
    const response = await fetch(`${baseUrl}/graphql`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
      },
      signal,
      body: JSON.stringify({
        query: chunk.observation ? withObservation : mutation,
        variables: {
          observation: chunk.observation && {
            ...chunk.context,
            ...chunk.observation,
            eventName: 'ride_observation',
          },
          input: {
            ...chunk.context,
            ...chunk.properties,
            version: 1,
            timestamp: chunk.timestamp,
            samples: JSON.parse(chunk.properties.samples),
          },
        },
      }),
    });
    if (!response.ok) return false;
    const result = await response.json();
    return (
      result?.data?.sendRideWaveform === true &&
      (!chunk.observation ||
        result.data.sendInteractionEvent?.sessionId ===
          chunk.context.sessionId) &&
      !result.errors?.length
    );
  } catch {
    return false;
  }
}
