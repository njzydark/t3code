#!/usr/bin/env bash
set -euo pipefail

fail() {
  echo "error: $*" >&2
  exit 1
}

[[ "$(uname -s)" == Darwin ]] || fail "Local iOS TestFlight prebuild requires macOS."
command -v xcodebuild >/dev/null || fail "Xcode command line tools are required."
command -v pod >/dev/null || fail "CocoaPods (pod) is required."

root="$(cd "$(dirname "$0")/../.." && pwd)"
mobile="$root/apps/mobile"

bundle_id="${T3CODE_IOS_BUNDLE_ID:-}"
team_id="${T3CODE_IOS_TEAM_ID:-}"
[[ -n "$bundle_id" ]] || fail "Set T3CODE_IOS_BUNDLE_ID (e.g. com.njzydark.t3code)."
[[ -n "$team_id" ]] || fail "Set T3CODE_IOS_TEAM_ID (10-char Apple Team ID)."
[[ -z "$(git -C "$root" ls-files "apps/mobile/ios")" ]] || fail "Refusing to overwrite tracked apps/mobile/ios."

# Default to Asia/Shanghai date-based version and build number matching fork releases.
read -r default_version default_build < <(
  TZ=Asia/Shanghai date '+%Y.%-m.%-d %y%m.%-d.1'
)
export APP_VARIANT=production
export T3CODE_MOBILE_UPDATES_ENABLED=0
export MOBILE_VERSION_POLICY=appVersion
export T3CODE_IOS_PERSONAL_TEAM=0
export T3CODE_IOS_BUNDLE_ID="$bundle_id"
export T3CODE_IOS_TEAM_ID="$team_id"
export T3CODE_MOBILE_UPSTREAM_BASELINE="${T3CODE_MOBILE_UPSTREAM_BASELINE:-$(node -p 'require(process.argv[1]).build.testflight.env.T3CODE_MOBILE_VERSION' "$mobile/eas.json")}"
export T3CODE_MOBILE_VERSION="${T3CODE_MOBILE_VERSION:-$default_version}"
export T3CODE_IOS_BUILD_NUMBER="${T3CODE_IOS_BUILD_NUMBER:-$default_build}"
export EXPO_NO_DOTENV=1
export EXPO_NO_TELEMETRY=1
export EXPO_NO_GIT_STATUS=1

cd "$mobile"
[[ -f node_modules/expo/template.tgz ]] || fail "Installed Expo template missing; run pnpm install first."

echo "==> Prebuilding iOS project for $T3CODE_IOS_BUNDLE_ID (Team $T3CODE_IOS_TEAM_ID, v$T3CODE_MOBILE_VERSION build $T3CODE_IOS_BUILD_NUMBER)"
pnpm exec expo prebuild --clean --platform ios --no-install \
  --template "$mobile/node_modules/expo/template.tgz" \
  --skip-dependency-update react,react-native

# Ensure all targets (main app + widgets + sharing) share the exact version, build number, and team ID.
python3 - "$mobile/ios" "$T3CODE_IOS_BUILD_NUMBER" "$T3CODE_MOBILE_VERSION" "$T3CODE_IOS_TEAM_ID" "$T3CODE_IOS_BUNDLE_ID" <<'PY'
from pathlib import Path
import plistlib
import re
import sys

ios_dir = Path(sys.argv[1])
build_number, version, team_id, bundle_id = sys.argv[2:6]

expo_plists = list(ios_dir.glob("*/Supporting/Expo.plist"))
assert expo_plists, "Generated Expo.plist not found"
for path in expo_plists:
    data = plistlib.loads(path.read_bytes())
    assert data.get("EXUpdatesEnabled") is False, f"EXUpdatesEnabled must be False in {path}"

updated_plists = []
for path in ios_dir.rglob("*.plist"):
    if "Pods" in path.parts:
        continue
    data = plistlib.loads(path.read_bytes())
    if "CFBundleVersion" in data:
        data["CFBundleVersion"] = build_number
        if "CFBundleShortVersionString" in data:
            data["CFBundleShortVersionString"] = version
        path.write_bytes(plistlib.dumps(data, sort_keys=False))
        updated_plists.append(str(path.relative_to(ios_dir)))
assert updated_plists, "No target Info.plist files found"

pbxproj = ios_dir / "T3Code.xcodeproj" / "project.pbxproj"
text = pbxproj.read_text()
# Update CURRENT_PROJECT_VERSION, MARKETING_VERSION, and DEVELOPMENT_TEAM across all native targets.
text = re.sub(r'(CURRENT_PROJECT_VERSION\s*=\s*)[^;]+;', rf'\g<1>"{build_number}";', text)
text = re.sub(r'(MARKETING_VERSION\s*=\s*)[^;]+;', rf'\g<1>{version};', text)
text = re.sub(r'(DEVELOPMENT_TEAM\s*=\s*)[^;]+;', rf'\g<1>{team_id};', text)
pbxproj.write_text(text)

# Verify entitlements match the expected bundle ID and push/app-group setup.
main_ent = next(ios_dir.glob("T3Code/*.entitlements"), None)
assert main_ent is not None, "Main app entitlements not found"
ent = plistlib.loads(main_ent.read_bytes())
assert ent.get("aps-environment") in ("development", "production"), (
    f"Expected aps-environment to be set, got {ent.get('aps-environment')!r}"
)
assert f"group.{bundle_id}" in (ent.get("com.apple.security.application-groups") or []), "Main app group missing"
assert "com.apple.developer.associated-domains" not in ent, "Unexpected associated-domains entitlement"
assert "com.apple.developer.applesignin" not in ent, "Unexpected applesignin entitlement"

print("Verified Info.plist targets:", ", ".join(sorted(updated_plists)))
print("Verified main entitlements:", sorted(ent.keys()))
PY

# Persist canonical Node binary path and custom distribution env vars so Xcode GUI
# build phases (ExpoConstants / React Native bundler) evaluate the same app.config.ts.
node_binary="$(node -p 'require("node:fs").realpathSync(process.execPath)')"
{
  printf 'export NODE_BINARY=%q\n' "$node_binary"
  printf 'export APP_VARIANT=%q\n' "$APP_VARIANT"
  printf 'export T3CODE_MOBILE_UPDATES_ENABLED=%q\n' "$T3CODE_MOBILE_UPDATES_ENABLED"
  printf 'export MOBILE_VERSION_POLICY=%q\n' "$MOBILE_VERSION_POLICY"
  printf 'export T3CODE_IOS_PERSONAL_TEAM=%q\n' "$T3CODE_IOS_PERSONAL_TEAM"
  printf 'export T3CODE_IOS_BUNDLE_ID=%q\n' "$T3CODE_IOS_BUNDLE_ID"
  printf 'export T3CODE_IOS_TEAM_ID=%q\n' "$T3CODE_IOS_TEAM_ID"
  printf 'export T3CODE_MOBILE_UPSTREAM_BASELINE=%q\n' "$T3CODE_MOBILE_UPSTREAM_BASELINE"
  printf 'export T3CODE_MOBILE_VERSION=%q\n' "$T3CODE_MOBILE_VERSION"
  printf 'export T3CODE_IOS_BUILD_NUMBER=%q\n' "$T3CODE_IOS_BUILD_NUMBER"
  if [[ -n "${T3CODE_IOS_APP_NAME:-}" ]]; then
    printf 'export T3CODE_IOS_APP_NAME=%q\n' "$T3CODE_IOS_APP_NAME"
  fi
} > "$mobile/ios/.xcode.env.local"

echo "==> Installing CocoaPods"
(cd "$mobile/ios" && pod install)

echo ""
echo "Ready for Xcode Archive:"
echo "  open $mobile/ios/T3Code.xcworkspace"
