const { globSync, readFileSync } = require('node:fs');
const path = require('node:path');

// These packages ship JNI sources, so upgrading the app's Codegen does not
// regenerate them. Check the installed sources after patch-package runs.
test.each([
  '@react-native-firebase/app',
  '@react-native-firebase/analytics',
  'react-native-maps',
])('%s uses the React Native 0.89 invokeJavaMethod overload', (name) => {
  const root = path.resolve(__dirname, '../node_modules', name, 'android/src');
  const files = globSync('**/jni/*-generated.cpp', { cwd: root });
  const calls = files.flatMap((file) => {
    const source = readFileSync(path.join(root, file), 'utf8');
    return source.match(/\.invokeJavaMethod\(.*?\);/gs) ?? [];
  });

  expect(calls.length).toBeGreaterThan(0);
  for (const call of calls) {
    expect(call).toMatch(/,\s*args,\s*count\s*\);$/);
  }
});
