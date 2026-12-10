#!/usr/bin/env bash
set -euo pipefail

fail() { echo "::error::$*" >&2; exit 1; }
root="$(cd "$(dirname "$0")/../.." && pwd)"
mobile="$root/apps/mobile"
helper="$root/scripts/fork/mobile-native.py"
platform="${1:-}"
[[ "$platform" == ios || "$platform" == android ]] || fail 'Usage: mobile-build.sh ios|android'
[[ "${GITHUB_ACTIONS:-}" == true ]] || fail 'Run this script in the disposable fork-mobile workflow, not a live checkout.'
if [[ "$platform" == ios ]]; then
  export MOBILE_BUILD_NUMBER="${FORK_IOS_BUILD_NUMBER:-${MOBILE_BUILD_NUMBER:-}}"
fi
python3 "$helper" versions "${MOBILE_BUILD_NUMBER:-}" "$platform" "${T3CODE_MOBILE_VERSION:-}"
[[ -n "${T3CODE_MOBILE_VERSION:-}" ]] || unset T3CODE_MOBILE_VERSION
[[ -z "$(git -C "$root" ls-files "apps/mobile/$platform")" ]] || fail 'Refusing to overwrite tracked native files.'

export APP_VARIANT=production T3CODE_MOBILE_UPDATES_ENABLED=0 MOBILE_VERSION_POLICY=appVersion
export EXPO_NO_DOTENV=1 EXPO_NO_TELEMETRY=1 EXPO_NO_GIT_STATUS=1 EXPO_OFFLINE=1 NODE_ENV=production
export T3CODE_IOS_PERSONAL_TEAM=0
unset SKIP_BUNDLING

ios_testflight=false
if [[ "$platform" == ios && "${FORK_IOS_TESTFLIGHT:-false}" == true ]]; then
  ios_testflight=true
  export T3CODE_IOS_BUNDLE_ID="${T3CODE_IOS_BUNDLE_ID:-com.njzydark.t3code}"
  export T3CODE_IOS_TEAM_ID="${T3CODE_IOS_TEAM_ID:-QNA45M2ZL8}"
  export T3CODE_IOS_BUILD_NUMBER="$MOBILE_BUILD_NUMBER"
else
  unset T3CODE_IOS_BUNDLE_ID T3CODE_IOS_TEAM_ID T3CODE_IOS_BUILD_NUMBER
fi

work="$(mktemp -d "${RUNNER_TEMP:-/tmp}/fork-mobile.XXXXXX")"
temp_keychain=""
original_keychains=()
installed_profiles=()
cleanup() {
  if (( ${#original_keychains[@]} > 0 )); then
    security list-keychains -d user -s "${original_keychains[@]}" >/dev/null 2>&1 || true
  fi
  if [[ -n "$temp_keychain" && -f "$temp_keychain" ]]; then
    security delete-keychain "$temp_keychain" >/dev/null 2>&1 || true
  fi
  if (( ${#installed_profiles[@]} > 0 )); then
    rm -f -- "${installed_profiles[@]}" >/dev/null 2>&1 || true
  fi
  rm -rf "$work"
}
trap cleanup EXIT

out="$root/artifacts/fork-mobile/$platform"
mkdir -p "$out"
command -v ccache >/dev/null || fail 'The fork-mobile workflow must install ccache before building.'
cd "$mobile"

asc_key_id=""
asc_issuer_id=""
asc_key_file=""
asc_keys_dir=""
ios_cert_sha1=""
ios_cert_name=""
ios_signing_style=""
ios_testflight_uploaded=false
expected_app_id="com.t3tools.t3code"

if [[ "$platform" == ios ]]; then
  [[ "$(uname -s)" == Darwin ]] || fail 'iOS device builds require macOS.'
  xcode_version="$(xcodebuild -version | awk '/^Xcode / { print $2 }')"
  sdk_version="$(xcrun --sdk iphoneos --show-sdk-version)"
  if [[ "${RUNNER_ENVIRONMENT:-}" == self-hosted ]]; then
    echo "Self-hosted macOS runner detected: Xcode $xcode_version / iphoneos SDK $sdk_version"
  else
    [[ "$xcode_version" == 26.6 ]] || fail "Expected Xcode 26.6, got $xcode_version. Do not silently fall back to another Xcode."
    [[ "$sdk_version" == 26.5 ]] || fail "Expected iOS device SDK 26.5, got $sdk_version. Review the toolchain pin."
  fi
  minimum_xcode="$(ruby -r "$mobile/node_modules/react-native/scripts/cocoapods/helpers.rb" -e 'puts Helpers::Constants.min_xcode_version_supported')"
  python3 - "$xcode_version" "$minimum_xcode" <<'PY'
import sys
def version(value):
    parts = [int(part) for part in value.split('.')]
    return tuple(parts + [0] * (4 - len(parts)))
if version(sys.argv[1]) < version(sys.argv[2]):
    sys.exit(f"React Native requires Xcode >= {sys.argv[2]}; update the runner/toolchain pin.")
PY
  xcodebuild -version
  xcrun --sdk iphoneos --show-sdk-version
  command -v pod >/dev/null || fail 'The selected macOS image must provide CocoaPods.'

  if [[ "$ios_testflight" == true ]]; then
    expected_app_id="$T3CODE_IOS_BUNDLE_ID"

    # 1. Resolve App Store Connect API credentials (GitHub secrets take precedence; self-hosted local files as fallback).
    asc_supplied=0
    for key in APPLE_ASC_KEY_ID APPLE_ASC_ISSUER_ID APPLE_ASC_KEY_P8_BASE64; do
      [[ -z "${!key:-}" ]] || asc_supplied=$((asc_supplied + 1))
    done
    (( asc_supplied == 0 || asc_supplied == 3 )) || fail 'Provide all three App Store Connect secrets (APPLE_ASC_KEY_ID, APPLE_ASC_ISSUER_ID, APPLE_ASC_KEY_P8_BASE64), or none.'
    if (( asc_supplied == 3 )); then
      asc_key_id="$APPLE_ASC_KEY_ID"
      asc_issuer_id="$APPLE_ASC_ISSUER_ID"
      asc_keys_dir="$work/asc_keys"
      mkdir -p "$asc_keys_dir"
      chmod 700 "$asc_keys_dir"
      asc_key_file="$asc_keys_dir/AuthKey_${asc_key_id}.p8"
      python3 - "$asc_key_file" <<'PY'
import base64, os, sys
from pathlib import Path
Path(sys.argv[1]).write_bytes(base64.b64decode(''.join(os.environ['APPLE_ASC_KEY_P8_BASE64'].split()), validate=True))
PY
      chmod 600 "$asc_key_file"
    elif [[ "${RUNNER_ENVIRONMENT:-}" == self-hosted && -f "$HOME/.appstoreconnect/t3code-asc.json" ]]; then
      asc_meta="$(python3 - "$HOME/.appstoreconnect/t3code-asc.json" <<'PY'
import json, sys
data = json.load(open(sys.argv[1], encoding="utf-8"))
key_id = str(data.get("keyId") or "").strip()
issuer_id = str(data.get("issuerId") or "").strip()
if not key_id or not issuer_id:
    sys.exit("~/.appstoreconnect/t3code-asc.json must contain non-empty keyId and issuerId.")
print(key_id)
print(issuer_id)
PY
)"
      asc_key_id="$(printf '%s\n' "$asc_meta" | sed -n '1p')"
      asc_issuer_id="$(printf '%s\n' "$asc_meta" | sed -n '2p')"
      asc_keys_dir="$HOME/.appstoreconnect/private_keys"
      asc_key_file="$asc_keys_dir/AuthKey_${asc_key_id}.p8"
      [[ -f "$asc_key_file" ]] || fail "Missing local App Store Connect key file: $asc_key_file"
    else
      fail 'iOS TestFlight requires APPLE_ASC_KEY_ID, APPLE_ASC_ISSUER_ID, and APPLE_ASC_KEY_P8_BASE64 (or local ~/.appstoreconnect/t3code-asc.json on self-hosted macOS).'
    fi

    # 2. Resolve Apple Distribution signing identity (GitHub secrets .p12 or local self-hosted Keychain).
    p12_supplied=0
    for key in APPLE_CERTIFICATE_P12_BASE64 APPLE_CERTIFICATE_PASSWORD; do
      [[ -z "${!key:-}" ]] || p12_supplied=$((p12_supplied + 1))
    done
    (( p12_supplied == 0 || p12_supplied == 2 )) || fail 'Provide both APPLE_CERTIFICATE_P12_BASE64 and APPLE_CERTIFICATE_PASSWORD, or neither.'
    identity_source=""
    if (( p12_supplied == 2 )); then
      while IFS= read -r kc; do
        kc="${kc#"${kc%%[![:space:]]*}"}"
        kc="${kc%\"}"
        kc="${kc#\"}"
        [[ -n "$kc" ]] && original_keychains+=("$kc")
      done < <(security list-keychains -d user)
      temp_keychain="$work/t3code-signing.keychain-db"
      temp_pw="$(openssl rand -hex 24)"
      security create-keychain -p "$temp_pw" "$temp_keychain"
      security set-keychain-settings "$temp_keychain"
      security unlock-keychain -p "$temp_pw" "$temp_keychain"
      p12_path="$work/distribution.p12"
      python3 - "$p12_path" <<'PY'
import base64, os, sys
from pathlib import Path
Path(sys.argv[1]).write_bytes(base64.b64decode(''.join(os.environ['APPLE_CERTIFICATE_P12_BASE64'].split()), validate=True))
PY
      chmod 600 "$p12_path"
      security import "$p12_path" -k "$temp_keychain" -P "$APPLE_CERTIFICATE_PASSWORD" -A -T /usr/bin/codesign -T /usr/bin/security -T /usr/bin/xcodebuild
      security set-key-partition-list -S apple-tool:,apple:,codesign: -s -k "$temp_pw" "$temp_keychain" >/dev/null
      security list-keychains -d user -s "$temp_keychain" "${original_keychains[@]}"
      identity_source="$(security find-identity -v -p codesigning "$temp_keychain")"
    elif [[ "${RUNNER_ENVIRONMENT:-}" == self-hosted ]]; then
      if [[ -n "${APPLE_KEYCHAIN_PASSWORD:-}" ]]; then
        security unlock-keychain -p "$APPLE_KEYCHAIN_PASSWORD" "${APPLE_KEYCHAIN_NAME:-login.keychain-db}"
      fi
      identity_source="$(security find-identity -v -p codesigning)"
    else
      fail 'iOS TestFlight signing on GitHub-hosted macos-26 requires APPLE_CERTIFICATE_P12_BASE64 and APPLE_CERTIFICATE_PASSWORD secrets (or run on the self-hosted Mac runner / set ios_testflight=false).'
    fi

    cert_info="$(python3 - "$T3CODE_IOS_TEAM_ID" "$identity_source" <<'PY'
import re, sys
team_id = sys.argv[1]
output = sys.argv[2]
matches = re.findall(r'^\s*\d+\)\s+([0-9A-Fa-f]{40})\s+"([^"]+)"', output, re.M)
for sha1, name in matches:
    if ("Distribution" in name) and f"({team_id})" in name:
        print(sha1.upper())
        print(name)
        sys.exit(0)
sys.exit(f"No valid Apple/iPhone Distribution signing identity found for team {team_id} in Keychain.")
PY
)"
    ios_cert_sha1="$(printf '%s\n' "$cert_info" | sed -n '1p')"
    ios_cert_name="$(printf '%s\n' "$cert_info" | sed -n '2p')"
    echo "Using iOS signing identity: $ios_cert_name ($ios_cert_sha1)"

    # 3. Install optional provisioning profiles tarball supplied via GitHub Secret.
    if [[ -n "${APPLE_PROVISIONING_PROFILES_TAR_BASE64:-}" ]]; then
      mkdir -p "$work/profiles_tar" "$HOME/Library/MobileDevice/Provisioning Profiles"
      python3 - "$work/profiles.tar" <<'PY'
import base64, os, sys
from pathlib import Path
Path(sys.argv[1]).write_bytes(base64.b64decode(''.join(os.environ['APPLE_PROVISIONING_PROFILES_TAR_BASE64'].split()), validate=True))
PY
      tar -xf "$work/profiles.tar" -C "$work/profiles_tar"
      while IFS= read -r profile_file; do
        [[ -n "$profile_file" ]] || continue
        profile_uuid="$(python3 - "$profile_file" <<'PY'
import plistlib, subprocess, sys
raw = subprocess.check_output(["security", "cms", "-D", "-i", sys.argv[1]], stderr=subprocess.DEVNULL)
print(plistlib.loads(raw)["UUID"])
PY
)"
        dest="$HOME/Library/MobileDevice/Provisioning Profiles/${profile_uuid}.mobileprovision"
        if [[ ! -f "$dest" ]]; then
          installed_profiles+=("$dest")
        fi
        cp "$profile_file" "$dest"
      done < <(find "$work/profiles_tar" -type f -name '*.mobileprovision')
    fi
  fi
else
  [[ "$(java -version 2>&1 | head -1)" == *'"17.'* ]] || fail 'Android builds require JDK 17.'
  [[ -d "${ANDROID_HOME:-}" ]] || fail 'ANDROID_HOME must point to the hosted runner Android SDK.'
  export PATH="$ANDROID_HOME/cmdline-tools/latest/bin:$PATH"
  command -v sdkmanager >/dev/null || fail 'Android command-line tools are missing under ANDROID_HOME/cmdline-tools/latest.'
  supplied=0
  for key in ANDROID_KEYSTORE_BASE64 ANDROID_KEYSTORE_PASSWORD ANDROID_KEY_ALIAS ANDROID_KEY_PASSWORD; do
    [[ -z "${!key:-}" ]] || supplied=$((supplied + 1))
  done
  (( supplied == 0 || supplied == 4 )) || fail 'Provide all four Android signing secrets, or none. Refusing partial signing configuration.'
fi

vp exec expo config --type prebuild --json > "$work/config.json"
python3 "$helper" config "$work/config.json" "$expected_app_id"
# Use the installed Expo template and native bundlers, without EAS or an Expo login.
[[ -f node_modules/expo/template.tgz ]] || fail 'Installed Expo native template missing; refusing a remote template fallback.'
vp exec expo prebuild --clean --platform "$platform" --no-install \
  --template "$mobile/node_modules/expo/template.tgz" --skip-dependency-update react,react-native

if [[ "$platform" == ios ]]; then
  export USE_CCACHE=1
  derived="${RUNNER_TEMP:-$work}/fork-mobile-derived-data"
  if [[ "$ios_testflight" == true ]]; then
    python3 "$helper" prepare-ios "$mobile/ios" "$MOBILE_BUILD_NUMBER" "${T3CODE_MOBILE_VERSION:-}" "$T3CODE_IOS_TEAM_ID" "$T3CODE_IOS_BUNDLE_ID"
  else
    python3 "$helper" prepare-ios "$mobile/ios" "$MOBILE_BUILD_NUMBER" "${T3CODE_MOBILE_VERSION:-}"
  fi
  (cd ios && pod install)
  node_binary="$(node -p 'require("node:fs").realpathSync(process.execPath)')"
  {
    printf 'export NODE_BINARY=%q\n' "$node_binary"
    if [[ "$ios_testflight" == true ]]; then
      printf 'export APP_VARIANT=%q\n' "$APP_VARIANT"
      printf 'export T3CODE_MOBILE_UPDATES_ENABLED=%q\n' "$T3CODE_MOBILE_UPDATES_ENABLED"
      printf 'export MOBILE_VERSION_POLICY=%q\n' "$MOBILE_VERSION_POLICY"
      printf 'export T3CODE_IOS_PERSONAL_TEAM=%q\n' "$T3CODE_IOS_PERSONAL_TEAM"
      printf 'export T3CODE_IOS_BUNDLE_ID=%q\n' "$T3CODE_IOS_BUNDLE_ID"
      printf 'export T3CODE_IOS_TEAM_ID=%q\n' "$T3CODE_IOS_TEAM_ID"
      if [[ -n "${T3CODE_MOBILE_VERSION:-}" ]]; then
        printf 'export T3CODE_MOBILE_VERSION=%q\n' "$T3CODE_MOBILE_VERSION"
      fi
      printf 'export T3CODE_IOS_BUILD_NUMBER=%q\n' "$T3CODE_IOS_BUILD_NUMBER"
    fi
    if [[ -n "${T3CODE_UPSTREAM_BASELINE:-}" ]]; then
      printf 'export T3CODE_UPSTREAM_BASELINE=%q\n' "$T3CODE_UPSTREAM_BASELINE"
    fi
  } > ios/.xcode.env.local

  if [[ "$ios_testflight" == true ]]; then
    signing_plan_json="$(python3 "$helper" configure-ios-signing \
      "$mobile/ios/T3Code.xcodeproj/project.pbxproj" \
      "$work/ExportOptions.plist" \
      "$T3CODE_IOS_TEAM_ID" \
      "$T3CODE_IOS_BUNDLE_ID" \
      "$ios_cert_sha1" \
      "$ios_cert_name" \
      --allow-automatic \
      "$HOME/Library/MobileDevice/Provisioning Profiles")"
    ios_signing_style="$(python3 -c 'import json,sys; print(json.loads(sys.argv[1])["signingStyle"])' "$signing_plan_json")"
    echo "Configured iOS TestFlight signing: $signing_plan_json"

    xcode_auth_args=()
    if [[ "$ios_signing_style" == automatic ]]; then
      xcode_auth_args=(
        -allowProvisioningUpdates
        -authenticationKeyPath "$asc_key_file"
        -authenticationKeyID "$asc_key_id"
        -authenticationKeyIssuerID "$asc_issuer_id"
      )
    fi

    archive_path="$work/T3Code.xcarchive"
    export_dir="$work/export"
    mkdir -p "$export_dir"
    xcodebuild \
      -workspace ios/T3Code.xcworkspace -scheme T3Code -configuration Release \
      -sdk iphoneos -destination 'generic/platform=iOS' \
      -derivedDataPath "$derived" \
      -archivePath "$archive_path" \
      CURRENT_PROJECT_VERSION="$MOBILE_BUILD_NUMBER" ARCHS=arm64 ONLY_ACTIVE_ARCH=NO \
      ${xcode_auth_args[@]+"${xcode_auth_args[@]}"} \
      archive
    xcodebuild \
      -exportArchive \
      -archivePath "$archive_path" \
      -exportPath "$export_dir" \
      -exportOptionsPlist "$work/ExportOptions.plist" \
      ${xcode_auth_args[@]+"${xcode_auth_args[@]}"}

    exported_ipa="$(find "$export_dir" -maxdepth 1 -type f -name '*.ipa' | head -n 1)"
    [[ -n "$exported_ipa" && -f "$exported_ipa" ]] || fail 'xcodebuild -exportArchive did not produce an IPA.'
    artifact="$out/t3-code-ios-testflight-$MOBILE_BUILD_NUMBER.ipa"
    cp "$exported_ipa" "$artifact"
    python3 "$helper" ipa "$artifact" "$MOBILE_BUILD_NUMBER" "${T3CODE_MOBILE_VERSION:-}" "$T3CODE_IOS_BUNDLE_ID" --signed

    echo "==> Uploading signed iOS IPA to TestFlight (key $asc_key_id)"
    API_PRIVATE_KEYS_DIR="$asc_keys_dir" xcrun altool --upload-app \
      -f "$artifact" --type ios \
      --api-key "$asc_key_id" --api-issuer "$asc_issuer_id" \
      --show-progress
    ios_testflight_uploaded=true
    signing="Signed App Store iOS IPA ($T3CODE_IOS_BUNDLE_ID, Team $T3CODE_IOS_TEAM_ID, $ios_signing_style signing) uploaded to TestFlight."
  else
    xcodebuild \
      -workspace ios/T3Code.xcworkspace -scheme T3Code -configuration Release \
      -sdk iphoneos -destination 'generic/platform=iOS' \
      -derivedDataPath "$derived" \
      CODE_SIGNING_ALLOWED=NO CODE_SIGNING_REQUIRED=NO CODE_SIGN_IDENTITY= \
      DEVELOPMENT_TEAM= PROVISIONING_PROFILE_SPECIFIER= \
      CURRENT_PROJECT_VERSION="$MOBILE_BUILD_NUMBER" ARCHS=arm64 ONLY_ACTIVE_ARCH=NO build
    app="$derived/Build/Products/Release-iphoneos/T3Code.app"
    [[ -d "$app" ]] || fail 'Xcode did not produce the production device app.'
    mkdir -p "$work/Payload"
    ditto "$app" "$work/Payload/T3Code.app"
    artifact="$out/t3-code-ios-unsigned-$MOBILE_BUILD_NUMBER.ipa"
    (cd "$work" && ditto -c -k --keepParent Payload "$artifact")
    python3 "$helper" ipa "$artifact" "$MOBILE_BUILD_NUMBER" "${T3CODE_MOBILE_VERSION:-}"
    signing='Unsigned iOS device IPA. Re-sign before installation, including embedded extensions/frameworks. No Apple certificate or provisioning profile was used.'
  fi
else
  python3 "$helper" prepare-android "$mobile/android" "$MOBILE_BUILD_NUMBER"
  python3 "$helper" android-sdk "$mobile/node_modules/react-native/gradle/libs.versions.toml" > "$work/sdk-packages.txt"
  mapfile -t sdk_packages < "$work/sdk-packages.txt"
  # sdkmanager may close stdin early; retain its status rather than yes's SIGPIPE.
  set +o pipefail
  license_status=0
  yes | sdkmanager --licenses > "$work/sdk-licenses.log" 2>&1 || license_status=$?
  set -o pipefail
  (( license_status == 0 )) || { cat "$work/sdk-licenses.log"; fail 'Android SDK license acceptance failed.'; }
  sdkmanager "${sdk_packages[@]}" 'cmake;3.22.1'
  build_tools="${sdk_packages[1]#build-tools;}"
  export FORK_ANDROID_KEYSTORE="$work/self-use.keystore"
  if (( supplied == 4 )); then
    python3 - <<'PY'
import base64, os
from pathlib import Path
Path(os.environ['FORK_ANDROID_KEYSTORE']).write_bytes(base64.b64decode(''.join(os.environ['ANDROID_KEYSTORE_BASE64'].split()), validate=True))
PY
    export FORK_ANDROID_STORE_PASSWORD="$ANDROID_KEYSTORE_PASSWORD"
    export FORK_ANDROID_KEY_ALIAS="$ANDROID_KEY_ALIAS"
    export FORK_ANDROID_KEY_PASSWORD="$ANDROID_KEY_PASSWORD"
    signing='Android Release APK signed with the supplied persistent keystore. Keep the same keystore and alias for future upgrades.'
  elif (( supplied == 0 )); then
    export FORK_ANDROID_STORE_PASSWORD=android FORK_ANDROID_KEY_ALIAS=androiddebugkey FORK_ANDROID_KEY_PASSWORD=android
    keytool -genkeypair -noprompt -storetype JKS -keystore "$FORK_ANDROID_KEYSTORE" \
      -storepass:env FORK_ANDROID_STORE_PASSWORD -keypass:env FORK_ANDROID_KEY_PASSWORD \
      -alias "$FORK_ANDROID_KEY_ALIAS" -keyalg RSA -keysize 2048 -validity 10000 \
      -dname 'CN=Android Debug,O=Android,C=US'
    signing='Android Release APK signed with a freshly generated debug key for this run only. NOT a stable signing identity: later runs cannot upgrade this install; uninstalling loses local app data. Set all four keystore secrets for stable updates.'
    echo "::warning::$signing"
  fi
  chmod 600 "$FORK_ANDROID_KEYSTORE"
  (cd android && ./gradlew :app:assembleRelease --no-daemon --max-workers=2 \
    --build-cache --no-configuration-cache \
    -PreactNativeArchitectures=arm64-v8a,x86_64)
  artifact="$out/t3-code-android-$MOBILE_BUILD_NUMBER.apk"
  cp android/app/build/outputs/apk/release/app-release.apk "$artifact"
  python3 "$helper" apk "$artifact"
  "$ANDROID_HOME/build-tools/$build_tools/apksigner" verify --verbose --print-certs "$artifact" | tee "$artifact.signature.txt"
  "$ANDROID_HOME/build-tools/$build_tools/zipalign" -c -P 16 -v 4 "$artifact"
  "$ANDROID_HOME/build-tools/$build_tools/aapt" dump badging "$artifact" > "$work/badging.txt"
  grep -F "package: name='com.t3tools.t3code' versionCode='$MOBILE_BUILD_NUMBER'" "$work/badging.txt" >/dev/null || fail 'APK package ID or build number changed.'
  if [[ -n "${T3CODE_MOBILE_VERSION:-}" ]]; then
    grep -F "versionName='$T3CODE_MOBILE_VERSION'" "$work/badging.txt" >/dev/null || fail 'APK app version changed.'
  fi
  grep -F "application-label:'T3 Code'" "$work/badging.txt" >/dev/null || fail 'APK application name changed.'
  if grep -q '^application-debuggable' "$work/badging.txt"; then fail 'APK must be a non-debuggable Release build.'; fi
fi

python3 - "$artifact" "$platform" "$signing" "$work/config.json" "$expected_app_id" "$ios_testflight_uploaded" "$ios_signing_style" <<'PY'
import hashlib, json, os, subprocess, sys
from pathlib import Path
artifact = Path(sys.argv[1])
hasher = hashlib.sha256()
with artifact.open('rb') as stream:
    for chunk in iter(lambda: stream.read(1024 * 1024), b''):
        hasher.update(chunk)
digest = hasher.hexdigest()
(artifact.parent / f'{artifact.name}.sha256').write_text(f'{digest}  {artifact.name}\n')
provenance = {
    'artifact': artifact.name,
    'sha256': digest,
    'platform': sys.argv[2],
    'signing': sys.argv[3],
    'appVariant': 'production',
    'applicationId': sys.argv[5],
    'updatesEnabled': False,
    'runtimeVersionPolicy': 'appVersion',
    'buildNumber': os.environ['MOBILE_BUILD_NUMBER'],
    'appVersion': json.loads(Path(sys.argv[4]).read_text())['version'],
    **({'upstreamBaseline': os.environ['T3CODE_UPSTREAM_BASELINE']} if os.environ.get('T3CODE_UPSTREAM_BASELINE') else {}),
    'repository': os.environ['GITHUB_REPOSITORY'],
    'commit': subprocess.check_output(['git', 'rev-parse', 'HEAD'], text=True).strip(),
    'workflowRef': os.environ['GITHUB_WORKFLOW_REF'],
    'runUrl': f"{os.environ['GITHUB_SERVER_URL']}/{os.environ['GITHUB_REPOSITORY']}/actions/runs/{os.environ['GITHUB_RUN_ID']}",
    'runAttempt': os.environ['GITHUB_RUN_ATTEMPT'],
    'runnerEnvironment': os.environ.get('RUNNER_ENVIRONMENT'),
    'runnerImage': os.environ.get('ImageVersion'),
    'node': subprocess.check_output(['node', '--version'], text=True).strip(),
}
if sys.argv[2] == 'ios':
    provenance['xcode'] = subprocess.check_output(['xcodebuild', '-version'], text=True).strip()
    provenance['iphoneosSdk'] = subprocess.check_output(['xcrun', '--sdk', 'iphoneos', '--show-sdk-version'], text=True).strip()
    provenance['signed'] = sys.argv[6] == 'true'
    provenance['testflightUploaded'] = sys.argv[6] == 'true'
    if sys.argv[7]:
        provenance['signingStyle'] = sys.argv[7]
    if os.environ.get('T3CODE_IOS_TEAM_ID'):
        provenance['teamId'] = os.environ['T3CODE_IOS_TEAM_ID']
else:
    provenance['java'] = subprocess.check_output(['java', '-version'], stderr=subprocess.STDOUT, text=True).strip()
(artifact.parent / f'{artifact.name}.provenance.json').write_text(json.dumps(provenance, indent=2) + '\n')
PY
{
  printf '%s\n\n' "$signing"
  printf 'Production variant: T3 Code / %s. Official Expo OTA disabled. Runtime policy: appVersion. Build: %s.\n' "$expected_app_id" "$MOBILE_BUILD_NUMBER"
  printf 'Source: %s @ %s\n' "${GITHUB_REPOSITORY:-unknown}" "${GITHUB_SHA:-unknown}"
  printf 'See scripts/fork/mobile.md in the source checkout for installation and signing limitations.\n'
} > "$artifact.build.txt"
cat "$artifact.build.txt" >> "$GITHUB_STEP_SUMMARY"
