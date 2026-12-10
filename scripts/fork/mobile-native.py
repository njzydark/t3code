#!/usr/bin/env python3
"""Generated-native adjustments and artifact checks for the fork-only CI build."""

from datetime import datetime, timezone
import hashlib
import json
from pathlib import Path
import plistlib
import re
import struct
import subprocess
import sys
import xml.etree.ElementTree as ET
import zipfile

try:
    import tomllib
except ModuleNotFoundError:
    tomllib = None


APP_ID = "com.t3tools.t3code"
ANDROID_NS = "{http://schemas.android.com/apk/res/android}"


def require(condition, message):
    if not condition:
        raise ValueError(message)


def check_versions(build_number, ios=False, version=""):
    if ios:
        require(re.fullmatch(r"[1-9][0-9]{0,3}(?:\.(?:0|[1-9][0-9]?)){0,2}", build_number),
                "iOS build must have at most 4.2.2 digits without leading zeros")
    else:
        require(re.fullmatch(r"[1-9][0-9]{0,9}", build_number) and int(build_number) <= 2100000000,
                "Android build must be a positive integer up to 2100000000")
    if version:
        require(re.fullmatch(r"(?:0|[1-9][0-9]*)\.(?:0|[1-9][0-9]*)\.(?:0|[1-9][0-9]*)", version),
                "Mobile app version must contain exactly three integers without leading zeros")


def check_config(config, ios_bundle_id=APP_ID):
    require(config["name"] == "T3 Code", "Production app name must remain T3 Code")
    require(config["ios"]["bundleIdentifier"] == ios_bundle_id, "iOS bundle ID changed")
    require(config["android"]["package"] == APP_ID, "Android package changed")
    require(config["extra"]["appVariant"] == "production", "Production variant required")
    require(config["updates"]["enabled"] is False, "Official Expo OTA must be disabled")
    require(config["runtimeVersion"] == {"policy": "appVersion"}, "appVersion policy required")


def prepare_ios(native, build_number, version="", team_id="", bundle_id=""):
    expo_files = list(native.glob("*/Supporting/Expo.plist"))
    require(expo_files, "Generated iOS Expo.plist not found")
    for path in expo_files:
        config = plistlib.loads(path.read_bytes())
        require(config.get("EXUpdatesEnabled") is False, "Native iOS OTA is not disabled")
    updated = []
    for path in native.rglob("*.plist"):
        if "Pods" in path.parts:
            continue
        config = plistlib.loads(path.read_bytes())
        if "CFBundleVersion" in config:
            config["CFBundleVersion"] = build_number
            if version:
                config["CFBundleShortVersionString"] = version
            path.write_bytes(plistlib.dumps(config, sort_keys=False))
            updated.append(path)
    require(updated, "No generated iOS bundle versions found")
    if team_id:
        pbxproj = native / "T3Code.xcodeproj/project.pbxproj"
        require(pbxproj.is_file(), "Generated T3Code.xcodeproj/project.pbxproj not found")
        text = pbxproj.read_text()
        text = re.sub(r'(CURRENT_PROJECT_VERSION\s*=\s*)[^;]+;', rf'\g<1>"{build_number}";', text)
        if version:
            text = re.sub(r'(MARKETING_VERSION\s*=\s*)[^;]+;', rf'\g<1>{version};', text)
        text = re.sub(r'(DEVELOPMENT_TEAM\s*=\s*)[^;]+;', rf'\g<1>{team_id};', text)
        pbxproj.write_text(text)
    if bundle_id and bundle_id != APP_ID:
        main_ent = next(native.glob("T3Code/*.entitlements"), None)
        require(main_ent is not None, "Main app entitlements not found")
        ent = plistlib.loads(main_ent.read_bytes())
        require(
            ent.get("aps-environment") in ("development", "production"),
            f"Expected aps-environment to be set, got {ent.get('aps-environment')!r}",
        )
        require(
            f"group.{bundle_id}" in (ent.get("com.apple.security.application-groups") or []),
            "Main app group missing",
        )
        require("com.apple.developer.associated-domains" not in ent, "Unexpected associated-domains entitlement")
        require("com.apple.developer.applesignin" not in ent, "Unexpected applesignin entitlement")


def decode_mobileprovision(path):
    raw = subprocess.check_output(["security", "cms", "-D", "-i", str(path)], stderr=subprocess.DEVNULL)
    return plistlib.loads(raw)


def discover_ios_profiles(profile_dirs, team_id, bundle_id, *, cert_sha1="", decoder=decode_mobileprovision):
    expected_bundle_ids = [bundle_id, f"{bundle_id}.widgets", f"{bundle_id}.sharing"]
    expected_app_ids = {f"{team_id}.{bid}": bid for bid in expected_bundle_ids}
    now_utc = datetime.now(timezone.utc).replace(tzinfo=None)
    cert_filter = cert_sha1.strip().upper()
    matched = {}
    for directory in profile_dirs:
        root = Path(directory)
        if not root.is_dir():
            continue
        for path in sorted(root.glob("*.mobileprovision")):
            try:
                data = decoder(path)
            except (subprocess.SubprocessError, plistlib.InvalidFileException, OSError):
                continue
            teams = data.get("TeamIdentifier") or []
            if team_id not in teams:
                continue
            expiration = data.get("ExpirationDate")
            if isinstance(expiration, datetime):
                exp_naive = expiration.astimezone(timezone.utc).replace(tzinfo=None) if expiration.tzinfo else expiration
                if exp_naive <= now_utc:
                    continue
            else:
                continue
            if data.get("ProvisionedDevices") or data.get("ProvisionsAllDevices"):
                continue
            entitlements = data.get("Entitlements") or {}
            if entitlements.get("get-task-allow") is True:
                continue
            app_id = entitlements.get("application-identifier")
            if app_id not in expected_app_ids:
                continue
            certs = [hashlib.sha1(cert).hexdigest().upper() for cert in (data.get("DeveloperCertificates") or [])]
            if cert_filter and cert_filter not in certs:
                continue
            target_bid = expected_app_ids[app_id]
            candidate = {
                "name": data["Name"],
                "uuid": data["UUID"],
                "expiration": exp_naive.isoformat() + "Z",
                "certSha1s": certs,
                "path": str(path),
                "_exp": exp_naive,
            }
            existing = matched.get(target_bid)
            if existing is None or candidate["_exp"] > existing["_exp"]:
                matched[target_bid] = candidate
    for info in matched.values():
        info.pop("_exp", None)
    missing = [bid for bid in expected_bundle_ids if bid not in matched]
    return matched, missing


def _upsert_pbx_setting(body, key, value):
    escaped = re.escape(key)
    pattern = rf"(?m)^(\s*{escaped}\s*=\s*)[^;]+;"
    if re.search(pattern, body):
        return re.sub(pattern, lambda match: f"{match.group(1)}{value};", body)
    indent_match = re.search(r"(?m)^(\s+)\S", body)
    indent = indent_match.group(1) if indent_match else "\t\t\t\t"
    suffix = "" if body.endswith("\n") else "\n"
    return f"{body}{suffix}{indent}{key} = {value};\n"


def configure_ios_manual_signing(pbxproj_path, profiles_by_bundle_id, team_id, code_sign_identity):
    path = Path(pbxproj_path)
    text = path.read_text()
    text = re.sub(r"(ProvisioningStyle\s*=\s*)Automatic;", r"\1Manual;", text)
    configured = set()

    def replace_block(match):
        prefix, body, suffix = match.groups()
        bid_match = re.search(r'(?m)^\s*PRODUCT_BUNDLE_IDENTIFIER\s*=\s*"?([^";\r\n]+)"?\s*;', body)
        if not bid_match:
            return match.group(0)
        bid = bid_match.group(1).strip()
        if bid not in profiles_by_bundle_id:
            return match.group(0)
        profile_name = profiles_by_bundle_id[bid]
        updated = _upsert_pbx_setting(body, "CODE_SIGN_STYLE", "Manual")
        updated = _upsert_pbx_setting(updated, "DEVELOPMENT_TEAM", team_id)
        updated = _upsert_pbx_setting(updated, "CODE_SIGN_IDENTITY", f'"{code_sign_identity}"')
        updated = _upsert_pbx_setting(updated, '"CODE_SIGN_IDENTITY[sdk=iphoneos*]"', f'"{code_sign_identity}"')
        updated = _upsert_pbx_setting(updated, "PROVISIONING_PROFILE_SPECIFIER", f'"{profile_name}"')
        configured.add(bid)
        return f"{prefix}{updated}{suffix}"

    updated_text = re.sub(r"(buildSettings\s*=\s*\{)([^{}]*)(\};)", replace_block, text)
    missing = sorted(set(profiles_by_bundle_id) - configured)
    require(not missing, f"Could not configure manual signing for target bundle IDs: {', '.join(missing)}")
    path.write_text(updated_text)


def write_export_options(output_path, team_id, *, signing_style, signing_certificate="", profiles_by_bundle_id=None):
    options = {
        "method": "app-store-connect",
        "teamID": team_id,
        "signingStyle": signing_style,
        "stripSwiftSymbols": True,
        "uploadSymbols": True,
        "manageAppVersionAndBuildNumber": False,
    }
    if signing_style == "manual":
        require(signing_certificate, "Manual App Store export requires signingCertificate")
        require(profiles_by_bundle_id, "Manual App Store export requires provisioningProfiles")
        options["signingCertificate"] = signing_certificate
        options["provisioningProfiles"] = dict(profiles_by_bundle_id)
    Path(output_path).write_bytes(plistlib.dumps(options, sort_keys=False))


def prepare_android(native, build_number):
    manifest = ET.parse(native / "app/src/main/AndroidManifest.xml")
    updates = manifest.find(f".//meta-data[@{ANDROID_NS}name='expo.modules.updates.ENABLED']")
    require(updates is not None, "Generated Android Expo Updates metadata missing")
    require(updates.get(ANDROID_NS + "value") == "false", "Native Android OTA is not disabled")
    path = native / "app/build.gradle"
    source = path.read_text()
    application_ids = re.findall(
        r"""(?m)^\s*applicationId\s*(?:=\s*)?(['"])([^'"\r\n]+)\1\s*$""", source
    )
    require([value for _, value in application_ids] == [APP_ID], "Generated Android package changed")
    source, count = re.subn(r"(?m)^(\s*versionCode\s+)\d+\s*$", rf"\g<1>{build_number}", source)
    require(count == 1, "Expected exactly one generated Android versionCode")
    marker = "    signingConfigs {"
    require(source.count(marker) == 1, "Expo signingConfigs template changed")
    source = source.replace(marker, marker + """
        forkSelfUse {
            storeFile file(System.getenv("FORK_ANDROID_KEYSTORE"))
            storePassword System.getenv("FORK_ANDROID_STORE_PASSWORD")
            keyAlias System.getenv("FORK_ANDROID_KEY_ALIAS")
            keyPassword System.getenv("FORK_ANDROID_KEY_PASSWORD")
        }""")
    source, count = re.subn(
        r"signingConfig signingConfigs\.debug\b",
        "signingConfig signingConfigs.forkSelfUse",
        source,
    )
    require(count == 2, "Expo debug/release signing template changed; review instead of silently using a debug key")
    path.write_text(source)


def _parse_versions_toml(text):
    if tomllib is not None:
        return tomllib.loads(text)["versions"]
    versions = {}
    in_versions = False
    for raw_line in text.splitlines():
        line = raw_line.split("#", 1)[0].strip()
        if not line:
            continue
        if line.startswith("[") and line.endswith("]"):
            in_versions = line == "[versions]"
            continue
        if in_versions and "=" in line:
            key, value = line.split("=", 1)
            versions[key.strip()] = value.strip().strip('"').strip("'")
    return versions


def android_sdk_packages(catalog):
    versions = _parse_versions_toml(catalog.read_text())
    compile_sdk = str(versions["compileSdk"])
    # Google's base platform package names include the minor version starting at API 37.
    if compile_sdk.isdecimal() and int(compile_sdk) >= 37:
        compile_sdk += ".0"
    return [
        f"platforms;android-{compile_sdk}",
        f"build-tools;{versions['buildTools']}",
        f"ndk;{versions['ndkVersion']}",
    ]


def verify_zip(archive):
    require(archive.testzip() is None, "ZIP CRC/integrity check failed")
    names = archive.namelist()
    require(len(set(names)) == len(names), "Archive contains duplicate paths")
    require(all(not n.startswith("/") and ".." not in n.split("/") for n in names), "Unsafe archive paths")


def verify_ipa(path, build_number, version="", *, bundle_id=APP_ID, signed=False):
    with zipfile.ZipFile(path) as archive:
        verify_zip(archive)
        names = archive.namelist()
        name_set = set(names)
        roots = [name for name in names if re.fullmatch(r"Payload/[^/]+\.app/Info.plist", name)]
        require(len(roots) == 1, "IPA must contain exactly one Payload/*.app")
        root = roots[0].removesuffix("Info.plist")
        info = plistlib.loads(archive.read(roots[0]))
        require(info["CFBundleIdentifier"] == bundle_id, "IPA bundle ID changed")
        require(info.get("CFBundleDisplayName") == "T3 Code", "IPA display name changed")
        require(info["CFBundleVersion"] == build_number, "IPA build number mismatch")
        if version:
            require(info["CFBundleShortVersionString"] == version, "IPA app version mismatch")
        require(info["CFBundleSupportedPlatforms"] == ["iPhoneOS"], "IPA is not an iOS device build")
        executable = archive.read(root + info["CFBundleExecutable"])
        require(len(executable) >= 32, "IPA executable missing or empty")
        require(struct.unpack_from("<II", executable) == (0xFEEDFACF, 0x0100000C), "Expected an arm64 Mach-O device executable")
        require(archive.getinfo(root + "main.jsbundle").file_size > 0, "IPA bundled JavaScript missing or empty")
        if signed:
            require(root + "_CodeSignature/CodeResources" in name_set, "Signed IPA missing main app code signature")
            require(root + "embedded.mobileprovision" in name_set, "Signed IPA missing main app provisioning profile")
        else:
            require(not any(n.startswith(root + "_CodeSignature/") or n.endswith("embedded.mobileprovision") for n in names), "IPA unexpectedly signed or provisioned")
        expo = plistlib.loads(archive.read(root + "Expo.plist"))
        require(expo.get("EXUpdatesEnabled") is False, "Packaged IPA enables Expo OTA")
        for name in names:
            if re.fullmatch(re.escape(root) + r"PlugIns/[^/]+\.appex/Info.plist", name):
                extension = plistlib.loads(archive.read(name))
                require(extension["CFBundleIdentifier"].startswith(bundle_id + "."), "Extension bundle ID changed")
                require(extension["CFBundleVersion"] == build_number, "Extension build number mismatch")
                if version:
                    require(extension["CFBundleShortVersionString"] == version, "Extension app version mismatch")
                if signed:
                    ext_root = name.removesuffix("Info.plist")
                    require(ext_root + "_CodeSignature/CodeResources" in name_set, f"Signed IPA missing extension signature: {ext_root}")
                    require(ext_root + "embedded.mobileprovision" in name_set, f"Signed IPA missing extension profile: {ext_root}")


def verify_apk(path):
    with zipfile.ZipFile(path) as archive:
        verify_zip(archive)
        for name in ["AndroidManifest.xml", "classes.dex", "assets/index.android.bundle"]:
            require(archive.getinfo(name).file_size > 0, f"APK missing or empty {name}")
        require(any(name.startswith("lib/arm64-v8a/") and name.endswith(".so") for name in archive.namelist()), "APK lacks arm64 native libraries")


def main():
    command, raw_path, *args = sys.argv[1:]
    path = Path(raw_path)
    if command == "config":
        ios_bundle_id = args[0] if len(args) > 0 and args[0] else APP_ID
        check_config(json.loads(path.read_text()), ios_bundle_id=ios_bundle_id)
    elif command == "prepare-ios":
        prepare_ios(
            path,
            args[0],
            args[1] if len(args) > 1 else "",
            args[2] if len(args) > 2 else "",
            args[3] if len(args) > 3 else "",
        )
    elif command == "configure-ios-signing":
        allow_automatic = "--allow-automatic" in args
        positional = [arg for arg in args if arg != "--allow-automatic"]
        export_plist, team_id, bundle_id, cert_sha1, signing_identity, *profile_dirs = positional
        matched, missing = discover_ios_profiles(profile_dirs, team_id, bundle_id, cert_sha1=cert_sha1)
        if not missing:
            profiles_map = {bid: info["name"] for bid, info in matched.items()}
            configure_ios_manual_signing(path, profiles_map, team_id, signing_identity)
            write_export_options(
                export_plist,
                team_id,
                signing_style="manual",
                signing_certificate=cert_sha1 or signing_identity,
                profiles_by_bundle_id=profiles_map,
            )
            print(json.dumps({"signingStyle": "manual", "profiles": profiles_map}))
        elif allow_automatic:
            write_export_options(export_plist, team_id, signing_style="automatic")
            print(json.dumps({"signingStyle": "automatic", "missingProfiles": missing}))
        else:
            raise ValueError(
                f"Missing App Store provisioning profiles for {', '.join(missing)} matching team {team_id}."
            )
    elif command == "prepare-android":
        prepare_android(path, args[0])
    elif command == "android-sdk":
        print("\n".join(android_sdk_packages(path)))
    elif command == "ipa":
        signed = "--signed" in args
        positional = [arg for arg in args if arg != "--signed"]
        verify_ipa(
            path,
            positional[0],
            positional[1] if len(positional) > 1 else "",
            bundle_id=positional[2] if len(positional) > 2 and positional[2] else APP_ID,
            signed=signed,
        )
    elif command == "versions":
        check_versions(raw_path, args[0] == "ios", args[1] if len(args) > 1 else "")
    elif command == "apk":
        verify_apk(path)
    else:
        raise ValueError(f"Unknown mobile helper command: {command}")


if __name__ == "__main__":
    try:
        main()
    except (ValueError, KeyError, OSError, zipfile.BadZipFile) as error:
        sys.exit(f"Mobile build validation failed: {error}")
