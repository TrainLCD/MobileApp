import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { gzipSync } from 'node:zlib';
import { fetchWaveforms } from './replay-thq-waveform.mjs';

const [from, to, output] = process.argv.slice(2);
const start = Date.parse(from);
const end = Date.parse(to);
const {
  THQ_GRAPHQL_URL: endpoint,
  TRAINLCD_GRAPHQL_URL: stationApi,
  THQ_SESSION_ID: session,
} = process.env;
const token =
  process.env.THQ_OBSERVER_AUTH_TOKEN || process.env.THQ_OBSERVER_TOKEN;
assert(
  session && token && endpoint && stationApi && output && end > start,
  'Set THQ and StationAPI environment variables and supply FROM TO OUTPUT'
);
assert.equal(new URL(endpoint).protocol, 'https:');
async function query(url, query, variables, auth) {
  const response = await fetch(url, {
    method: 'POST',
    redirect: 'error',
    signal: AbortSignal.timeout(30000),
    headers: {
      'Content-Type': 'application/json',
      ...(auth && { Authorization: 'Bearer ' + auth }),
    },
    body: JSON.stringify({ query, variables }),
  });
  assert.ok(response.ok, 'GraphQL HTTP ' + response.status);
  const result = await response.json();
  assert.ok(!result.errors, 'GraphQL query failed');
  return result.data;
}
const data = await query(
  endpoint,
  `query($s:String!,$from:DateTime!,$to:DateTime!){
  locations(sessionId:$s,from:$from,to:$to,limit:1000){timestamp coords{latitude longitude accuracy speed}}
  interactionEvents(sessionId:$s,from:$from,to:$to,limit:1000){timestamp eventName properties}
}`,
  { s: session, from, to },
  token
);
assert(
  data.locations.length < 1000 && data.interactionEvents.length < 1000,
  'Choose a shorter window'
);
const stamps = data.interactionEvents.filter(
  (e) => e.eventName === 'ride_observation'
);
const manual = stamps
  .filter((e) => e.properties.kind === 'manual_correction')
  .sort((a, b) => a.timestamp - b.timestamp);
assert(manual.length, 'Select a window with a manual correction');
const p = manual[0].properties;
const { lineGroupStations: stations } = await query(
  stationApi,
  'query($g:Int!){lineGroupStations(lineGroupId:$g){id name groupId latitude longitude line{id} stopCondition}}',
  { g: p.selectedTrainGroupId }
);
const inbound = p.direction === 'INBOUND';
const ordered = inbound ? stations : stations.toReversed();
const { estimateArrivalTimes } = await query(
  stationApi,
  'query($a:Int!,$b:Int!,$lines:[Int!]!,$dir:Int!){estimateArrivalTimes(fromStationId:$a,toStationId:$b,viaLineIds:$lines,directionId:$dir){routes{id stops{stationId stationGroupId cumulativeMinutes departureCumulativeMinutes stopsHere}}}}',
  {
    a: ordered[0].id,
    b: ordered.at(-1).id,
    lines: [...new Set(stations.map((s) => s.line.id))],
    dir: inbound ? 0 : 1,
  }
);
const route = estimateArrivalTimes.routes.find(
  (r) => r.id === p.selectedTrainGroupId
);
assert(route, 'No matching route');
const rows = await fetchWaveforms(
  endpoint,
  token,
  session,
  start - 15000,
  end + 15000
);
const overlaps = rows
  .filter((r) => r.samples.some((s) => start <= s[1] && s[1] <= end))
  .sort((a, b) => a.sequence - b.sequence);
assert(
  overlaps.length &&
    overlaps.every(
      (r, i) =>
        r.captureId === overlaps[0].captureId &&
        r.sequence === overlaps[0].sequence + i &&
        r.version === 1
    ),
  'Missing batches or multiple captures'
);
const samples = overlaps
  .flatMap((r) => r.samples)
  .filter((s) => start <= s[1] && s[1] <= end);
const sensorZero =
  Math.floor(
    samples.find((s) => s[0] === 'motion')[2].accelerationIncludingGravity
      .timestamp
  ) - 1;
const events = samples.map(([kind, t, ...values]) => {
  if (kind === 'motion') {
    const clean = {};
    for (const axis of [
      'acceleration',
      'accelerationIncludingGravity',
      'rotation',
      'rotationRate',
    ]) {
      const measure = values[0][axis];
      if (!measure) continue;
      const keys = axis.startsWith('rotation')
        ? ['alpha', 'beta', 'gamma']
        : ['x', 'y', 'z'];
      clean[axis] = Object.fromEntries(keys.map((key) => [key, measure[key]]));
      clean[axis].timestamp = measure.timestamp - sensorZero;
    }
    return [t - start, kind, clean];
  }
  assert(['field', 'pressure'].includes(kind));
  return [t - start, kind, values[0] - sensorZero, ...values.slice(1)];
});
for (const x of data.locations)
  if (x.coords) events.push([x.timestamp - start, 'fix', x.coords]);
for (const x of manual)
  events.push([x.timestamp - start, 'correction', x.properties.stationId]);
const labels = stamps
  .filter((e) =>
    ['actual_arrival', 'actual_departure'].includes(e.properties.kind)
  )
  .map((e) => [e.timestamp - start, e.properties.kind, e.properties.stationId])
  .sort((a, b) => a[0] - b[0]);
assert(
  labels.length &&
    labels.every(
      ([t]) => samples[0][1] - start <= t && t <= samples.at(-1)[1] - start
    ),
  'Tap outside measured waveform'
);
const displays = stamps
  .filter((e) => ['display', 'display_end'].includes(e.properties.kind))
  .sort(
    (a, b) =>
      a.timestamp - b.timestamp || a.properties.sequence - b.properties.sequence
  )
  .map((e) => [
    e.timestamp - start,
    e.properties.kind,
    e.properties.state ?? null,
    e.properties.stationId ?? null,
  ]);
const ride = {
  displays,
  stations,
  route: route.stops,
  direction: p.direction,
  lineId: p.selectedLineId,
  bound: p.boundId,
  origin: p.previousStationId,
  events: events.sort((a, b) => a[0] - b[0]),
  labels,
};
writeFileSync(output, gzipSync(JSON.stringify(ride)), {
  flag: 'wx',
  mode: 0o600,
});
console.log(
  'Saved',
  events.length,
  'inputs and',
  labels.length,
  'independent observations'
);
