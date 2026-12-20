#!/usr/bin/env bash
# Standalone benchmark for a single USB Android device. Never select an emulator.
set -euo pipefail
cd "$(dirname "$0")/../../.."
src=research/imu/android-profile
sdk="${ANDROID_HOME:?Set ANDROID_HOME to your Android SDK directory}"
ndk="${ANDROID_NDK_HOME:?Set ANDROID_NDK_HOME to the Android NDK directory}"
adb="$sdk/platform-tools/adb"
cache="${GRADLE_USER_HOME:-$HOME/.gradle}/caches/modules-2/files-2.1"
versions=node_modules/react-native/gradle/libs.versions.toml
version() { sed -n "s/^$1 = \"\([^\"]*\)\"$/\1/p" "$versions"; }
case "$(uname -s)" in
  Linux) host=linux-x86_64; compiler=linux64-bin ;;
  Darwin) host=darwin-x86_64; compiler=osx-bin ;;
  *) echo "Unsupported NDK host" >&2; exit 1 ;;
esac
[[ $("$adb" -d shell getprop ro.product.cpu.abi | tr -d '\r') == arm64-v8a ]]
[[ $("$adb" -d shell getprop ro.build.version.sdk | tr -d '\r') -ge 26 ]]
[[ $("$adb" -d shell getprop ro.kernel.qemu | tr -d '\r') != 1 ]]
echo "USB Android model: $("$adb" -d shell getprop ro.product.model | tr -d '\r')" >&2
tmp=$(mktemp -d)
remote=
cleanup() {
  if [[ "$remote" =~ ^/data/local/tmp/trainlcd-imu\.[a-zA-Z0-9]{6}$ ]]; then
    "$adb" -d shell "rm -rf '$remote'" || echo "Remove $remote after reconnecting" >&2
  fi
  rm -rf "$tmp"
}
trap cleanup EXIT
dir="$tmp/device"
mkdir -p "$dir"
IMU_ANDROID_ABIS=arm64-v8a bash scripts/build-imu-rust.sh android >&2
cp modules/trainlcd-imu/android/build/rustJniLibs/arm64-v8a/libtrainlcd_imu.so "$dir"
# Read the same artifacts that Gradle resolved for this checkout.
aar() {
  local file
  for file in "$cache/$1/$2/$3"/*/"$2-$3$4.aar"; do
    if [[ -f "$file" ]]; then echo "$file"; return; fi
  done
  echo "Missing $2 $3. Assemble the Expo module first." >&2
  exit 1
}
hermes=$(aar com.facebook.hermes hermes-android "$(node -p "require('hermes-compiler/package.json').version")" -release)
react=$(aar com.facebook.react react-android "$(node -p "require('react-native/package.json').version")" -release)
fbjni=$(aar com.facebook.fbjni fbjni "$(version fbjni)" '')
unzip -q "$hermes" 'prefab/modules/hermesvm/include/*' -d "$tmp"
unzip -q "$react" 'prefab/modules/jsi/include/*' -d "$tmp"
unzip -jq "$hermes" jni/arm64-v8a/libhermesvm.so -d "$dir"
unzip -jq "$react" jni/arm64-v8a/libjsi.so 'jni/arm64-v8a/libc++_shared.so' -d "$dir"
unzip -jq "$fbjni" jni/arm64-v8a/libfbjni.so -d "$dir"
unzip -p "$fbjni" classes.jar > "$tmp/fbjni.jar"
"$ndk/toolchains/llvm/prebuilt/$host/bin/aarch64-linux-android26-clang++" \
  -std=c++20 -O2 -shared -fPIC -Wl,-z,max-page-size=16384 -Wl,--no-undefined \
  -I"$tmp/prefab/modules/hermesvm/include" -I"$tmp/prefab/modules/jsi/include" \
  "$src/hermes.cpp" -L"$dir" -lhermesvm -ljsi -o "$dir/libprofile.so"
javac --release 11 -d "$tmp" "$src/ImuSession.java"
platform="$sdk/platforms/android-$(version compileSdk)"
[[ -e "$platform/android.jar" ]] || platform="$platform.0"
"$sdk/build-tools/$(version buildTools)/d8" --min-api 26 --lib "$platform/android.jar" \
  --output "$dir/imu.jar" "$tmp/expo/modules/trainlcdimu/ImuSession.class" "$tmp/fbjni.jar"
NODE_ENV=production node --no-warnings=MODULE_TYPELESS_PACKAGE_JSON "$src/prepare.mjs" "$tmp"
"node_modules/hermes-compiler/hermesc/$compiler/hermesc" -O -emit-binary \
  -out "$dir/imu.hbc" "$tmp/imu.js"

remote=$("$adb" -d shell 'mktemp -d /data/local/tmp/trainlcd-imu.XXXXXX' | tr -d '\r')
[[ "$remote" =~ ^/data/local/tmp/trainlcd-imu\.[a-zA-Z0-9]{6}$ ]]
"$adb" -d push "$dir/." "$remote/" >&2
"$adb" -d shell "set -e
  cd '$remote'
  chmod 400 imu.jar
  export LD_LIBRARY_PATH='$remote' CLASSPATH='$remote/imu.jar'
  for engine in typescript rust rust typescript rust typescript typescript rust; do
    app_process / expo.modules.trainlcdimu.ImuSession '$remote' \"\$engine\"
  done" > "$tmp/measurements.jsonl"
node "$src/report.mjs" "$tmp/measurements.jsonl"
