import assert from 'node:assert/strict';
import test from 'node:test';
import { difference, snapshot } from './ride-energy-android.mjs';

const csv = `9,0,l,bt,2,30000,14000,45000,20000,1780000000000,0,0
9,0,l,pwi,screen,20
9,10012,l,pwi,uid,18.125,0,2,3
9,10013,l,pwi,uid,8.25,0,0,0`;
const start = snapshot(csv, '10012');
const end = snapshot(
  csv
    .replace('30000', '40000')
    .replace('45000', '55000')
    .replace('18.125', '19.375'),
  '10012'
);

test('uses UID consumption and elapsed milliseconds, including zero delta', () => {
  assert.deepEqual(difference(start, end), {
    durationMs: 10000,
    energyValue: 1.25,
    energyUnit: 'mAh',
    energyScope: 'app',
    energyMethod: 'estimated',
  });
  assert.equal(difference(start, { ...end, mAh: start.mAh }).energyValue, 0);
});

test('rejects missing, ambiguous or malformed statistics', () => {
  assert.throws(() => snapshot(csv, '10014'));
  for (const input of [
    csv + '\n' + csv,
    csv.replace('18.125', ''),
    csv.replace('30000', '?'),
    csv.replace('l,bt', 'u,bt'),
  ]) {
    assert.throws(() => snapshot(input, '10012'));
  }
});

test('rejects a different UID, reboot, reset, counter rollback or power connection', () => {
  for (const change of [
    { uid: '10013' },
    { boots: '3' },
    { since: '1' },
    { mAh: 0 },
    { batteryMs: 35000 },
    { elapsedMs: 45000 },
  ]) {
    assert.throws(() => difference(start, { ...end, ...change }));
  }
});
