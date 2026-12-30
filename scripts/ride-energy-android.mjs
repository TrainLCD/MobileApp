import { execFileSync } from 'node:child_process';
import { createInterface } from 'node:readline/promises';

function single(rows, label) {
  if (rows.length !== 1) throw new Error(`${label} を一意に取得できません。`);
  return rows[0];
}

// AOSP BatteryStats.dumpCheckinLocked: bt contains start count, battery
// realtime, total realtime and start clock. pwi,uid starts with consumed mAh.
export function snapshot(csv, uid) {
  const rows = csv
    .trim()
    .split(/\r?\n/)
    .map((line) => line.split(','))
    .filter((row) => row[0] === '9' && row[2] === 'l');
  const bt = single(
    rows.filter((r) => r[1] === '0' && r[3] === 'bt'),
    '電池統計'
  );
  const power = single(
    rows.filter((r) => r[1] === uid && r[3] === 'pwi' && r[4] === 'uid'),
    'アプリの推定電荷量'
  );
  if (
    ![bt[4], bt[5], bt[7], bt[9]].every(
      (v) => /^\d+$/.test(v) && Number.isSafeInteger(Number(v))
    ) ||
    !/^\d+(\.\d+)?$/.test(power[5]) ||
    !Number.isFinite(Number(power[5]))
  ) {
    throw new Error('電池統計の形式を確認してください。');
  }
  return {
    uid,
    boots: bt[4],
    since: bt[9],
    batteryMs: Number(bt[5]),
    elapsedMs: Number(bt[7]),
    mAh: Number(power[5]),
  };
}

export function difference(start, end) {
  const durationMs = end.elapsedMs - start.elapsedMs;
  if (
    start.uid !== end.uid ||
    start.boots !== end.boots ||
    start.since !== end.since ||
    durationMs <= 0 ||
    end.mAh < start.mAh
  ) {
    throw new Error(
      '対象または統計の起点が変わったため、計測をやり直してください。'
    );
  }
  // Both clocks truncate microseconds independently.
  if (Math.abs(durationMs - (end.batteryMs - start.batteryMs)) > 1) {
    throw new Error('計測中に給電がありました。給電せずに計測してください。');
  }
  return {
    durationMs,
    energyValue: end.mAh - start.mAh,
    energyUnit: 'mAh',
    energyScope: 'app',
    energyMethod: 'estimated',
  };
}

function read(packageName) {
  const shell = (command) =>
    execFileSync('adb', ['shell', command], { encoding: 'utf8' });
  const packages = shell(
    'pm list packages -U --user current me.tinykitten.trainlcd'
  );
  const uid = single(
    packages
      .trim()
      .split(/\r?\n/)
      .map((line) => /^package:(\S+)\s+uid:(\d+)$/.exec(line))
      .filter((match) => match?.[1] === packageName),
    'アプリの UID'
  )[2];
  // -c reads current stats without consuming a saved --checkin report.
  // Only transfer the two rows we need. Never reset the device's statistics.
  const csv = shell(
    `dumpsys batterystats -c --charged | grep -E '^9,(0,l,bt,|${uid},l,pwi,uid,)'`
  );
  return snapshot(csv, uid);
}

if (import.meta.main) {
  const packageName = process.argv[2] ?? 'me.tinykitten.trainlcd.dev';
  const terminal = createInterface({
    input: process.stdin,
    output: process.stderr,
  });
  try {
    const start = read(packageName);
    await terminal.question(
      '計測を開始しました。案内を終了したら Enter を押してください。'
    );
    console.log(JSON.stringify(difference(start, read(packageName)), null, 2));
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  } finally {
    terminal.close();
  }
}
