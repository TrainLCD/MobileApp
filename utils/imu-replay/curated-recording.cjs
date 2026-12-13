const assert = require('node:assert/strict');
async function scoringLabels(endpoint, token, session) {
  assert.ok(endpoint && token, 'THQ observer credentials required for linked labels');
  const query = `query($session:String!) { rideLabels(sessionId:$session) { labelId kind timestamp } }`;
  const response = await fetch(endpoint, {method: 'POST', redirect: 'error',
    headers: {Authorization: `Bearer ${token}`, 'Content-Type': 'application/json'},
    body: JSON.stringify({query, variables: {session}}), signal: AbortSignal.timeout(30000)});
  assert.ok(response.ok, 'THQ label lookup failed');
  const body = await response.json();
  assert.ok(!body.errors?.length, 'THQ label query failed');
  const {rideLabels} = body.data;
  assert.ok(Array.isArray(rideLabels), 'Missing effective ride labels');
  return rideLabels;
}



// Build a scoring copy and retain all sensor samples and original export bytes.
async function curatedRecording(recording) {
  if (!recording.actualLabels?.length) return recording;
  const linked = recording.actualLabels.some((row) => row.linked !== false);
  const eligible = new Set(linked ? (await scoringLabels(process.env.THQ_GRAPHQL_URL,
    process.env.THQ_OBSERVER_AUTH_TOKEN ?? process.env.THQ_OBSERVER_TOKEN,
    recording.telemetrySessionId)).map((row) => row.labelId) : []);
  const invalid = recording.actualLabels.filter((row) => row.cancelled || (row.linked !== false && !eligible.has(row.id)));
  return { ...recording,
    disabledLabelIds: invalid.map((label) => label.id),
    events: recording.events.filter((event) => !invalid.some((label) =>
      label.kind === 'actual_arrival' && event.kind === 'arrival' &&
      label.legIndex === event.legIndex && label.atMs === event.atMs)),
    legs: recording.legs.map((leg,index) => invalid.some((label) =>
      label.kind === 'actual_departure' && label.legIndex === index && label.atMs === leg.actualDepartureAtMs)
      ? { ...leg, actualDepartureAtMs: undefined } : leg)
  };
}

module.exports = {curatedRecording, scoringLabels};
