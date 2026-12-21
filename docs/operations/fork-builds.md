# Personal Fork Builds

The fork keeps the upstream package names, application names, bundle IDs, and
protocol schemes. These builds are replacements, not side-by-side installations
of the official applications. Matching IDs alone do not allow upgrading an app
signed with a different key. Back up application data before replacing an install.

## Branches

- `main` tracks the upstream baseline without fork-only commits.
- `codex/self-hosted-relay` owns the relay feature, tests, and user guidance.
- `codex/build` integrates selected features and owns the fork build workflows.

Set the fork's GitHub default branch to `codex/build` so the manual workflows are
listed in Actions. This does not change the upstream repository or the local
`main` branch. Keep unrelated fork build commits out of upstream pull requests.
Upstream feature acceptance still requires the contribution policy's approval.

To update the baseline, start with a clean working tree:

```sh
git fetch upstream
git switch main
git merge --ff-only upstream/main
git push origin main
git switch codex/build
git merge main
# Resolve conflicts, run the relevant checks, then push.
git push origin codex/build
```

Create prospective upstream features from `main`, not `codex/build`, and merge
them into `codex/build` for personal testing. Fixes to an integrated feature go
back on its feature branch and are merged again. Use merge commits on the
published integration branch rather than rewriting its history.

If you deliberately rebase the feature and build branches instead, use explicit
force-with-lease checks when pushing rewritten branches. Never move published
release tags: release planning accepts rebased fork commits on a non-regressing
upstream baseline and omits patch-equivalent commits already in the last release.

## Run Builds

Run **Fork Release** manually from `codex/build` to select components and create
a release draft. Linux builds run on GitHub-hosted `ubuntu-24.04` runners, while
macOS desktop and iOS builds support an online self-hosted Apple Silicon Mac
runner (`macos_runner: auto`, falling back automatically to GitHub-hosted
`macos-26`, or forced via `self-hosted` / `github`). The mobile and Relay
workflows are reusable builders, not separate manual entry points. The
desktop/CLI/web workflow also retains its standalone artifact-build entry point.
These workflows do not publish to npm, deploy to a cluster, or use the
upstream's signing, Expo, or Cloudflare credentials.

Inherited upstream workflows are disabled in this fork's Actions settings because
they use maintainer runners and services. Their files stay in the repository.
Checks for a pull request submitted upstream still run in the upstream repository.
Re-enable an inherited workflow only after configuring its required services.

In GitHub, open **Actions**, choose **Fork Release**, and select **Run workflow** with
the `codex/build` branch. Download results under that run's **Artifacts**.
Checksums and build provenance accompany the deliverables. Internal JS bundles
are intermediate artifacts, not installable applications.

### Publish a Fork Release

Run **Fork Release** on `codex/build`. By default it builds the personal release
set:

- `target: macos-cli-web` (macOS arm64 desktop DMG + Linux x64 standalone CLI + static web; Linux desktop AppImage and Windows are off)
- `mobile: ios` with `ios_testflight: true` (signed iOS IPA uploaded to TestFlight; Android is off)
- `relay: true` with `publish_relay: true` (Relay `core` / `web` archives plus GHCR push)
- `macos_runner: auto` (uses an online self-hosted macOS ARM64 runner with label `macos-build` / `ios` when available, otherwise automatically falls back to GitHub-hosted `macos-26`)

Set repository Actions secret `RUNNER_DISCOVERY_TOKEN` to a fine-grained PAT
with **Administration: Read** on the fork so `macos_runner: auto` can query
`/repos/<owner>/<repo>/actions/runners`. Without that secret, `auto` safely
falls back to `macos-26` (you can still choose `macos_runner: self-hosted` or
`github` explicitly).

Add user-facing changes in `notes`, or edit them in the resulting draft.

Use these selections for component-only releases:

| Components                       | `target`        | `mobile`  | `relay`  |
| -------------------------------- | --------------- | --------- | -------- |
| Default personal release         | `macos-cli-web` | `ios`     | enabled  |
| All supported platforms          | `all`           | `all`     | enabled  |
| Relay only                       | `none`          | `none`    | enabled  |
| iOS only                         | `none`          | `ios`     | disabled |
| Android only                     | `none`          | `android` | disabled |
| Both mobile platforms            | `none`          | `all`     | disabled |
| Both desktops, no standalone CLI | `desktop-all`   | `none`    | disabled |
| CLI only                         | `cli-linux-x64` | `none`    | disabled |
| Static web only                  | `web`           | `none`    | disabled |

At least one component must be selected. A release includes only its selected
assets, versions, and installation guidance. Unselected components keep their
previous releases; old binaries are not copied into the new release. The source
commit list spans all components, so describe the relevant changes in `notes`.
Enable `publish_relay` together with `relay` to push the built images to GHCR.

One dispatch pins every build to the caller's commit, even if the branch moves
while macOS runners are queued. Version planning uses **Asia/Shanghai** dates
and the next sequence among existing `fork-YYYYMMDD.N` tags. For the first
release on November 4, 2026, based on upstream `0.1.6`:

| Component           | Version                                        |
| ------------------- | ---------------------------------------------- |
| Release tag         | `fork-20261104.1`                              |
| Desktop / CLI / Web | `0.1.6-fork.20261104.1.g161d82c`               |
| Desktop baseline    | `0.1.6 · main@161d82c (2026-12-07)`            |
| Mobile app version  | `2026.11.4`                                    |
| Android versionCode | `2026110401` (`YYYYMMDDNN`)                    |
| iOS bundle build    | `2611.4.1` (`YYMM.D.N`)                        |
| Relay images        | `0.1.6-fork.20261104.1.g161d82c-core` / `-web` |

The iOS build uses at most 4/2/2 digits instead of Android's ten-digit integer.
App versions have three integers, without leading zeros. The sequence increases
for additional releases on the same date and resets on the next date. There is
a limit of 99 releases per day, and the numeric scheme supports 2000-2099.
Do not delete or move release tags: they record shipped versions and allocate
the next date sequence. Use this release workflow for date-versioned upgrades;
switching back to lower standalone mobile build numbers can prevent upgrades.

All selected builds must succeed before a draft is created. The release job
verifies their source commit, versions, and checksums, then attaches installable
assets and build metadata with a combined `SHA256SUMS.txt` and
`fork-release.json`. Intermediate JS bundles are excluded. The tag points at the
exact built commit, not the latest branch tip. Rerunning a failed job can refresh
an existing **draft**, preserving edits to its notes; a published release or a
tag pointing elsewhere is never overwritten.

Open the draft in **Releases**, review the generated fork-commit list and
upstream baseline, record upgrade/compatibility notes and actual device testing,
then publish it. Release assets are separate from expiring Actions artifacts.
This does not enable automatic app updates or deploy a new image to Kubernetes.
If GHCR publishing is enabled, image publication happens in its build workflow
and can succeed even if another platform later fails; rolling tags are therefore
not a release-success signal. Use versioned image tags or digests for deployments.

Release jobs are serialized to avoid allocating the same date sequence. If an
entire run fails before creating its tag, the next dispatch may reuse that
unpublished sequence. Failed builds leave diagnostic Actions artifacts, not a
partially populated official release. A failure during asset upload can leave
an incomplete draft: rerun the failed job before publishing it.

### Desktop, CLI, and Web

**Fork desktop, CLI and web builds** supports:

- macOS arm64 desktop DMG + ZIP (`latest-mac.yml` + `.blockmap` when signed).
  When a `Developer ID Application` certificate is present in the self-hosted
  Mac Keychain (or `APPLE_DEVELOPER_ID_P12_BASE64` +
  `APPLE_DEVELOPER_ID_PASSWORD` secrets are configured), the workflow signs and
  notarizes the app (reusing local `~/.appstoreconnect/t3code-asc.json` or
  `APPLE_ASC_*` secrets) and enables native in-app automatic updates against
  this fork's GitHub Releases. Without a Developer ID certificate, it falls back
  to an unsigned DMG with auto-updates disabled. Non-desktop releases are
  created with `--latest=false` so `/releases/latest` keeps serving
  `latest-mac.yml`.
- Linux x64 desktop AppImage and a self-contained CLI archive.
- Linux x64 CLI alone, built and smoke-tested on Linux, without host Node.js.
- A static web archive without source maps.

The upstream `main` merge-base commit (`main@<shortsha>`) is encoded in the fork
version suffix (`.g<shortsha>`) and surfaced in Desktop/Web and Mobile
**Settings → About** alongside the app version. Mobile shows its own upstream
version from that commit. Android and unsigned iOS use the production default
in `apps/mobile/app.config.ts`. Signed TestFlight builds use the testflight
profile in `apps/mobile/eas.json`. The fork date and native build numbers stay
independent of these labels.

Choose `all`, `desktop-all`, or one target. `desktop-all` builds both desktops
without a separate CLI archive; the single Linux desktop target also includes
the CLI archive. For standalone builds, the default version appends the workflow run and
attempt to the upstream version; an explicit version must be valid SemVer.
The application name and package identities are unchanged. Official desktop
automatic updates are disabled in the packaged application. Installation of a
new fork build is manual. If macOS blocks opening a trusted download, verify
`SHA256SUMS.txt`, copy the app to `/Applications`, then remove its download
quarantine attribute and reopen it:

```bash
xattr -dr com.apple.quarantine "/Applications/T3 Code (Beta).app/"
```

Adjust the path if installed elsewhere. This does not remove the code signature
or require disabling Gatekeeper globally. macOS Release notes include this
guidance only when a macOS build is selected.

The static web app is a client, not a Linux host/server. Serve it over HTTPS and
connect with a pairing link. For a relay with hosted web, use the relay `web`
image instead. No `VITE_HTTP_URL` or `VITE_WS_URL` is baked into these builds.

Windows and additional CPU architectures are not included in this initial fork
workflow. In particular, a working Windows build also needs its matching Linux
CLI for WSL; do not replace that requirement with a cross-platform ZIP.

### iOS and Android

Select `mobile: ios`, `android`, or `all` in **Fork Release** to build an iOS
device IPA or an Android release APK, or both. Expo OTA updates are disabled in
the native build, and JavaScript is embedded; neither Metro nor an Expo account
is needed to run the installed application.

With `ios_testflight: true` (default), iOS builds use the custom bundle ID
(`vars.T3CODE_IOS_BUNDLE_ID`, default `com.njzydark.t3code`) and Apple Team ID
(`vars.T3CODE_IOS_TEAM_ID`, default `QNA45M2ZL8`), sign the main app and widget /
sharing extensions for App Store Connect, verify the signed IPA, and upload it
to TestFlight:

- **Self-hosted Mac runner**: automatically reuses the local Apple Distribution
  signing identity in Keychain, installed App Store provisioning profiles in
  `~/Library/MobileDevice/Provisioning Profiles/`, and local App Store Connect
  credentials in `~/.appstoreconnect/t3code-asc.json` +
  `~/.appstoreconnect/private_keys/AuthKey_<keyId>.p8`.
- **GitHub-hosted `macos-26` fallback (or explicit secrets override)**: set
  repository secrets `APPLE_CERTIFICATE_P12_BASE64`,
  `APPLE_CERTIFICATE_PASSWORD`, `APPLE_ASC_KEY_ID`, `APPLE_ASC_ISSUER_ID`, and
  `APPLE_ASC_KEY_P8_BASE64` (plus optional
  `APPLE_PROVISIONING_PROFILES_TAR_BASE64` for manual profiles; otherwise Xcode
  uses `-allowProvisioningUpdates` with the App Store Connect API key).

Set `ios_testflight: false` to build an unsigned `com.t3tools.t3code` iOS IPA
that requires re-signing with your own installation tool. GitHub-hosted
`macos-26` keeps the pinned Xcode 26.6 / iOS SDK 26.5 check; self-hosted macOS
runners use their installed Xcode after validating React Native's minimum Xcode
version. See [mobile build details](../../scripts/fork/mobile.md).

For Android updates that preserve app data, configure all four repository
Actions secrets:

- `ANDROID_KEYSTORE_BASE64`: base64 of your private JKS keystore.
- `ANDROID_KEYSTORE_PASSWORD`: keystore passphrase.
- `ANDROID_KEY_ALIAS`: signing key alias.
- `ANDROID_KEY_PASSWORD`: signing key passphrase.

Keep an offline backup of that key and its passphrases. Without these secrets,
the workflow uses a new temporary debug key and labels the result accordingly;
such builds cannot upgrade an existing installation signed by a previous run.
Build numbers must increase for normal updates. **Fork Release** allocates dated
versions and build numbers automatically; rerunning a failed job retains its
original numbers. Start a new release for a new upgrade build.

### Relay Docker Images

Enable `relay` in **Fork Release** to build and start both Linux amd64 images
before exporting them as compressed Docker archives:

- `core`: Rust relay only.
- `web`: Rust relay plus the matching hosted web app, without source maps.

No registry is required. Download an archive and import it on the Docker host:

```sh
gzip -dc t3-selfhosted-relay-linux-amd64-web.tar.gz | docker load
```

For K3s, import it into containerd on every eligible node, or pin the deployment
to a node with the image. A local imported image needs a matching pull policy;
it is not available from a registry merely because its name begins with `ghcr.io`.

The optional `publish_relay` input uploads the verified images to this fork's GHCR.
For `njzydark/t3code`, the rolling tags are:

```text
ghcr.io/njzydark/t3code/selfhosted-relay:core
ghcr.io/njzydark/t3code/selfhosted-relay:web
```

Versioned tags use the dated fork version followed by `-core` or `-web`.
The [Relay image README](../../infra/selfhosted-relay/README.md) is the image's
setup entry point, linked from Relay Release notes and the OCI documentation
label. GHCR displays the linked repository's README rather than a custom
subdirectory README; the image description identifies the Relay separately.
Only the publishing job receives `packages: write`; image
builds do not need registry credentials. A newly published GHCR package can be
private: configure package visibility or Kubernetes image-pull credentials
before relying on cluster pulls.

Registration tokens are runtime secrets. Never set them as workflow inputs,
include them in artifacts, or bake them into images. Follow the
[self-hosted relay guide](../user/self-hosted-relay.md) to configure a host and
create device pairing links.
