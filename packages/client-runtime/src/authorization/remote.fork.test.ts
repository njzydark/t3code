import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import { AnalyticsDevice, CloudSession } from "../platform/capabilities.ts";
import { appendClientAnalyticsParams } from "./remote.ts";

it.effect("does not read or attach analytics owner identities", () =>
  Effect.gen(function* () {
    const url = new URL("https://host.example.test/ws");
    yield* appendClientAnalyticsParams(
      url,
      { label: "My Mac", deviceType: "desktop", surface: "desktop" },
      "direct",
    ).pipe(
      Effect.provideService(AnalyticsDevice, {
        id: Effect.die("must not create an analytics device id"),
      }),
      Effect.provideService(CloudSession, {
        identity: Effect.die("must not read the account for analytics"),
        clerkToken: Effect.die("unused"),
      }),
    );
    expect(url.search).toBe("");
  }),
);
