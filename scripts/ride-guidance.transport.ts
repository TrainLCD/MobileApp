import type { Update } from '../src/lib/rideGuidance/update';

// Mirror Guidance.hpp when running the native decoder through the CLI.
// JSON null represents an absent scalar. The CLI restores the NaN sentinel.
export function mockEncodeUpdate(
  ...[op, text, targets, ...args]: Parameters<Update>
) {
  const fields = args.map((value) =>
    typeof value === 'boolean' ? Number(value) : value
  );
  if (targets) {
    fields.push(targets.length);
    for (const id of targets) fields.push(id);
  }
  return JSON.stringify(['update', [op, text, fields]]);
}
