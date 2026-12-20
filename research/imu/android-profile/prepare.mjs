import { readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { transformFileSync } from '@babel/core';
import { profileScenario } from '../../../scripts/imu-profile-scenario.ts';

// Compile only the pure replay and its models. The console-only function that
// needs Expo is never called. No app entry point, environment or user files.
const out = process.argv[2];
const require = createRequire(import.meta.url);
let source = `
  var performance = { now: now }, loaded = { expo: {} }, factories = {};
  function require(name) {
    if (!loaded[name]) {
      var module = { exports: {} };
      factories[name](module, module.exports);
      loaded[name] = module.exports;
    }
    return loaded[name];
  }
`;
function define(name, body) {
  source += `factories[${JSON.stringify(name)}] = function(module, exports) {${body}\n};\n`;
}
for (const name of ['imuStopTrial', 'imuShadow', 'imuProfile', 'imuParity']) {
  const { code } = transformFileSync(`src/lib/${name}.ts`, {
    caller: {
      name: 'metro',
      platform: 'android',
      engine: 'hermes',
      isDev: false,
    },
  });
  define(`./${name}`, code);
}
const helper = '@babel/runtime/helpers/interopRequireDefault';
define(helper, readFileSync(require.resolve(helper), 'utf8'));
for (const model of ['stop-forest', 'brake-release-forest']) {
  const path = `assets/imu/${model}.json`;
  define(`../../${path}`, `module.exports = ${readFileSync(path, 'utf8')}`);
}
source += `
  var profile = require('./imuProfile').profileTypeScript;
  function run(input) {
    return JSON.stringify(profile(JSON.parse(input).recording));
  }
`;
writeFileSync(`${out}/imu.js`, source);
writeFileSync(
  `${out}/device/input.json`,
  JSON.stringify({ kind: 'profile', recording: profileScenario() })
);
