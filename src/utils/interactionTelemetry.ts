import { z } from 'zod';
import { getTelemetryEventContext, TelemetryPlatform } from './telemetryEvents';

// テレメトリ基盤のGraphQL Propertiesスカラーに対応。
// フラットなmapのみ許容され、ネストしたオブジェクトや配列は基盤側で拒否される
const InteractionEventProperties = z.record(
  z.string(),
  z.union([z.string(), z.number(), z.boolean(), z.null()])
);
export type InteractionEventProperties = z.infer<
  typeof InteractionEventProperties
>;

// テレメトリ基盤のGraphQL InteractionEventInputに対応
const InteractionEventInput = z.object({
  sessionId: z.string().min(1),
  device: z.string().nullable().optional(),
  appVersion: z.string().min(1),
  platform: TelemetryPlatform,
  channel: z.enum(['production', 'canary']),
  timestamp: z.number(),
  eventName: z.string().min(1),
  properties: InteractionEventProperties.nullable().optional(),
});

const SEND_INTERACTION_EVENT_MUTATION = `
  mutation SendInteractionEvent($input: InteractionEventInput!) {
    sendInteractionEvent(input: $input) {
      sessionId
    }
  }
`;

const SendInteractionEventResponse = z
  .object({
    data: z
      .object({
        sendInteractionEvent: z.object({
          sessionId: z.string(),
        }),
      })
      .nullable()
      .optional(),
    errors: z.array(z.object({ message: z.string() })).optional(),
  })
  // {}のような空レスポンスを不正として弾く
  .refine((res) => res.data != null || (res.errors?.length ?? 0) > 0, {
    message: 'Either data.sendInteractionEvent or non-empty errors is required',
  });

export async function sendInteraction(
  baseUrl: string,
  token: string,
  eventName: string,
  properties?: InteractionEventProperties,
  signal?: AbortSignal,
  timestamp = Date.now()
): Promise<boolean> {
  const payload = InteractionEventInput.safeParse({
    ...getTelemetryEventContext(),
    timestamp,
    eventName,
    properties: properties ?? null,
  });

  if (payload.error) {
    console.error('Invalid interaction event payload:', payload.error);
    return false;
  }

  try {
    const response = await fetch(`${baseUrl}/graphql`, {
      method: 'POST',
      signal,
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({
        query: SEND_INTERACTION_EVENT_MUTATION,
        variables: { input: payload.data },
      }),
    });

    if (!response.ok) {
      console.error(`HTTP error: ${response.status} ${response.statusText}`);
      return false;
    }

    let json: unknown;
    try {
      json = await response.json();
    } catch {
      if (!signal?.aborted) console.error('Failed to parse response JSON');
      return false;
    }

    const result = SendInteractionEventResponse.safeParse(json);
    if (!result.success) {
      console.error('Invalid interaction event response:', result.error, json);
      return false;
    }
    if (result.data.errors?.length) {
      console.warn(
        'Interaction event API error:',
        result.data.errors.map((e) => e.message).join(', ')
      );
    }
    if (eventName === 'ride_guidance' || eventName === 'ride_observation')
      return (
        !result.data.errors?.length &&
        result.data.data?.sendInteractionEvent.sessionId ===
          payload.data.sessionId
      );
    // サーバ側でデータとして受理されたことをもって送信成功とみなす
    return result.data.data?.sendInteractionEvent != null;
  } catch (error) {
    if (!signal?.aborted)
      console.error('Failed to send interaction event:', error);
    return false;
  }
}
