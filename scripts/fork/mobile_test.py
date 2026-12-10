#!/usr/bin/env python3
from datetime import datetime, timedelta, timezone
import hashlib
import importlib.util
from pathlib import Path
import plistlib
import struct
import tempfile
import unittest
import zipfile


spec = importlib.util.spec_from_file_location("mobile_native", Path(__file__).with_name("mobile-native.py"))
native = importlib.util.module_from_spec(spec)
spec.loader.exec_module(native)


class MobileBuildTests(unittest.TestCase):
    def test_date_versions_respect_each_native_platforms_numeric_limits(self):
        native.check_versions("2611.3.1", ios=True, version="2026.11.3")
        native.check_versions("2026110301", version="2026.11.3")
        for value in ["2026110301", "2611.003.1", "2611.3.100", "2611.3.1.1", "0"]:
            with self.subTest(ios=value), self.assertRaises(ValueError):
                native.check_versions(value, ios=True)
        for value in ["2100000001", "2611.3.1", "026110301", "0"]:
            with self.subTest(android=value), self.assertRaises(ValueError):
                native.check_versions(value)
        for value in ["2026.11", "2026.11.3-fork.1", "2026.11.03"]:
            with self.subTest(version=value), self.assertRaises(ValueError):
                native.check_versions("42", version=value)

    def test_config_rejects_ota_variant_and_identity_drift(self):
        config = {
            "name": "T3 Code", "ios": {"bundleIdentifier": native.APP_ID},
            "android": {"package": native.APP_ID}, "extra": {"appVariant": "production"},
            "updates": {"enabled": False}, "runtimeVersion": {"policy": "appVersion"},
        }
        native.check_config(config)
        for section, key, value in [
            ("updates", "enabled", True), ("ios", "bundleIdentifier", "com.example.fork"),
            ("android", "package", "com.example.fork"), ("extra", "appVariant", "development"),
            ("runtimeVersion", "policy", "fingerprint"),
        ]:
            with self.subTest(section=section):
                previous = config[section][key]
                config[section][key] = value
                with self.assertRaises(ValueError):
                    native.check_config(config)
                config[section][key] = previous

    def test_generated_android_signing_and_version_are_fail_closed(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            manifest = root / "app/src/main/AndroidManifest.xml"
            manifest.parent.mkdir(parents=True)
            manifest.write_text('''<manifest xmlns:android="http://schemas.android.com/apk/res/android"><application>
              <meta-data android:name="expo.modules.updates.ENABLED" android:value="false" />
              </application></manifest>''')
            gradle = root / "app/build.gradle"
            source = '''android {
    defaultConfig {
        applicationId "com.t3tools.t3code"
        versionCode 1
    }
    signingConfigs {
        debug { }
    }
    buildTypes {
        debug { signingConfig signingConfigs.debug }
        release { signingConfig signingConfigs.debug }
    }
}
'''
            for declaration in [
                'applicationId "com.t3tools.t3code"',
                "applicationId 'com.t3tools.t3code'",
                "applicationId = 'com.t3tools.t3code'",
            ]:
                with self.subTest(declaration=declaration):
                    gradle.write_text(source.replace('applicationId "com.t3tools.t3code"', declaration))
                    native.prepare_android(root, "123")
                    actual = gradle.read_text()
                    self.assertIn("versionCode 123", actual)
                    self.assertEqual(actual.count("signingConfig signingConfigs.forkSelfUse"), 2)
                    self.assertIn('System.getenv("FORK_ANDROID_KEYSTORE")', actual)
            for invalid in [
                source.replace("com.t3tools.t3code", "com.example.other"),
                source.replace('applicationId "com.t3tools.t3code"', 'applicationId "com.t3tools.t3code"\n        applicationId "com.example.other"'),
            ]:
                gradle.write_text(invalid)
                with self.assertRaisesRegex(ValueError, "package changed"):
                    native.prepare_android(root, "123")
            gradle.write_text(source.replace("signingConfigs {", "signingConfigs{"))
            with self.assertRaisesRegex(ValueError, "template changed"):
                native.prepare_android(root, "123")
            self.assertEqual(gradle.read_text(), source.replace("signingConfigs {", "signingConfigs{"))
            manifest.write_text(manifest.read_text().replace('value="false"', 'value="true"'))
            with self.assertRaisesRegex(ValueError, "OTA"):
                native.prepare_android(root, "123")

    def test_android_sdk_selects_the_published_base_platform_without_lowering_api(self):
        with tempfile.TemporaryDirectory() as directory:
            catalog = Path(directory) / "libs.versions.toml"
            for version, expected in [("36", "36"), ("37", "37.0"), ("37.1", "37.1")]:
                with self.subTest(version=version):
                    catalog.write_text(f'''[versions]
compileSdk = "{version}"
buildTools = "37.0.0"
ndkVersion = "27.1.12297006"
''')
                    self.assertEqual(native.android_sdk_packages(catalog), [
                        f"platforms;android-{expected}",
                        "build-tools;37.0.0",
                        "ndk;27.1.12297006",
                    ])

    def test_ios_versions_include_extensions_and_require_disabled_native_ota(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            expo = root / "T3Code/Supporting/Expo.plist"
            expo.parent.mkdir(parents=True)
            expo.write_bytes(plistlib.dumps({"EXUpdatesEnabled": False}))
            for name in ["T3Code", "Sharing", "Widgets"]:
                path = root / name / "Info.plist"
                path.parent.mkdir(exist_ok=True)
                path.write_bytes(plistlib.dumps({"CFBundleVersion": "1"}))
            native.prepare_ios(root, "2611.3.1", "2026.11.3")
            for path in root.glob("*/Info.plist"):
                config = plistlib.loads(path.read_bytes())
                self.assertEqual(config["CFBundleVersion"], "2611.3.1")
                self.assertEqual(config["CFBundleShortVersionString"], "2026.11.3")
            expo.write_bytes(plistlib.dumps({"EXUpdatesEnabled": True}))
            with self.assertRaisesRegex(ValueError, "OTA"):
                native.prepare_ios(root, "43")

    def test_ipa_rejects_simulator_missing_js_signatures_and_extension_version_drift(self):
        root = "Payload/T3Code.app/"
        info = {
            "CFBundleIdentifier": native.APP_ID, "CFBundleDisplayName": "T3 Code",
            "CFBundleVersion": "42", "CFBundleShortVersionString": "2026.11.3",
            "CFBundleSupportedPlatforms": ["iPhoneOS"],
            "CFBundleExecutable": "T3Code",
        }
        files = {
            root + "Info.plist": plistlib.dumps(info),
            root + "T3Code": struct.pack("<II", 0xFEEDFACF, 0x0100000C) + bytes(24),
            root + "main.jsbundle": b"bundled JavaScript",
            root + "Expo.plist": plistlib.dumps({"EXUpdatesEnabled": False}),
        }
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "device.ipa"
            for issue in [None, "simulator", "missing-js", "signature", "extension-version", "ota", "app-version", "extension-app-version"]:
                with self.subTest(issue=issue):
                    contents = dict(files)
                    if issue == "simulator":
                        contents[root + "Info.plist"] = plistlib.dumps({**info, "CFBundleSupportedPlatforms": ["iPhoneSimulator"]})
                    elif issue == "missing-js":
                        del contents[root + "main.jsbundle"]
                    elif issue == "signature":
                        contents[root + "_CodeSignature/CodeResources"] = b"signed"
                    elif issue == "extension-version":
                        contents[root + "PlugIns/Widgets.appex/Info.plist"] = plistlib.dumps({"CFBundleIdentifier": native.APP_ID + ".widgets", "CFBundleVersion": "1"})
                    elif issue == "ota":
                        contents[root + "Expo.plist"] = plistlib.dumps({"EXUpdatesEnabled": True})
                    elif issue == "app-version":
                        contents[root + "Info.plist"] = plistlib.dumps({**info, "CFBundleShortVersionString": "2.2.0"})
                    elif issue == "extension-app-version":
                        contents[root + "PlugIns/Widgets.appex/Info.plist"] = plistlib.dumps({
                            "CFBundleIdentifier": native.APP_ID + ".widgets",
                            "CFBundleVersion": "42", "CFBundleShortVersionString": "2.2.0",
                        })
                    with zipfile.ZipFile(path, "w") as archive:
                        for name, data in contents.items():
                            archive.writestr(name, data)
                    if issue is None:
                        native.verify_ipa(path, "42", "2026.11.3")
                    else:
                        with self.assertRaises((ValueError, KeyError)):
                            native.verify_ipa(path, "42", "2026.11.3")

    def test_apk_requires_embedded_js_and_arm64_libraries_and_valid_crc(self):
        files = {"AndroidManifest.xml": b"manifest", "classes.dex": b"dex", "assets/index.android.bundle": b"bundle", "lib/arm64-v8a/libreactnative.so": b"native"}
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "release.apk"
            for missing in [None, "assets/index.android.bundle", "lib/arm64-v8a/libreactnative.so"]:
                with self.subTest(missing=missing):
                    with zipfile.ZipFile(path, "w") as archive:
                        for name, data in files.items():
                            if name != missing:
                                archive.writestr(name, data)
                    if missing is None:
                        native.verify_apk(path)
                    else:
                        with self.assertRaises((ValueError, KeyError)):
                            native.verify_apk(path)
            with zipfile.ZipFile(path, "w") as archive:
                for name, data in files.items():
                    archive.writestr(name, data)
            path.write_bytes(path.read_bytes().replace(b"bundlePK", b"brokenPK", 1))
            with self.assertRaisesRegex(ValueError, "CRC"):
                native.verify_apk(path)

    def test_ios_testflight_signing_configuration_and_signed_ipa_verification(self):
        custom_id = "com.njzydark.t3code"
        team_id = "QNA45M2ZL8"
        config = {
            "name": "T3 Code", "ios": {"bundleIdentifier": custom_id},
            "android": {"package": native.APP_ID}, "extra": {"appVariant": "production"},
            "updates": {"enabled": False}, "runtimeVersion": {"policy": "appVersion"},
        }
        native.check_config(config, ios_bundle_id=custom_id)

        cert_bytes = b"dummy-distribution-cert"
        cert_sha1 = hashlib.sha1(cert_bytes).hexdigest().upper()
        future = datetime.now(timezone.utc) + timedelta(days=90)
        profiles_data = {
            "main.mobileprovision": {
                "Name": "T3Code Fork AppStore (1334)",
                "UUID": "029d1e8e-9231-4ce3-bd98-6bc745c4f32e",
                "TeamIdentifier": [team_id],
                "ExpirationDate": future,
                "DeveloperCertificates": [cert_bytes],
                "Entitlements": {"application-identifier": f"{team_id}.{custom_id}"},
            },
            "widgets.mobileprovision": {
                "Name": "T3Code Fork Widgets AppStore (1749)",
                "UUID": "ff127eb9-c5bc-42fb-9584-4b764e60f446",
                "TeamIdentifier": [team_id],
                "ExpirationDate": future,
                "DeveloperCertificates": [cert_bytes],
                "Entitlements": {"application-identifier": f"{team_id}.{custom_id}.widgets"},
            },
            "sharing.mobileprovision": {
                "Name": "T3Code Fork Sharing AppStore (2197)",
                "UUID": "050127bd-41e9-4d86-bd42-fadc2932bf49",
                "TeamIdentifier": [team_id],
                "ExpirationDate": future,
                "DeveloperCertificates": [cert_bytes],
                "Entitlements": {"application-identifier": f"{team_id}.{custom_id}.sharing"},
            },
        }
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            profiles_dir = root / "profiles"
            profiles_dir.mkdir()
            for filename in profiles_data:
                (profiles_dir / filename).write_bytes(b"cms")
            matched, missing = native.discover_ios_profiles(
                [profiles_dir], team_id, custom_id, cert_sha1=cert_sha1,
                decoder=lambda path: profiles_data[Path(path).name],
            )
            self.assertEqual(missing, [])
            profiles_map = {bid: info["name"] for bid, info in matched.items()}

            pbxproj = root / "project.pbxproj"
            pbxproj.write_text(f'''
TargetAttributes = {{
    AAA = {{ ProvisioningStyle = Automatic; }};
}};
buildSettings = {{
    CODE_SIGN_STYLE = Automatic;
    DEVELOPMENT_TEAM = ARK85ZXQ4Z;
    PRODUCT_BUNDLE_IDENTIFIER = "{custom_id}";
}};
buildSettings = {{
    CODE_SIGN_STYLE = Automatic;
    DEVELOPMENT_TEAM = ARK85ZXQ4Z;
    PRODUCT_BUNDLE_IDENTIFIER = {custom_id}.widgets;
}};
buildSettings = {{
    CODE_SIGN_STYLE = Automatic;
    DEVELOPMENT_TEAM = ARK85ZXQ4Z;
    PRODUCT_BUNDLE_IDENTIFIER = "{custom_id}.sharing";
}};
''')
            native.configure_ios_manual_signing(pbxproj, profiles_map, team_id, "iPhone Distribution: Test (QNA45M2ZL8)")
            updated = pbxproj.read_text()
            self.assertIn("ProvisioningStyle = Manual;", updated)
            self.assertEqual(updated.count("CODE_SIGN_STYLE = Manual;"), 3)
            self.assertIn('PROVISIONING_PROFILE_SPECIFIER = "T3Code Fork AppStore (1334)";', updated)
            self.assertIn('PROVISIONING_PROFILE_SPECIFIER = "T3Code Fork Widgets AppStore (1749)";', updated)
            self.assertIn('PROVISIONING_PROFILE_SPECIFIER = "T3Code Fork Sharing AppStore (2197)";', updated)

            export_plist = root / "ExportOptions.plist"
            native.write_export_options(
                export_plist, team_id, signing_style="manual",
                signing_certificate=cert_sha1, profiles_by_bundle_id=profiles_map,
            )
            exported = plistlib.loads(export_plist.read_bytes())
            self.assertEqual(exported["method"], "app-store-connect")
            self.assertEqual(exported["manageAppVersionAndBuildNumber"], False)
            self.assertEqual(exported["provisioningProfiles"], profiles_map)

            ipa = root / "signed.ipa"
            app_root = "Payload/T3Code.app/"
            base_files = {
                app_root + "Info.plist": plistlib.dumps({
                    "CFBundleIdentifier": custom_id, "CFBundleDisplayName": "T3 Code",
                    "CFBundleVersion": "2612.11.1", "CFBundleShortVersionString": "2026.12.11",
                    "CFBundleSupportedPlatforms": ["iPhoneOS"], "CFBundleExecutable": "T3Code",
                }),
                app_root + "T3Code": struct.pack("<II", 0xFEEDFACF, 0x0100000C) + bytes(24),
                app_root + "main.jsbundle": b"bundled JavaScript",
                app_root + "Expo.plist": plistlib.dumps({"EXUpdatesEnabled": False}),
                app_root + "_CodeSignature/CodeResources": b"signed",
                app_root + "embedded.mobileprovision": b"profile",
                app_root + "PlugIns/Widgets.appex/Info.plist": plistlib.dumps({
                    "CFBundleIdentifier": custom_id + ".widgets",
                    "CFBundleVersion": "2612.11.1", "CFBundleShortVersionString": "2026.12.11",
                }),
                app_root + "PlugIns/Widgets.appex/_CodeSignature/CodeResources": b"signed",
                app_root + "PlugIns/Widgets.appex/embedded.mobileprovision": b"profile",
            }
            for drop in [None, app_root + "embedded.mobileprovision", app_root + "PlugIns/Widgets.appex/_CodeSignature/CodeResources"]:
                with self.subTest(drop=drop):
                    with zipfile.ZipFile(ipa, "w") as archive:
                        for name, data in base_files.items():
                            if name != drop:
                                archive.writestr(name, data)
                    if drop is None:
                        native.verify_ipa(ipa, "2612.11.1", "2026.12.11", bundle_id=custom_id, signed=True)
                    else:
                        with self.assertRaises(ValueError):
                            native.verify_ipa(ipa, "2612.11.1", "2026.12.11", bundle_id=custom_id, signed=True)


if __name__ == "__main__":
    unittest.main()
