// Score automatic visits separately on each side of a manual selection.
function scoreStops(ride, changes, headers) {
  const tolerance = 3000;
  const corrections = ride.events
    .filter(([, kind]) => kind === 'correction')
    .map(([ms]) => ms);
  const boundaries = [0, ...corrections, ride.events.at(-1)[0] + 1];
  return boundaries.slice(1).map((end, index) => {
    const start = boundaries[index];
    const labels = ride.labels.filter(([ms]) => start <= ms && ms < end);
    const stops = [];
    for (let i = 1; i < labels.length; i++) {
      const [arrival, kind, id] = labels[i - 1];
      const [departure, next, station] = labels[i];
      if (
        kind === 'actual_arrival' &&
        next === 'actual_departure' &&
        id === station
      )
        stops.push({ arrival, departure, id });
    }
    if (!stops.length)
      return { start, end, stops, results: [], unpaired: labels.length };
    const first = Math.max(start, stops[0].arrival - tolerance);
    const last = Math.min(end - 1, stops.at(-1).departure + tolerance);
    const visits = [];
    let active;
    for (const c of changes.filter((c) => c.ms >= start && c.ms < end)) {
      if (active && (!c.arrived || c.station !== active.id)) {
        active.departure = c.ms;
        active = null;
      }
      if (!active && c.arrived) {
        active = {
          id: c.station,
          arrival: c.ms,
          automatic: c.cause !== 'correction' && c.cause !== 'initial',
        };
        visits.push(active);
      }
    }
    const actual = visits.filter(
      (v) => v.automatic && (v.departure ?? end) >= first && v.arrival <= last
    );
    const orderMatches =
      actual.length === stops.length &&
      stops.every((s, i) => s.id === actual[i].id);
    const results = stops.map((s, i) => {
      const visit = actual[i];
      const arrivalOffsetMs =
        visit?.id === s.id ? visit.arrival - s.arrival : null;
      const departureOffsetMs =
        visit?.id === s.id && visit.departure != null
          ? visit.departure - s.departure
          : null;
      const wrongStations = visits
        .filter(
          (v) =>
            v.automatic &&
            v.id !== s.id &&
            v.arrival <= s.departure - tolerance &&
            (v.departure ?? end) > s.arrival + tolerance
        )
        .map((v) => v.id);
      const wrongHeaders = headers
        .filter(
          (h, j) =>
            h.stationId != null &&
            h.stationId !== s.id &&
            h.atMs < s.departure &&
            (headers[j + 1]?.atMs ?? end) > s.arrival
        )
        .map((h) => h.stationId);
      const duringDwell = headers.some(
        (h, j) =>
          h.stationId === s.id &&
          h.atMs < s.departure &&
          (headers[j + 1]?.atMs ?? end) > s.arrival
      );
      const currentAtTap =
        headers.filter((h) => h.atMs <= s.arrival).at(-1)?.stationId ?? null;
      return {
        ...s,
        arrivalOffsetMs,
        departureOffsetMs,
        currentAtTap,
        duringDwell,
        wrongStations,
        wrongHeaders,
        pass:
          orderMatches &&
          !wrongStations.length &&
          !wrongHeaders.length &&
          duringDwell &&
          arrivalOffsetMs != null &&
          Math.abs(arrivalOffsetMs) <= tolerance &&
          departureOffsetMs != null &&
          Math.abs(departureOffsetMs) <= tolerance,
      };
    });
    return {
      start,
      end,
      actual,
      orderMatches,
      results,
      unpaired: labels.length - stops.length * 2,
    };
  });
}
module.exports = { scoreStops };
