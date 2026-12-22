#!/usr/bin/env python3
from contextlib import chdir
from datetime import date, datetime
import hashlib
import importlib.util
import json
import os
from pathlib import Path
import shutil
import tempfile
import subprocess
import unittest
from unittest.mock import patch
import urllib.error


spec = importlib.util.spec_from_file_location("fork_release", Path(__file__).with_name("release.py"))
release = importlib.util.module_from_spec(spec)
spec.loader.exec_module(release)

runner_spec = importlib.util.spec_from_file_location(
    "resolve_macos_runner", Path(__file__).with_name("resolve-macos-runner.py")
)
runner_resolver = importlib.util.module_from_spec(runner_spec)
runner_spec.loader.exec_module(runner_resolver)


class ReleaseTests(unittest.TestCase):
    def test_plan_uses_git_ancestry_and_excludes_upstream_and_previously_released_commits(self):
        class FrozenDateTime(datetime):
            @classmethod
            def now(cls, tz=None):
                return cls(2026, 11, 4, 1, tzinfo=tz)

        with tempfile.TemporaryDirectory() as directory, chdir(directory):
            def git(*args):
                return subprocess.check_output(["git", *args], text=True, stderr=subprocess.DEVNULL).strip()

            git("init", "-b", "main")
            git("config", "user.email", "build@example.invalid")
            git("config", "user.name", "Fork Build Test")
            package = Path("apps/desktop/package.json")
            package.parent.mkdir(parents=True)
            package.write_text('{"version":"0.1.6"}')
            git("add", ".")
            mobile = Path("apps/mobile")
            mobile.mkdir()
            (mobile / "app.config.ts").write_text('  version: repoEnv.T3CODE_MOBILE_VERSION ?? "2.6.2",')
            (mobile / "eas.json").write_text(json.dumps({
                "build": {"testflight": {"env": {"T3CODE_MOBILE_VERSION": "3.0.0"}}}
            }))
            git("add", "apps/mobile")
            git("commit", "-m", "upstream baseline")
            baseline = git("rev-parse", "HEAD")
            git("update-ref", "refs/remotes/origin/main", baseline)
            (mobile / "app.config.ts").write_text('  version: repoEnv.T3CODE_MOBILE_VERSION ?? "2026.11.4",')
            Path("relay.txt").write_text("relay enabled\n")
            git("add", ".")
            git("commit", "-m", "previous relay feature")
            released = git("rev-parse", "HEAD")
            git("tag", "fork-20261103.1")
            Path("relay.txt").write_text("relay enabled with reconnect\n")
            git("add", ".")
            git("commit", "-m", "fix relay reconnect")
            source = git("rev-parse", "HEAD")
            env = {
                "GITHUB_SHA": source, "GITHUB_REPOSITORY": "njzydark/t3code",
                "GITHUB_SERVER_URL": "https://github.com", "GITHUB_RUN_ID": "42",
                "GITHUB_OUTPUT": str(Path(directory) / "outputs"),
                "GITHUB_STEP_SUMMARY": str(Path(directory) / "summary"),
                "RELEASE_TARGET": "web", "RELEASE_MOBILE": "all", "RELEASE_RELAY": "false",
                "RELEASE_PUBLISH_RELAY": "false", "RELEASE_NOTES": "Reconnect no longer stalls.",
            }
            for rebased in [False, True]:
                with self.subTest(rebased=rebased):
                    if rebased:
                        git("switch", "--detach", baseline)
                        Path("upstream.txt").write_text("upstream update\n")
                        git("add", "upstream.txt")
                        git("commit", "-m", "upstream update")
                        baseline = git("rev-parse", "HEAD")
                        git("update-ref", "refs/remotes/origin/main", baseline)
                        git("cherry-pick", released, source)
                        source = git("rev-parse", "HEAD")
                        env["GITHUB_SHA"] = source
                        shutil.rmtree("release-plan")
                    env["RELEASE_IOS_TESTFLIGHT"] = "true" if rebased else "false"
                    with patch.dict(os.environ, env), patch.object(release, "datetime", FrozenDateTime):
                        release.make_plan()
                    plan = json.loads(Path("release-plan/fork-release.json").read_text())
                    ios_version = "3.0.0" if rebased else "2.6.2"
                    self.assertIn(f"ios_baseline={ios_version} · main@{baseline[:7]}", Path("outputs").read_text())
                    self.assertIn(f"android_baseline=2.6.2 · main@{baseline[:7]}", Path("outputs").read_text())
                    self.assertEqual(plan["mobile_version"], "2026.11.4")
                    self.assertEqual(plan["commit"], source)
                    self.assertEqual(plan["upstream_base"], baseline)
                    self.assertEqual(plan["tag"], "fork-20261104.1")
                    self.assertEqual(git("rev-parse", "fork-20261103.1"), released)
                    notes = Path("release-plan/release-notes.md").read_text()
                    self.assertIn("fix relay reconnect", notes)
                    self.assertIn(env["RELEASE_NOTES"], notes)
                    self.assertNotIn("previous relay feature", notes)
                    self.assertNotIn("upstream baseline", notes)
                    self.assertNotIn("upstream update", notes)
                    self.assertIn(f"version=0.1.6-fork.20261104.1.g{baseline[:7]}", Path("outputs").read_text())
                    self.assertIn(f"upstream_baseline=0.1.6 · main@{baseline[:7]}", Path("outputs").read_text())
            git("tag", "fork-20261104.1", source)
            git("switch", "--detach", released)
            env["GITHUB_SHA"] = released
            with patch.dict(os.environ, env), patch.object(release, "datetime", FrozenDateTime):
                with self.assertRaises(subprocess.CalledProcessError):
                    release.make_plan()

    def test_date_versions_increment_across_days_months_and_upstream_versions(self):
        tags = ["v0.1.6", "fork-20261102.9", "fork-20261103.1", "fork-20261103.2"]
        plan = release.release_plan(date(2026, 11, 3), "0.1.6-preview.1", tags, "all", "all", True)
        self.assertEqual(plan["tag"], "fork-20261103.3")
        self.assertEqual(plan["version"], "0.1.6-fork.20261103.3")
        self.assertEqual(plan["mobile_version"], "2026.11.3")
        self.assertEqual(plan["ios_build"], "2611.3.3")
        self.assertEqual(plan["android_build"], "2026110303")
        self.assertEqual(plan["previous_tag"], "fork-20261103.2")
        self.assertEqual(len(plan["artifacts"]), 8)
        for target, mobile, relay, expected in [
            ("none", "none", True, ["relay-linux-amd64-core", "relay-linux-amd64-web"]),
            ("none", "ios", False, ["t3-code-ios-self-use-2611.3.1"]),
            ("none", "android", False, ["t3-code-android-self-use-2026110301"]),
            ("none", "all", False, ["t3-code-ios-self-use-2611.3.1", "t3-code-android-self-use-2026110301"]),
            ("macos-cli-web", "ios", True, [
                "fork-desktop-macos-arm64-0.1.6-fork.20261103.1",
                "fork-cli-linux-x64-0.1.6-fork.20261103.1",
                "fork-web-0.1.6-fork.20261103.1",
                "t3-code-ios-self-use-2611.3.1",
                "relay-linux-amd64-core",
                "relay-linux-amd64-web",
            ]),
            ("desktop-all", "none", False, ["fork-desktop-macos-arm64-0.1.6-fork.20261103.1",
                                            "fork-desktop-linux-x64-0.1.6-fork.20261103.1"]),
            ("cli-linux-x64", "none", False, ["fork-cli-linux-x64-0.1.6-fork.20261103.1"]),
        ]:
            with self.subTest(target=target, mobile=mobile, relay=relay):
                selected = release.release_plan(date(2026, 11, 3), "0.1.6", [], target, mobile, relay)
                self.assertEqual(selected["artifacts"], expected)
        with self.assertRaisesRegex(ValueError, "Select at least one"):
            release.release_plan(date(2026, 11, 3), "0.1.6", [], "none", "none", False)
        previous_ios = (2611, 3, 3)
        previous_android = int(plan["android_build"])
        for day in [date(2026, 11, 4), date(2026, 12, 1), date(2027, 1, 1)]:
            plan = release.release_plan(day, "0.2.0", tags, "web", "none", False)
            ios = tuple(map(int, plan["ios_build"].split(".")))
            self.assertGreater(ios, previous_ios)
            self.assertGreater(int(plan["android_build"]), previous_android)
            self.assertLessEqual(int(plan["android_build"]), 2100000000)
            self.assertEqual(plan["artifacts"], [f"fork-web-{plan['version']}"])
            previous_ios, previous_android = ios, int(plan["android_build"])
        for tags, day in [
            (["fork-20261104.1"], date(2026, 11, 3)),
            (["fork-20261103.99"], date(2026, 11, 3)),
            ([], date(2100, 1, 1)),
        ]:
            with self.subTest(tags=tags, day=day), self.assertRaises(ValueError):
                release.release_plan(day, "0.1.6", tags, "all", "all", True)

    def test_assembly_requires_the_selected_assets_commit_version_and_checksums(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            downloads = root / "downloaded"
            plan = release.release_plan(date(2026, 11, 3), "0.1.6", [], "web", "none", False)
            plan.update(commit="a" * 40, repository="njzydark/t3code", relay_images=[])
            plan_dir = downloads / "fork-release-plan"
            plan_dir.mkdir(parents=True)
            (plan_dir / "fork-release.json").write_text(json.dumps(plan))
            artifact_dir = downloads / plan["artifacts"][0]
            artifact_dir.mkdir()
            unselected = downloads / "t3-code-ios-self-use-2611.3.1"
            unselected.mkdir()
            (unselected / "old.ipa").write_bytes(b"unselected build")
            artifact = artifact_dir / "web.tar.gz"
            artifact.write_bytes(b"packaged web")
            provenance = artifact_dir / "fork-web-provenance.json"
            data = {"commit": plan["commit"], "repository": plan["repository"], "version": plan["version"]}
            provenance.write_text(json.dumps(data))
            sums = artifact_dir / "fork-web-SHA256SUMS.txt"

            def checksum():
                sums.write_text("".join(
                    f"{hashlib.sha256(path.read_bytes()).hexdigest()}  {path.name}\n"
                    for path in [artifact, provenance]
                ))

            checksum()
            with patch.dict(os.environ, GITHUB_SHA=plan["commit"], GITHUB_REPOSITORY=plan["repository"]):
                output = root / "release"
                release.assemble(downloads, output)
                self.assertEqual((output / artifact.name).read_bytes(), artifact.read_bytes())
                self.assertFalse((output / "old.ipa").exists())
                manifest = output / "SHA256SUMS.txt"
                self.assertEqual(manifest.read_text(), "".join(
                    f"{hashlib.sha256(path.read_bytes()).hexdigest()}  {path.name}\n"
                    for path in sorted(output.iterdir()) if path != manifest
                ))
                for key, value in [("commit", "b" * 40), ("repository", "other/repo"), ("version", "0.1.6")]:
                    with self.subTest(key=key):
                        provenance.write_text(json.dumps({**data, key: value}))
                        checksum()
                        with self.assertRaisesRegex(ValueError, "mismatch"):
                            release.verify_artifact(artifact_dir, plan)
                provenance.write_text(json.dumps(data))
                checksum()
                artifact.write_bytes(b"corrupt download")
                with self.assertRaisesRegex(ValueError, "Checksum mismatch"):
                    release.verify_artifact(artifact_dir, plan)
                sums.write_text(f"{'0' * 64}  ../secret\n")
                with self.assertRaisesRegex(ValueError, "Invalid checksum"):
                    release.verify_artifact(artifact_dir, plan)
                plan["artifacts"].append("missing-android")
                (plan_dir / "fork-release.json").write_text(json.dumps(plan))
                checksum()
                with self.assertRaises(FileNotFoundError):
                    release.assemble(downloads, root / "missing")

    def test_mobile_and_relay_metadata_must_match_the_release_plan(self):
        plan = release.release_plan(date(2026, 11, 3), "0.1.6", [], "all", "all", True)
        plan.update(ios_baseline="3.0.0 · main@1234567", commit="a" * 40, repository="njzydark/t3code", relay_images=["ghcr.io/test:version-core"])
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            binary = root / "device.ipa"
            binary.write_bytes(b"ipa")
            (root / "device.ipa.sha256").write_text(f"{hashlib.sha256(b'ipa').hexdigest()}  device.ipa\n")
            metadata = root / "device.ipa.provenance.json"
            data = {"commit": plan["commit"], "repository": plan["repository"], "platform": "ios",
                    "upstreamBaseline": plan["ios_baseline"], "appVersion": plan["mobile_version"], "buildNumber": plan["ios_build"]}
            metadata.write_text(json.dumps(data))
            release.verify_artifact(root, plan)
            for baseline in [None, "0.1.6 · main@1234567"]:
                metadata.write_text(json.dumps({**data, "upstreamBaseline": baseline}))
                with self.assertRaisesRegex(ValueError, "Mobile upstream baseline mismatch"):
                    release.verify_artifact(root, plan)
            for key, value in [("appVersion", "2.2.0"), ("buildNumber", "42")]:
                metadata.write_text(json.dumps({**data, key: value}))
                with self.assertRaisesRegex(ValueError, "Mobile version mismatch"):
                    release.verify_artifact(root, plan)
            metadata.unlink()
            relay = root / "relay-core-build.txt"
            relay.write_text(f"commit={plan['commit']}\nimage=ghcr.io/test:version-core\nplatform=linux/amd64\n")
            release.verify_artifact(root, plan)
            relay.write_text(f"commit={plan['commit']}\nimage=ghcr.io/test:wrong-core\n")
            with self.assertRaisesRegex(ValueError, "Image version mismatch"):
                release.verify_artifact(root, plan)

    def test_draft_refuses_published_releases_and_tags_for_other_commits(self):
        with tempfile.TemporaryDirectory() as directory, chdir(directory):
            assets = Path("release-assets")
            assets.mkdir()
            plan = {"tag": "fork-20261104.1", "commit": "a" * 40}
            (assets / "fork-release.json").write_text(json.dumps(plan))
            env = {"GITHUB_SHA": plan["commit"], "RELEASE_TAG": plan["tag"],
                   "GITHUB_REPOSITORY": "njzydark/t3code"}
            with patch.dict(os.environ, env):
                with patch.object(release, "gh_api", return_value={"draft": False}):
                    with self.assertRaisesRegex(ValueError, "published release"):
                        release.draft()
                for reference in [{"type": "commit", "sha": "b" * 40},
                                  {"type": "tag", "sha": plan["commit"]}]:
                    with self.subTest(reference=reference):
                        with patch.object(release, "gh_api", side_effect=[{"draft": True}, {"object": reference}]):
                            with self.assertRaisesRegex(ValueError, "different commit"):
                                release.draft()

    def test_macos_runner_resolver_supports_auto_fallback_and_manual_overrides(self):
        online_mac = [
            {
                "name": "njzyMacBook-Air-t3code",
                "status": "online",
                "labels": [{"name": "self-hosted"}, {"name": "macOS"}, {"name": "ARM64"}, {"name": "ios"}, {"name": "macos-build"}],
            }
        ]
        offline_mac = [{**online_mac[0], "status": "offline"}]

        runner, _, warning = runner_resolver.resolve_macos_runner(
            "auto", "ios", repository="njzydark/t3code", token="tok", fetcher=lambda *_: online_mac
        )
        self.assertEqual(runner, ["self-hosted", "macOS", "ARM64", "ios"])
        self.assertIsNone(warning)

        runner, _, warning = runner_resolver.resolve_macos_runner(
            "auto", "macos-build", repository="njzydark/t3code", token="tok", fetcher=lambda *_: offline_mac
        )
        self.assertEqual(runner, "macos-26")
        self.assertIsNone(warning)

        def forbidden(*_):
            raise urllib.error.HTTPError("https://api.github.com", 403, "Forbidden", {}, None)

        runner, _, warning = runner_resolver.resolve_macos_runner(
            "auto", "ios", repository="njzydark/t3code", token="tok", fetcher=forbidden
        )
        self.assertEqual(runner, "macos-26")
        self.assertIn("RUNNER_DISCOVERY_TOKEN", warning)

        runner, _, _ = runner_resolver.resolve_macos_runner("self-hosted", "macos-build")
        self.assertEqual(runner, ["self-hosted", "macOS", "ARM64", "macos-build"])

        runner, _, _ = runner_resolver.resolve_macos_runner("github", "ios")
        self.assertEqual(runner, "macos-26")

    def test_assemble_accepts_signed_macos_updater_metadata_and_updates_notes(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            downloads = root / "downloaded"
            plan = release.release_plan(date(2026, 11, 3), "0.1.6", [], "desktop-macos-arm64", "none", False, upstream_short="161d82c")
            self.assertEqual(plan["version"], "0.1.6-fork.20261103.1.g161d82c")
            plan.update(commit="a" * 40, repository="njzydark/t3code", relay_images=[])
            plan_dir = downloads / "fork-release-plan"
            plan_dir.mkdir(parents=True)
            (plan_dir / "fork-release.json").write_text(json.dumps(plan))
            (plan_dir / "release-notes.md").write_text(
                "- Desktop application names and package IDs are unchanged; official automatic updates are disabled.\n"
                + release.UNSIGNED_MACOS_NOTE + "\n"
            )
            artifact_dir = downloads / plan["artifacts"][0]
            artifact_dir.mkdir()
            dmg = artifact_dir / f"T3-Code-{plan['version']}-arm64.dmg"
            zip_pkg = artifact_dir / f"T3-Code-{plan['version']}-arm64.zip"
            latest = artifact_dir / "latest-mac.yml"
            blockmap = artifact_dir / f"T3-Code-{plan['version']}-arm64.zip.blockmap"
            for f, body in [(dmg, b"dmg"), (zip_pkg, b"zip"), (latest, b"version: 0.1.6\n"), (blockmap, b"map")]:
                f.write_bytes(body)
            prov = artifact_dir / "fork-desktop-macos-arm64-provenance.json"
            prov.write_text(json.dumps({
                "commit": plan["commit"], "repository": plan["repository"], "version": plan["version"],
                "signed": True, "autoUpdate": True,
            }))
            sums = artifact_dir / "fork-desktop-macos-arm64-SHA256SUMS.txt"
            sums.write_text("".join(
                f"{hashlib.sha256(path.read_bytes()).hexdigest()}  {path.name}\n"
                for path in [dmg, zip_pkg, latest, blockmap, prov]
            ))
            with patch.dict(os.environ, GITHUB_SHA=plan["commit"], GITHUB_REPOSITORY=plan["repository"]):
                output = root / "release"
                release.assemble(downloads, output)
                self.assertTrue((output / "latest-mac.yml").is_file())
                self.assertTrue((output / blockmap.name).is_file())
                updated_notes = (plan_dir / "release-notes.md").read_text()
                self.assertIn("in-app automatic updates", updated_notes)
                self.assertNotIn("xattr -dr com.apple.quarantine", updated_notes)


if __name__ == "__main__":
    unittest.main()
