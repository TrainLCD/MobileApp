import type { WaveformChunk } from '~/lib/rideWaveform';

const mutation = `mutation SendRideWaveform($input: RideWaveformInput!) {
  sendRideWaveform(input: $input)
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
        query: mutation,
        variables: {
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
    return result?.data?.sendRideWaveform === true && !result.errors?.length;
  } catch {
    return false;
  }
}
