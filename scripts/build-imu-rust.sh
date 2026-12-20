#!/usr/bin/env bash
set -euo pipefail

cd "$(dirname "$0")/.."
module="$PWD/modules/trainlcd-imu"
target_dir="$PWD/rust/imu/target"
export PATH="$HOME/.cargo/bin:$PATH"
if [[ "${1:-}" == ios && (-n "${CI:-}" || -n "${EAS_BUILD:-}") ]] && ! command -v rustup >/dev/null; then
  brew install rustup
  export PATH="$(brew --prefix rustup)/bin:$PATH"
  rustup toolchain install stable --profile minimal
  export RUSTUP_TOOLCHAIN=stable
fi
build() {
  rustup target add "$1"
  cargo build --manifest-path rust/imu/Cargo.toml --locked --release --lib \
    --target-dir "$target_dir" --target "$1"
}

case "${1:-}" in
  android|android-static)
    ndk="${ANDROID_NDK_HOME:?Set ANDROID_NDK_HOME to the Android NDK directory}"
    case "$(uname -s)" in
      Darwin) host=darwin-x86_64 ;;
      Linux) host=linux-x86_64 ;;
      *) echo "Unsupported NDK host" >&2; exit 1 ;;
    esac
    for abi in ${IMU_ANDROID_ABIS:-arm64-v8a}; do
      case "$abi" in
        arm64-v8a) target=aarch64-linux-android ;;
        x86_64) target=x86_64-linux-android ;;
        x86) target=i686-linux-android ;;
        armeabi-v7a) target=armv7-linux-androideabi ;;
        *) echo "Unknown Android ABI: $abi" >&2; exit 1 ;;
      esac
      build "$target"
      # Gradle links both bindings into one library. The standalone Android
      # profiler still loads a JNI-only library without React Native.
      if [[ "$1" == android-static ]]; then
        out="$module/android/build/rustStatic/$abi"
        mkdir -p "$out"
        ln -sf "$target_dir/$target/release/libtrainlcd_imu.a" "$out/libtrainlcd_imu.a"
        continue
      fi
      out="$module/android/build/rustJniLibs/$abi"
      mkdir -p "$out"
      compiler="${target/armv7-/armv7a-}"
      "$ndk/toolchains/llvm/prebuilt/$host/bin/${compiler}24-clang" \
        -shared -fPIC -I"$module/include" "$module/android/bridge.c" \
        "$target_dir/$target/release/libtrainlcd_imu.a" \
        -Wl,-z,max-page-size=16384 -Wl,--exclude-libs,ALL -Wl,--no-undefined \
        -ldl -lm -llog -o "$out/libtrainlcd_imu.so"
    done
    ;;
  ios)
    for target in aarch64-apple-ios aarch64-apple-ios-sim x86_64-apple-ios; do
      build "$target"
    done
    mkdir -p "$target_dir/simulator"
    lipo -create "$target_dir/"{aarch64-apple-ios-sim,x86_64-apple-ios}/release/libtrainlcd_imu.a \
      -output "$target_dir/simulator/libtrainlcd_imu.a"
    output="$module/ios/TrainLCDImuCore.xcframework"
    rm -rf "$output"
    xcodebuild -create-xcframework \
      -library "$target_dir/aarch64-apple-ios/release/libtrainlcd_imu.a" -headers "$module/include" \
      -library "$target_dir/simulator/libtrainlcd_imu.a" -headers "$module/include" \
      -output "$output"
    ;;
  *) echo "Usage: bash scripts/build-imu-rust.sh android|android-static|ios" >&2; exit 1 ;;
esac
