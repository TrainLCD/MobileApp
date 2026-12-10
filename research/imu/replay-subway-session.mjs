import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const root = fileURLToPath(new URL('../../', import.meta.url));
const ride = process.argv[2];
if (!ride)
  throw Error(
    'Usage: node research/imu/replay-subway-session.mjs FILE.json.gz [--report-only]'
  );
const config = {
  ...require('../../jest.config.js'),
  rootDir: root,
  globals: {
    SUBWAY_RIDE: resolve(ride),
    SUBWAY_STRICT: !process.argv.includes('--report-only'),
  },
  testMatch: ['**/subway-session.replay.jsx'],
};
const result = spawnSync(
  process.execPath,
  [
    require.resolve('jest/bin/jest'),
    '--config',
    JSON.stringify(config),
    '--runInBand',
  ],
  {
    cwd: root,
    stdio: 'inherit',
    env: { ...process.env, TZ: 'UTC' },
  }
);
process.exitCode = result.status ?? 1;
