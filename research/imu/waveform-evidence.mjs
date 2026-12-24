// Resample only between observed endpoints on the same continuous sensor
// clock. This is an offline comparison, never a patch to a missing live fix.
function interpolate(rows, time, keys, gap) {
  let lo = 0;
  let hi = rows.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (rows[mid].timestamp < time) lo = mid + 1;
    else hi = mid;
  }
  const b = rows[lo];
  const a = b?.timestamp === time ? b : rows[lo - 1];
  if (!a || !b || b.timestamp - a.timestamp > gap) return null;
  const value = { timestamp: time };
  const ratio =
    a === b ? 0 : (time - a.timestamp) / (b.timestamp - a.timestamp);
  for (const key of keys) {
    if (!Number.isFinite(a[key]) || !Number.isFinite(b[key])) return null;
    value[key] = a[key] + (b[key] - a[key]) * ratio;
  }
  return value;
}

export function alignAndroid(rows, gap) {
  const series = (key) =>
    rows
      .map((r) => r[key])
      .filter((v) => Number.isFinite(v?.timestamp) && v.timestamp >= 0)
      .sort((a, b) => a.timestamp - b.timestamp);
  const raw = series('rawAccelerometer');
  const gravity = series('rawGravity');
  const gyro = series('rotationRate');
  const axes = ['x', 'y', 'z'];
  return rows.map((row) => {
    const t = row.acceleration?.timestamp;
    if (
      !Number.isFinite(t) ||
      !row.rawGravity ||
      !row.rawAccelerometer ||
      !row.rotationRate
    )
      return null;
    const a = interpolate(raw, t, axes, gap);
    const g = interpolate(gravity, t, axes, gap);
    const rotationRate = interpolate(gyro, t, ['alpha', 'beta', 'gamma'], gap);
    if (!a || !g || !rotationRate) return null;
    const total = { timestamp: t };
    for (const key of axes) total[key] = a[key] - 2 * g[key];
    return { ...row, accelerationIncludingGravity: total, rotationRate };
  });
}

export function annotateCapture(chunks, observations, captureId) {
  const metadata = new Map(
    observations
      .filter((e) => e.kind === 'waveform' && e.captureId === captureId)
      .map((e) => [e.batch, e])
  );
  const sections = [];
  let previous;
  for (const [sequence, chunk] of [...chunks].sort(([a], [b]) => a - b)) {
    const meta = metadata.get(sequence);
    const linked = meta && meta.count === chunk.samples.length;
    const ranges = linked ? JSON.parse(meta.ranges) : [];
    const readings = new Map(linked ? JSON.parse(meta.android) : []);
    let context = null;
    for (const [offset, sample] of chunk.samples.entries()) {
      while (ranges.length && ranges[0].offset <= offset)
        context = ranges.shift().context;
      const key = JSON.stringify([context?.rideId, context?.routeRevision]);
      if (!previous || previous.key !== key || sequence > previous.seq + 1) {
        previous = { key, seq: sequence, rows: [] };
        sections.push(previous.rows);
      }
      previous.seq = sequence;
      previous.rows.push({
        sample,
        context,
        sequence,
        offset,
        reading: readings.get(offset),
      });
    }
  }
  return sections;
}

// Keep every running → stop → running interval. Two signal stops in the
// same leg remain two hypotheses, never two additional scheduled visits.
export function candidates(transitions, observations) {
  return transitions.flatMap((stop, i) => {
    const before = transitions[i - 1];
    const after = transitions[i + 1];
    if (
      stop.phase !== 'stop' ||
      before?.phase !== 'running' ||
      after?.phase !== 'running' ||
      before.segment !== after.segment
    )
      return [];
    const { context } = stop;
    const start = stop.wallMs ?? Date.parse(stop.at);
    const end = after.wallMs ?? Date.parse(after.at);
    if (end <= start) return [];
    const evidence = context
      ? observations.filter(
          (e) =>
            e.rideId === context.rideId &&
            e.routeRevision === context.routeRevision &&
            e.ms >= start &&
            e.ms < end
        )
      : [];
    const confirmations = evidence.filter(
      (e) =>
        (e.kind === 'visit' && e.visitSource === 'gps') ||
        (e.kind === 'decision' && e.outcome === 'distance-arrival-applied')
    );
    const stations = new Set(
      confirmations
        .map((e) => (e.kind === 'visit' ? e.originId : e.targetId))
        .filter((id) => id != null)
    );
    const route =
      context &&
      observations.find(
        (e) =>
          e.kind === 'route' &&
          e.rideId === context.rideId &&
          e.routeRevision === context.routeRevision
      );
    const visits = route
      ? JSON.parse(route.visits).filter((v) => v.served)
      : [];
    const matches = visits.filter((v) =>
      v.platforms.some((p) => p.served && stations.has(p.id))
    );
    const station =
      matches.length === 1 &&
      [...stations].every((id) =>
        matches[0].platforms.some((p) => p.served && p.id === id)
      )
        ? matches[0]
        : null;
    return [
      {
        start,
        end,
        context,
        from: stop.sample,
        to: after.sample,
        stationIndex: station?.index ?? null,
        evidence: confirmations.map((e) =>
          e.kind === 'visit' ? 'gps' : 'distance'
        ),
        timing: 'candidate',
      },
    ];
  });
}

// A second, deliberately independent search for missed stops. Use sustained
// motion on both sides; the middle can also be a signal stop or coasting.
// Only the research output uses these windows.
export function quietWindows({
  DEPARTURE_ACCEL,
  DEPARTURE_SECONDS,
  MAX_ROTATION_DEG_PER_SECOND,
}) {
  const transitions = [];
  let run;
  let phase;
  function add(motion, point) {
    if (run?.point.segment !== point.segment) phase = null;
    const { x, y, z } = motion.acceleration;
    const norm = Math.hypot(x, y, z);
    const state =
      motion.rotationDegPerSecond > MAX_ROTATION_DEG_PER_SECOND
        ? null
        : norm >= DEPARTURE_ACCEL
          ? 'running'
          : norm < 0.15
            ? 'stop'
            : null;
    if (!state) {
      run = null;
      return;
    }
    if (run?.state !== state || run.point.segment !== point.segment)
      run = { state, point };
    const duration = state === 'stop' ? 2000 : DEPARTURE_SECONDS * 1000;
    if (phase !== state && point.sensorMs - run.point.sensorMs >= duration) {
      phase = state;
      transitions.push({ ...run.point, phase });
    }
  }
  return { transitions, add };
}

export function sensorClocks(sections) {
  const clocks = {};
  for (const rows of sections) {
    const previous = {};
    for (const { reading, sample } of rows) {
      if (!reading || sample[0] !== 'motion') continue;
      const data = sample[2];
      const linear = data.acceleration?.timestamp;
      for (const [key, component] of [
        ['linear', data.acceleration],
        ['accelerometer', reading.rawAccelerometer],
        ['gravity', reading.rawGravity],
        ['gyro', data.rotationRate],
      ]) {
        const t = component?.timestamp;
        const receipt = reading[`${key}ReceivedMs`];
        if (
          !Number.isFinite(t) ||
          !Number.isFinite(receipt) ||
          !Number.isFinite(linear)
        )
          continue;
        clocks[key] ??= {
          frames: 0,
          same: 0,
          meanSkewMs: 0,
          readings: 0,
          meanDelayMs: 0,
        };
        const c = clocks[key];
        c.frames++;
        if (t === linear) c.same++;
        c.meanSkewMs += (Math.abs(t - linear) * 1000 - c.meanSkewMs) / c.frames;
        // A reading reused in several frames has only one receipt.
        if (previous[key] === receipt) continue;
        previous[key] = receipt;
        c.readings++;
        c.meanDelayMs += (receipt - t * 1000 - c.meanDelayMs) / c.readings;
      }
    }
  }
  return clocks;
}
