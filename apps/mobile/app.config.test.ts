import { DEFAULT_HOSTED_APP_URL } from "@t3tools/shared/connectAuth";
import * as NodeChildProcess from "node:child_process";
import * as NodePath from "node:path";
import { afterEach, expect, it, vi } from "vite-plus/test";

import appleAppSiteAssociation from "../web/public/.well-known/apple-app-site-association.json";
import assetLinks from "../web/public/.well-known/assetlinks.json";

// Keep config parsing independent of local env files and build credentials.
vi.mock("../../scripts/lib/public-config.ts", () => ({
  loadRepoEnv: () => ({
    T3CODE_MOBILE_VERSION: process.env.T3CODE_MOBILE_VERSION,
    T3CODE_UPSTREAM_BASELINE: process.env.T3CODE_UPSTREAM_BASELINE,
    T3CODE_MOBILE_UPSTREAM_BASELINE: process.env.T3CODE_MOBILE_UPSTREAM_BASELINE,
    ...(process.env.APP_VARIANT !== undefined ? { APP_VARIANT: process.env.APP_VARIANT } : {}),
    ...(process.env.T3CODE_IOS_BUNDLE_ID !== undefined
      ? { T3CODE_IOS_BUNDLE_ID: process.env.T3CODE_IOS_BUNDLE_ID }
      : {}),
    ...(process.env.T3CODE_IOS_TEAM_ID !== undefined
      ? { T3CODE_IOS_TEAM_ID: process.env.T3CODE_IOS_TEAM_ID }
      : {}),
    ...(process.env.T3CODE_IOS_BUILD_NUMBER !== undefined
      ? { T3CODE_IOS_BUILD_NUMBER: process.env.T3CODE_IOS_BUILD_NUMBER }
      : {}),
    ...(process.env.T3CODE_MOBILE_UPDATES_ENABLED !== undefined
      ? { T3CODE_MOBILE_UPDATES_ENABLED: process.env.T3CODE_MOBILE_UPDATES_ENABLED }
      : {}),
    T3CODE_RELAY_URL: "https://relay.example.test",
    EXPO_PUBLIC_OTLP_TRACES_URL: "https://traces.example.test/v1/traces",
    EXPO_PUBLIC_OTLP_TRACES_DATASET: "mobile-traces",
    EXPO_PUBLIC_OTLP_TRACES_TOKEN: "configured-ingest-token",
  }),
}));

afterEach(() => {
  vi.unstubAllEnvs();
});

async function loadConfig(variant: string | undefined) {
  vi.resetModules();
  vi.stubEnv("APP_VARIANT", variant);
  return (await import("./app.config.ts")).default;
}

it.each(["prod"])("rejects APP_VARIANT=%j before selecting production IDs", async (value) => {
  await expect(loadConfig(value)).rejects.toThrow(
    "APP_VARIANT must be development, preview, or production.",
  );
});

it.each([
  [undefined, "com.t3tools.t3code"],
  ["production", "com.t3tools.t3code"],
])("keeps the iOS and Android identifiers for APP_VARIANT=%j", async (value, identifier) => {
  const config = await loadConfig(value);
  expect(config.ios?.bundleIdentifier).toBe(identifier);
  expect(config.android?.package).toBe(identifier);
  // Copied thread links open this app only while app.t3.codes lists it.
  const host = new URL(DEFAULT_HOSTED_APP_URL).host;
  expect(config.ios?.associatedDomains).toContain(`applinks:${host}`);
  expect(appleAppSiteAssociation.applinks.details[0]?.appIDs).toContain(
    `${config.ios?.appleTeamId}.${identifier}`,
  );
  expect(config.android?.intentFilters?.[0]?.data).toEqual([
    { scheme: "https", host, pathPrefix: "/threads/" },
  ]);
  expect(assetLinks.map((link) => link.target.package_name)).toContain(identifier);
});

it("keeps the fork version and native build separate from the mobile baseline", async () => {
  vi.stubEnv("T3CODE_MOBILE_VERSION", "2026.12.21");
  vi.stubEnv("T3CODE_IOS_BUILD_NUMBER", "2612.21.2");
  vi.stubEnv("T3CODE_UPSTREAM_BASELINE", "0.1.17 · main@1234567");
  vi.stubEnv("T3CODE_MOBILE_UPSTREAM_BASELINE", " 3.0.0 · main@1234567 ");
  const config = await loadConfig("production");
  expect(config.version).toBe("2026.12.21");
  expect(config.ios?.buildNumber).toBe("2612.21.2");
  expect(config.extra?.upstreamBaseline).toBe("3.0.0 · main@1234567");
});

it.each(["production", "development"])("omits missing mobile metadata in %s", async (variant) => {
  vi.stubEnv("T3CODE_MOBILE_VERSION", undefined);
  vi.stubEnv("T3CODE_UPSTREAM_BASELINE", "0.1.17 · main@1234567");
  vi.stubEnv("T3CODE_MOBILE_UPSTREAM_BASELINE", variant === "development" ? undefined : " ");
  const config = await loadConfig(variant);
  expect(config.extra).not.toHaveProperty("upstreamBaseline");
  expect(config.extra?.appVariant).toBe(variant);
});

it("supports custom iOS distribution bundle and team IDs while keeping push and widgets", async () => {
  vi.stubEnv("T3CODE_IOS_BUNDLE_ID", "com.example.t3code");
  vi.stubEnv("T3CODE_IOS_TEAM_ID", "QNA45M2ZL8");
  vi.stubEnv("T3CODE_IOS_BUILD_NUMBER", "2612.4.1");
  vi.stubEnv("T3CODE_MOBILE_UPDATES_ENABLED", "0");
  const config = await loadConfig("production");
  expect(config.ios?.bundleIdentifier).toBe("com.example.t3code");
  expect(config.ios?.appleTeamId).toBe("QNA45M2ZL8");
  expect(config.ios?.buildNumber).toBe("2612.4.1");
  expect(config.ios?.associatedDomains).toBeUndefined();
  expect(config.ios?.entitlements?.["keychain-access-groups"]).toEqual([
    "$(AppIdentifierPrefix)com.example.t3code",
  ]);
  expect(config.updates?.enabled).toBe(false);
  const widgets = config.plugins?.find(
    (entry) => Array.isArray(entry) && entry[0] === "expo-widgets",
  );
  expect(widgets).toEqual([
    "expo-widgets",
    expect.objectContaining({
      bundleIdentifier: "com.example.t3code.widgets",
      groupIdentifier: "group.com.example.t3code",
      enablePushNotifications: true,
      frequentUpdates: true,
    }),
  ]);
  const sharing = config.plugins?.find(
    (entry) => Array.isArray(entry) && entry[0] === "expo-sharing",
  );
  expect(sharing).toEqual([
    "expo-sharing",
    expect.objectContaining({
      ios: expect.objectContaining({
        enabled: true,
        extensionBundleIdentifier: "com.example.t3code.sharing",
        appGroupId: "group.com.example.t3code",
      }),
    }),
  ]);
  const clerk = config.plugins?.find((entry) => Array.isArray(entry) && entry[0] === "@clerk/expo");
  expect(clerk).toEqual(["@clerk/expo", expect.objectContaining({ appleSignIn: false })]);
});

it("compiles an unreachable native crash endpoint and omits tracing credentials", async () => {
  const config = await loadConfig("production");
  expect(config.extra?.eas.observe.endpointUrl).toBe("https://observe.invalid");
  expect(config.extra?.observability).toEqual({
    tracesUrl: null,
    tracesDataset: null,
    tracesToken: null,
  });
  expect(config.extra?.relay.url).toBe("https://relay.example.test");
});

it.each(["apple", "android"])("does not register Observe native startup on %s", (platform) => {
  const modules: unknown = JSON.parse(
    NodeChildProcess.execFileSync(
      NodePath.join(import.meta.dirname, "node_modules/.bin/expo-modules-autolinking"),
      ["search", "--platform", platform, "--json"],
      { cwd: import.meta.dirname, encoding: "utf8" },
    ),
  );
  expect(modules).not.toHaveProperty("expo-observe");
  expect(modules).toHaveProperty("expo-notifications");
});
