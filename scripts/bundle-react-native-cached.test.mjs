import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const wrapperPath = fileURLToPath(
  new URL('../ios/scripts/bundle-react-native-cached.sh', import.meta.url)
);

function createFixture() {
  const root = mkdtempSync(join(tmpdir(), 'rn-bundle-cache-test-'));
  const cacheDir = join(root, 'cache');
  const buildDir = join(root, 'build');
  const countFile = join(root, 'invocations.txt');
  const fakeBundler = join(root, 'fake-rn-xcode.sh');
  const fakeSentryBin = join(root, 'fake-sentry-cli');

  mkdirSync(buildDir, { recursive: true });
  writeFileSync(countFile, '');

  // Simulates sentry-cli replacing NODE_BINARY with itself: if invoked directly
  // as node, fail immediately so tests catch accidental $NODE_BINARY usage.
  writeFileSync(
    fakeSentryBin,
    '#!/bin/bash\necho "NODE_BINARY (fake sentry-cli) must not be invoked directly" >&2\nexit 99\n'
  );
  chmodSync(fakeSentryBin, 0o755);

  writeFileSync(
    fakeBundler,
    `#!/bin/bash
set -euo pipefail
printf '%s\\n' "\${CLI_PATH:-}" "\${BUNDLE_COMMAND:-}" > "${root}/cli.txt"
echo "run:\${TARGET_NAME:-unknown}:\${APP_VARIANT:-}" >> "${countFile}"
if [[ -n "\${FAKE_BUNDLER_SLEEP:-}" ]]; then
  sleep "\${FAKE_BUNDLER_SLEEP}"
fi
if [[ "\${FAKE_BUNDLER_FAIL:-}" == "1" ]]; then
  exit 42
fi
dest="\${CONFIGURATION_BUILD_DIR}/\${UNLOCALIZED_RESOURCES_FOLDER_PATH}"
mkdir -p "\${dest}/assets/icons"
printf 'hermes-bundle-%s-%s' "\${APP_VARIANT:-none}" "\${ENTRY_FILE:-index.js}" > "\${dest}/\${BUNDLE_NAME:-main}.jsbundle"
printf 'png-data' > "\${dest}/assets/icons/train.png"
printf 'extra-output' > "\${dest}/metro-extra.txt"
if [[ -n "\${SOURCEMAP_FILE:-}" ]]; then
  mkdir -p "$(dirname "\${SOURCEMAP_FILE}")"
  printf '{"version":3,"debugId":"abc-123","debug_id":"abc-123"}' > "\${SOURCEMAP_FILE}"
fi
if [[ -n "\${SENTRY_RN_SOURCEMAP_REPORT:-}" ]]; then
  if [[ "\${USE_HERMES:-true}" == "false" ]]; then
    printf '{"packager_bundle_path":"%s","packager_sourcemap_path":"%s","hermes_bundle_path":null,"hermes_sourcemap_path":null}' \
      "\${dest}/\${BUNDLE_NAME:-main}.jsbundle" "\${SOURCEMAP_FILE}" > "\${SENTRY_RN_SOURCEMAP_REPORT}"
  else
    printf '{"packager_bundle_path":"%s","packager_sourcemap_path":"%s","hermes_bundle_path":"%s","hermes_sourcemap_path":"%s"}' \
      "\${CONFIGURATION_BUILD_DIR}/main.jsbundle" "\${CONFIGURATION_BUILD_DIR}/main.jsbundle.map" \
      "\${dest}/\${BUNDLE_NAME:-main}.jsbundle" "\${SOURCEMAP_FILE}" > "\${SENTRY_RN_SOURCEMAP_REPORT}"
  fi
fi
`
  );
  chmodSync(fakeBundler, 0o755);

  return {
    root,
    cacheDir,
    buildDir,
    countFile,
    fakeBundler,
    fakeSentryBin,
    cleanup() {
      rmSync(root, { recursive: true, force: true });
    },
    invocations() {
      return readFileSync(countFile, 'utf8').split('\n').filter(Boolean);
    },
    baseEnv(overrides = {}) {
      return {
        ...process.env,
        CLI_PATH: '',
        BUNDLE_COMMAND: '',
        TRAINLCD_RN_XCODE_SCRIPT: fakeBundler,
        TRAINLCD_RN_BUNDLE_CACHE_DIR: cacheDir,
        ACTION: 'install',
        CONFIGURATION: 'Release',
        PLATFORM_NAME: 'iphoneos',
        APP_VARIANT: 'dev',
        CONFIGURATION_BUILD_DIR: buildDir,
        UNLOCALIZED_RESOURCES_FOLDER_PATH: 'CanaryAppClip.app',
        TARGET_NAME: 'CanaryAppClip',
        SOURCEMAP_FILE: join(root, 'derived-clip', 'main.jsbundle.map'),
        EXTRA_PACKAGER_ARGS: `--sourcemap-output ${buildDir}/main.jsbundle.map`,
        NODE_BINARY: fakeSentryBin,
        SENTRY_RN_REAL_NODE_BINARY: process.execPath,
        ...overrides,
      };
    },
  };
}

test('uses Expo CLI for iOS bundles with and without the archive cache', () => {
  const fx = createFixture();
  try {
    const cli = join(fx.root, 'node_modules/expo/bin/cli');
    for (const cache of ['', fx.cacheDir]) {
      execFileSync(wrapperPath, [], {
        env: fx.baseEnv({
          PROJECT_ROOT: fx.root,
          TRAINLCD_RN_BUNDLE_CACHE_DIR: cache,
        }),
      });
      assert.equal(
        readFileSync(join(fx.root, 'cli.txt'), 'utf8'),
        `${cli}\nexport:embed\n`
      );
    }
  } finally {
    fx.cleanup();
  }
});

test('keeps explicit bundler settings and separates cache entries by CLI path', () => {
  const fx = createFixture();
  try {
    for (const cli of ['first', 'second']) {
      execFileSync(wrapperPath, [], {
        env: fx.baseEnv({ CLI_PATH: cli, BUNDLE_COMMAND: 'bundle' }),
      });
      assert.equal(readFileSync(join(fx.root, 'cli.txt'), 'utf8'), `${cli}\nbundle\n`);
    }
    assert.equal(fx.invocations().length, 2);
  } finally {
    fx.cleanup();
  }
});

test('passes through directly when TRAINLCD_RN_BUNDLE_CACHE_DIR is unset', () => {
  const fx = createFixture();
  try {
    const env = fx.baseEnv({ TRAINLCD_RN_BUNDLE_CACHE_DIR: '' });
    execFileSync(wrapperPath, [], { env, stdio: 'pipe' });
    execFileSync(wrapperPath, [], { env, stdio: 'pipe' });
    assert.equal(fx.invocations().length, 2);
    assert.equal(existsSync(fx.cacheDir), false);
  } finally {
    fx.cleanup();
  }
});

test('passes through for non-archive actions and Debug configuration', () => {
  const fx = createFixture();
  try {
    execFileSync(wrapperPath, [], {
      env: fx.baseEnv({ ACTION: 'build' }),
      stdio: 'pipe',
    });
    execFileSync(wrapperPath, [], {
      env: fx.baseEnv({ CONFIGURATION: 'Debug' }),
      stdio: 'pipe',
    });
    assert.equal(fx.invocations().length, 2);
    assert.equal(existsSync(fx.cacheDir), false);
  } finally {
    fx.cleanup();
  }
});

test('caches on first target and reuses bundle, assets, sourcemap, and Sentry report on second target', () => {
  const fx = createFixture();
  try {
    const clipDest = join(fx.buildDir, 'CanaryAppClip.app');
    const mainDest = join(fx.buildDir, 'CanaryTrainLCD.app');
    mkdirSync(clipDest, { recursive: true });
    mkdirSync(mainDest, { recursive: true });
    // Pre-existing target-specific files must not leak from AppClip into MainApp.
    writeFileSync(join(clipDest, 'Info.plist'), 'clip-info-plist');
    writeFileSync(join(mainDest, 'Info.plist'), 'main-info-plist');
    mkdirSync(join(mainDest, 'RNAssets.bundle'), { recursive: true });

    const clipReport = join(fx.root, 'clip-report.json');
    const mainReport = join(fx.root, 'main-report.json');
    const mainMap = join(fx.root, 'derived-main', 'main.jsbundle.map');

    const out1 = execFileSync(wrapperPath, [], {
      env: fx.baseEnv({
        SENTRY_RN_SOURCEMAP_REPORT: clipReport,
      }),
      encoding: 'utf8',
    });
    assert.match(out1, /Cached React Native bundle/);

    const out2 = execFileSync(wrapperPath, [], {
      env: fx.baseEnv({
        UNLOCALIZED_RESOURCES_FOLDER_PATH: 'CanaryTrainLCD.app',
        TARGET_NAME: 'CanaryTrainLCD',
        SOURCEMAP_FILE: mainMap,
        SENTRY_RN_SOURCEMAP_REPORT: mainReport,
      }),
      encoding: 'utf8',
    });
    assert.match(out2, /Reused cached React Native bundle/);

    assert.deepEqual(fx.invocations(), ['run:CanaryAppClip:dev']);
    assert.equal(
      readFileSync(join(mainDest, 'main.jsbundle'), 'utf8'),
      'hermes-bundle-dev-index.js'
    );
    assert.equal(
      readFileSync(join(mainDest, 'assets', 'icons', 'train.png'), 'utf8'),
      'png-data'
    );
    assert.equal(
      readFileSync(join(mainDest, 'metro-extra.txt'), 'utf8'),
      'extra-output'
    );
    assert.equal(
      readFileSync(join(mainDest, 'Info.plist'), 'utf8'),
      'main-info-plist'
    );
    assert.equal(existsSync(join(mainDest, 'RNAssets.bundle')), false);
    assert.equal(
      readFileSync(mainMap, 'utf8'),
      '{"version":3,"debugId":"abc-123","debug_id":"abc-123"}'
    );

    const parsedReport = JSON.parse(readFileSync(mainReport, 'utf8'));
    assert.deepEqual(parsedReport, {
      packager_bundle_path: join(mainDest, 'main.jsbundle'),
      packager_sourcemap_path: mainMap,
      hermes_bundle_path: join(mainDest, 'main.jsbundle'),
      hermes_sourcemap_path: mainMap,
    });
  } finally {
    fx.cleanup();
  }
});

test('separates cache entries when APP_VARIANT or ENTRY_FILE differs', () => {
  const fx = createFixture();
  try {
    execFileSync(wrapperPath, [], {
      env: fx.baseEnv({ APP_VARIANT: 'dev' }),
      stdio: 'pipe',
    });
    execFileSync(wrapperPath, [], {
      env: fx.baseEnv({
        APP_VARIANT: 'prod',
        UNLOCALIZED_RESOURCES_FOLDER_PATH: 'TrainLCD.app',
        TARGET_NAME: 'ProdTrainLCD',
      }),
      stdio: 'pipe',
    });
    execFileSync(wrapperPath, [], {
      env: fx.baseEnv({
        APP_VARIANT: 'dev',
        ENTRY_FILE: 'clip.js',
        UNLOCALIZED_RESOURCES_FOLDER_PATH: 'AltClip.app',
        TARGET_NAME: 'AltClip',
      }),
      stdio: 'pipe',
    });
    assert.equal(fx.invocations().length, 3);
    assert.equal(
      readFileSync(join(fx.buildDir, 'TrainLCD.app', 'main.jsbundle'), 'utf8'),
      'hermes-bundle-prod-index.js'
    );
  } finally {
    fx.cleanup();
  }
});

test('shares an iOS bundle only when ride guidance and profiling match', () => {
  const fx = createFixture();
  try {
    const bundle = (mode, profile) =>
      execFileSync(wrapperPath, [], {
        env: fx.baseEnv({
          EXPO_PUBLIC_RIDE_GUIDANCE: mode,
          EXPO_PUBLIC_RIDE_PROFILE: profile,
        }),
        stdio: 'pipe',
      });
    bundle('rust', '1');
    bundle('rust');
    bundle('compare');
    bundle();
    bundle('rust', '1');
    assert.equal(fx.invocations().length, 4);
  } finally {
    fx.cleanup();
  }
});

test('preserves non-Hermes Sentry report structure on cache hit', () => {
  const fx = createFixture();
  try {
    const clipReport = join(fx.root, 'clip-report.json');
    const mainReport = join(fx.root, 'main-report.json');
    const mainMap = join(fx.root, 'derived-main', 'main.jsbundle.map');

    execFileSync(wrapperPath, [], {
      env: fx.baseEnv({
        USE_HERMES: 'false',
        SENTRY_RN_SOURCEMAP_REPORT: clipReport,
      }),
      stdio: 'pipe',
    });
    execFileSync(wrapperPath, [], {
      env: fx.baseEnv({
        USE_HERMES: 'false',
        UNLOCALIZED_RESOURCES_FOLDER_PATH: 'CanaryTrainLCD.app',
        TARGET_NAME: 'CanaryTrainLCD',
        SOURCEMAP_FILE: mainMap,
        SENTRY_RN_SOURCEMAP_REPORT: mainReport,
      }),
      stdio: 'pipe',
    });

    assert.equal(fx.invocations().length, 1);
    const parsedReport = JSON.parse(readFileSync(mainReport, 'utf8'));
    assert.deepEqual(parsedReport, {
      packager_bundle_path: join(
        fx.buildDir,
        'CanaryTrainLCD.app',
        'main.jsbundle'
      ),
      packager_sourcemap_path: mainMap,
      hermes_bundle_path: null,
      hermes_sourcemap_path: null,
    });
  } finally {
    fx.cleanup();
  }
});

test('does not poison cache or leave lock behind when bundler fails', () => {
  const fx = createFixture();
  try {
    assert.throws(
      () =>
        execFileSync(wrapperPath, [], {
          env: fx.baseEnv({ FAKE_BUNDLER_FAIL: '1' }),
          stdio: 'pipe',
        }),
      (err) => err.status === 42
    );

    // Subsequent run must succeed and actually invoke the bundler.
    execFileSync(wrapperPath, [], {
      env: fx.baseEnv(),
      stdio: 'pipe',
    });
    assert.equal(fx.invocations().length, 2);
  } finally {
    fx.cleanup();
  }
});

test('serializes concurrent invocations so only one target runs Metro', async () => {
  const fx = createFixture();
  try {
    const runAsync = (env) =>
      new Promise((resolve, reject) => {
        const child = spawn(wrapperPath, [], { env, stdio: 'pipe' });
        let stdout = '';
        let stderr = '';
        child.stdout.on('data', (chunk) => {
          stdout += chunk.toString();
        });
        child.stderr.on('data', (chunk) => {
          stderr += chunk.toString();
        });
        child.on('error', reject);
        child.on('close', (code) => {
          if (code === 0) {
            resolve(stdout);
          } else {
            reject(new Error(`exit ${code}: ${stderr}`));
          }
        });
      });

    const p1 = runAsync(
      fx.baseEnv({
        FAKE_BUNDLER_SLEEP: '0.6',
      })
    );
    const p2 = runAsync(
      fx.baseEnv({
        UNLOCALIZED_RESOURCES_FOLDER_PATH: 'CanaryTrainLCD.app',
        TARGET_NAME: 'CanaryTrainLCD',
        SOURCEMAP_FILE: join(fx.root, 'derived-main', 'main.jsbundle.map'),
      })
    );

    const [out1, out2] = await Promise.all([p1, p2]);
    assert.equal(fx.invocations().length, 1);
    assert.ok(
      /Reused cached React Native bundle/.test(out1) ||
        /Reused cached React Native bundle/.test(out2)
    );
  } finally {
    fx.cleanup();
  }
});
