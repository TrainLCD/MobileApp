const { getSentryExpoConfig } = require("@sentry/react-native/metro");
const config = getSentryExpoConfig(__dirname);

// react-native-dotenv can inline these before Expo records which environment
// variables a transform used. A profiling build must not leak into a rollback.
config.cacheVersion = JSON.stringify([
  config.cacheVersion,
  process.env.EXPO_PUBLIC_RIDE_GUIDANCE,
  process.env.EXPO_PUBLIC_RIDE_PROFILE,
  process.env.EXPO_PUBLIC_IMU_ENGINE,
  process.env.EXPO_PUBLIC_IMU_PROFILE,
]);

// Add .d.ts to source extensions
config.resolver.sourceExts.push('d.ts');

// Expo SQLite's web worker imports the wa-sqlite binary as an asset.
if (!config.resolver.assetExts.includes('wasm')) {
  config.resolver.assetExts.push('wasm');
}

module.exports = config;
