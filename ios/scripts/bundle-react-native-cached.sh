#!/bin/bash
# Reuses the React Native JS/Hermes bundle, copied assets, and composed source
# map across targets (e.g. App Clip and main app) within a single CI archive.
#
# Opt-in: active only when TRAINLCD_RN_BUNDLE_CACHE_DIR is set (CI workflows
# point it at a fresh per-archive directory under $RUNNER_TEMP) during a
# Release archive (ACTION=install). Local Xcode builds and Xcode Cloud leave
# the variable unset and delegate directly to react-native-xcode.sh.
#
# Invoked by @sentry/react-native/scripts/sentry-xcode.sh via `sentry-cli
# react-native xcode`, which replaces NODE_BINARY/HERMES_CLI_PATH with itself
# and passes SENTRY_RN_SOURCEMAP_REPORT + SENTRY_RN_REAL_NODE_BINARY.

set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PROJECT_ROOT="${PROJECT_ROOT:-$(cd "${SCRIPT_DIR}/../.." && pwd)}"
RN_XCODE_SCRIPT="${TRAINLCD_RN_XCODE_SCRIPT:-${PROJECT_ROOT}/node_modules/react-native/scripts/react-native-xcode.sh}"

# Expo SDK 59's fetch reads even JSON responses through ReadableStream.
# Expo CLI adds the streams polyfill before app startup on both build paths.
if [[ -z "${CLI_PATH:-}" && -z "${BUNDLE_COMMAND:-}" ]]; then
  export CLI_PATH="${PROJECT_ROOT}/node_modules/expo/bin/cli"
  export BUNDLE_COMMAND="export:embed"
fi

# Use ${1+"$@"} rather than "$@" so macOS /bin/bash 3.2 with `set -u` does not
# fail with "unbound variable" when invoked with zero positional arguments.
passthrough() {
  exec "$RN_XCODE_SCRIPT" ${1+"$@"}
}

CACHE_ROOT="${TRAINLCD_RN_BUNDLE_CACHE_DIR:-}"
if [[ -z "$CACHE_ROOT" ]]; then
  passthrough ${1+"$@"}
fi

if [[ "${ACTION:-}" != "install" ]]; then
  passthrough ${1+"$@"}
fi

if [[ -n "${SKIP_BUNDLING:-}" ]]; then
  passthrough ${1+"$@"}
fi

case "${CONFIGURATION:-}" in
  ""|*Debug*)
    passthrough ${1+"$@"}
    ;;
esac

if [[ -z "${CONFIGURATION_BUILD_DIR:-}" || -z "${UNLOCALIZED_RESOURCES_FOLDER_PATH:-}" ]]; then
  passthrough ${1+"$@"}
fi

# Asset catalog compilation depends on target-specific Info.plist settings.
if [[ -n "${INFOPLIST_FILE:-}" && -x /usr/libexec/PlistBuddy ]]; then
  info_plist_path="$INFOPLIST_FILE"
  if [[ "$info_plist_path" != /* && -n "${SRCROOT:-}" ]]; then
    info_plist_path="${SRCROOT}/${info_plist_path}"
  fi
  if [[ -f "$info_plist_path" ]]; then
    use_asset_catalog="$(/usr/libexec/PlistBuddy -c 'Print :RCTUseAssetCatalog' "$info_plist_path" 2>/dev/null || true)"
    case "$(printf '%s' "$use_asset_catalog" | tr '[:upper:]' '[:lower:]')" in
      true|yes|1)
        passthrough ${1+"$@"}
        ;;
    esac
  fi
fi

# sentry-cli replaces NODE_BINARY with itself and exports the real Node path in
# SENTRY_RN_REAL_NODE_BINARY. Never call $NODE_BINARY for helper JSON work.
REAL_NODE="${SENTRY_RN_REAL_NODE_BINARY:-${NODE_BINARY:-node}}"

BUNDLE_NAME="${BUNDLE_NAME:-main}"
BUNDLE_COMMAND="${BUNDLE_COMMAND:-bundle}"
DEST="${CONFIGURATION_BUILD_DIR}/${UNLOCALIZED_RESOURCES_FOLDER_PATH}"

if [[ -n "${ENTRY_FILE:-}" ]]; then
  RESOLVED_ENTRY_FILE="$ENTRY_FILE"
elif [[ -s "${PROJECT_ROOT}/index.ios.js" ]]; then
  RESOLVED_ENTRY_FILE="${1:-index.ios.js}"
else
  RESOLVED_ENTRY_FILE="${1:-index.js}"
fi

EMIT_SOURCEMAP=0
if [[ -n "${SOURCEMAP_FILE:-}" ]]; then
  EMIT_SOURCEMAP=1
fi

SENTRY_WRAPPED=0
if [[ -n "${SENTRY_RN_SOURCEMAP_REPORT:-}" ]]; then
  SENTRY_WRAPPED=1
fi

# When wrapped by sentry-cli, require SOURCEMAP_FILE so cached hits always
# provide a valid sourcemap path in SENTRY_RN_SOURCEMAP_REPORT.
if [[ "$SENTRY_WRAPPED" -eq 1 && "$EMIT_SOURCEMAP" -eq 0 ]]; then
  passthrough ${1+"$@"}
fi

sha256_stdin() {
  if command -v shasum >/dev/null 2>&1; then
    shasum -a 256 | awk '{print $1}'
  else
    sha256sum | awk '{print $1}'
  fi
}

CACHE_KEY="$(
  printf '%s\0' \
    "v1" \
    "CONFIGURATION=${CONFIGURATION:-}" \
    "PLATFORM_NAME=${PLATFORM_NAME:-}" \
    "IS_MACCATALYST=${IS_MACCATALYST:-}" \
    "APP_VARIANT=${APP_VARIANT:-}" \
    "EXPO_PUBLIC_RIDE_GUIDANCE=${EXPO_PUBLIC_RIDE_GUIDANCE:-}" \
    "EXPO_PUBLIC_RIDE_PROFILE=${EXPO_PUBLIC_RIDE_PROFILE:-}" \
    "ENTRY_FILE=${RESOLVED_ENTRY_FILE}" \
    "BUNDLE_NAME=${BUNDLE_NAME}" \
    "CLI_PATH=${CLI_PATH:-}" \
    "BUNDLE_COMMAND=${BUNDLE_COMMAND}" \
    "BUNDLE_CONFIG=${BUNDLE_CONFIG:-}" \
    "USE_HERMES=${USE_HERMES:-}" \
    "EMIT_SOURCEMAP=${EMIT_SOURCEMAP}" \
    "SENTRY_WRAPPED=${SENTRY_WRAPPED}" \
    "EXTRA_PACKAGER_ARGS=${EXTRA_PACKAGER_ARGS:-}" \
    "CONFIG_JSON=${CONFIG_JSON:-}" \
    "CONFIG_CMD=${CONFIG_CMD:-}" \
    "NODE_ARGS=${NODE_ARGS:-}" \
    | sha256_stdin
)"

mkdir -p "$CACHE_ROOT"
ENTRY_DIR="${CACHE_ROOT}/${CACHE_KEY}"
LOCK_DIR="${CACHE_ROOT}/.lock-${CACHE_KEY}"
STAGING_DIR=""
BEFORE_LIST=""
LOCK_ACQUIRED=0

cleanup() {
  if [[ -n "$BEFORE_LIST" ]]; then
    rm -f "$BEFORE_LIST"
  fi
  if [[ -n "$STAGING_DIR" ]]; then
    rm -rf "$STAGING_DIR"
  fi
  if [[ "$LOCK_ACQUIRED" -eq 1 ]]; then
    rmdir "$LOCK_DIR" 2>/dev/null || true
  fi
}
trap cleanup EXIT

acquire_lock() {
  local attempts=0
  local max_attempts=1200 # 600s max wait if another target is mid-bundle
  while ! mkdir "$LOCK_DIR" 2>/dev/null; do
    attempts=$((attempts + 1))
    if [[ "$attempts" -ge "$max_attempts" ]]; then
      echo "error: timed out waiting for React Native bundle cache lock (${LOCK_DIR})" >&2
      exit 1
    fi
    sleep 0.5
  done
  LOCK_ACQUIRED=1
}

cache_is_valid() {
  [[ -f "${ENTRY_DIR}/.ready" ]] || return 1
  [[ -f "${ENTRY_DIR}/bundle/${BUNDLE_NAME}.jsbundle" ]] || return 1
  if [[ "$EMIT_SOURCEMAP" -eq 1 ]]; then
    [[ -f "${ENTRY_DIR}/sourcemap.map" ]] || return 1
  fi
  [[ -f "${ENTRY_DIR}/hermes-mode" ]] || return 1
  return 0
}

write_sentry_report() {
  local report_path="$1"
  local bundle_path="$2"
  local sourcemap_path="$3"
  local hermes_mode="$4"

  "$REAL_NODE" -e '
    const fs = require("fs");
    const [reportPath, bundlePath, sourcemapPath, hermesMode] = process.argv.slice(1);
    const hasMap = sourcemapPath.length > 0;
    const isHermes = hermesMode === "1";
    const report = {
      packager_bundle_path: bundlePath,
      packager_sourcemap_path: hasMap ? sourcemapPath : null,
      hermes_bundle_path: isHermes ? bundlePath : null,
      hermes_sourcemap_path: isHermes && hasMap ? sourcemapPath : null,
    };
    fs.writeFileSync(reportPath, JSON.stringify(report));
  ' "$report_path" "$bundle_path" "$sourcemap_path" "$hermes_mode"
}

read_hermes_mode_from_report() {
  local report_path="$1"
  "$REAL_NODE" -e '
    const fs = require("fs");
    const reportPath = process.argv[1];
    const data = JSON.parse(fs.readFileSync(reportPath, "utf8"));
    if (!data.packager_bundle_path || !data.packager_sourcemap_path) {
      process.stdout.write("invalid");
      process.exit(0);
    }
    const isHermes = Boolean(data.hermes_bundle_path && data.hermes_sourcemap_path);
    process.stdout.write(isHermes ? "1" : "0");
  ' "$report_path"
}

acquire_lock

if cache_is_valid; then
  mkdir -p "$DEST"
  cp -f "${ENTRY_DIR}/bundle/${BUNDLE_NAME}.jsbundle" "${DEST}/${BUNDLE_NAME}.jsbundle"

  if [[ -d "${ENTRY_DIR}/dest-outputs" ]]; then
    shopt -s nullglob dotglob
    for item in "${ENTRY_DIR}/dest-outputs"/*; do
      base="$(basename "$item")"
      rm -rf "${DEST}/${base}"
      cp -a "$item" "${DEST}/${base}"
    done
    shopt -u nullglob dotglob
  fi

  rm -rf "${DEST}/RNAssets.bundle"

  if [[ "$EMIT_SOURCEMAP" -eq 1 ]]; then
    mkdir -p "$(dirname "$SOURCEMAP_FILE")"
    cp -f "${ENTRY_DIR}/sourcemap.map" "$SOURCEMAP_FILE"
  fi

  if [[ "$SENTRY_WRAPPED" -eq 1 ]]; then
    hermes_mode="$(cat "${ENTRY_DIR}/hermes-mode")"
    write_sentry_report \
      "$SENTRY_RN_SOURCEMAP_REPORT" \
      "${DEST}/${BUNDLE_NAME}.jsbundle" \
      "${SOURCEMAP_FILE:-}" \
      "$hermes_mode"
  fi

  echo "[TrainLCD] Reused cached React Native bundle (${CACHE_KEY:0:12}) for ${TARGET_NAME:-target}"
  exit 0
fi

# Cache miss: snapshot existing entries in $DEST so we only cache outputs
# produced by Metro (assets/ and any additional top-level Metro outputs).
BEFORE_LIST="$(mktemp)"
if [[ -d "$DEST" ]]; then
  (cd "$DEST" && ls -A1) | LC_ALL=C sort > "$BEFORE_LIST"
fi

"$RN_XCODE_SCRIPT" ${1+"$@"}

BUNDLE_OUT="${DEST}/${BUNDLE_NAME}.jsbundle"
if [[ ! -f "$BUNDLE_OUT" ]]; then
  exit 0
fi
if [[ "$EMIT_SOURCEMAP" -eq 1 && ! -f "$SOURCEMAP_FILE" ]]; then
  exit 0
fi

hermes_mode="1"
if [[ "${USE_HERMES:-true}" == "false" ]]; then
  hermes_mode="0"
fi
if [[ "$SENTRY_WRAPPED" -eq 1 ]]; then
  if [[ ! -f "$SENTRY_RN_SOURCEMAP_REPORT" ]]; then
    exit 0
  fi
  detected_mode="$(read_hermes_mode_from_report "$SENTRY_RN_SOURCEMAP_REPORT")"
  if [[ "$detected_mode" == "invalid" ]]; then
    # Incomplete report from sentry-cli; do not poison the cache.
    exit 0
  fi
  hermes_mode="$detected_mode"
fi

STAGING_DIR="${CACHE_ROOT}/.staging-${CACHE_KEY}-$$"
rm -rf "$STAGING_DIR"
mkdir -p "${STAGING_DIR}/bundle" "${STAGING_DIR}/dest-outputs"

cp -f "$BUNDLE_OUT" "${STAGING_DIR}/bundle/${BUNDLE_NAME}.jsbundle"

if [[ -d "$DEST" ]]; then
  while IFS= read -r entry; do
    [[ -z "$entry" ]] && continue
    if [[ "$entry" == "${BUNDLE_NAME}.jsbundle" || "$entry" == "RNAssets.bundle" ]]; then
      continue
    fi
    if [[ "$entry" == "assets" ]] || ! grep -Fqx -- "$entry" "$BEFORE_LIST"; then
      cp -a "${DEST}/${entry}" "${STAGING_DIR}/dest-outputs/${entry}"
    fi
  done < <(cd "$DEST" && ls -A1)
fi

if [[ "$EMIT_SOURCEMAP" -eq 1 ]]; then
  cp -f "$SOURCEMAP_FILE" "${STAGING_DIR}/sourcemap.map"
fi

printf '%s\n' "$hermes_mode" > "${STAGING_DIR}/hermes-mode"
: > "${STAGING_DIR}/.ready"

rm -rf "$ENTRY_DIR"
mv "$STAGING_DIR" "$ENTRY_DIR"
STAGING_DIR=""
echo "[TrainLCD] Cached React Native bundle (${CACHE_KEY:0:12}) from ${TARGET_NAME:-target}"
