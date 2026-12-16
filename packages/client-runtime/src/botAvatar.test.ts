import { BotLivingAvatar } from "@t3tools/contracts";
import * as Schema from "effect/Schema";
import { describe, expect, it } from "vite-plus/test";

import {
  BOT_LIVING_SHAPES,
  resolveLivingAvatarInput,
  withLivingShape,
  BOT_WINKFOLD_PALETTES,
  BOT_WINKFOLD_SHAPES,
  BOT_WINKFOLD_VARIANTS,
  resolveWinkfoldAvatarInput,
  toEditableWinkfoldAvatar,
} from "./botAvatar.ts";

const encodeLivingAvatar = Schema.encodeSync(BotLivingAvatar);
const decodeLivingAvatar = Schema.decodeSync(BotLivingAvatar);

describe("botAvatar", () => {
  it("round-trips every silhouette through the original eight-shape wire format", () => {
    const original = { kind: "living", shape: "hexagon", palette: "cobalt", seed: "a:b" } as const;
    for (const shape of BOT_LIVING_SHAPES) {
      const wire = encodeLivingAvatar(withLivingShape(original, shape));
      expect([
        "pebble",
        "squircle",
        "circle",
        "cloud",
        "droplet",
        "capsule",
        "hexagon",
        "star",
      ]).toContain(wire.shape);
      const saved = decodeLivingAvatar(wire);
      expect(resolveLivingAvatarInput(saved)).toEqual({
        shape,
        palette: "cobalt",
        seed: original.seed,
      });
      expect(withLivingShape(saved, "hexagon")).toEqual(original);
    }
    const oldEdit = { ...withLivingShape(original, "flower"), shape: "circle" } as const;
    expect(resolveLivingAvatarInput(oldEdit).shape).toBe("circle");
    expect(withLivingShape(oldEdit, "cloud")).toEqual({ ...original, shape: "cloud" });
    for (const seed of ["t3:living:v1:flower:test", "t3:living:v1:bad:flower:test", "小花:🌸"]) {
      const ordinary = { ...original, shape: "cloud", seed } as const;
      expect(resolveLivingAvatarInput(ordinary)).toMatchObject({ shape: "cloud", seed });
      expect(withLivingShape(withLivingShape(ordinary, "flower"), "cloud")).toEqual(ordinary);
    }
  });

  it("exposes all four Winkfold styles, shapes, and palettes", () => {
    expect(BOT_WINKFOLD_VARIANTS).toEqual(["bloom", "profiles", "blocks", "doodles"]);
    expect(BOT_WINKFOLD_SHAPES).toContain("circle");
    expect(BOT_WINKFOLD_PALETTES).toContain("vivid");
  });

  it("normalizes winkfold, legacy bloub, and asset avatars into Winkfold options", () => {
    expect(
      resolveWinkfoldAvatarInput({
        kind: "winkfold",
        variant: "doodles",
        seed: "oncall",
        avatarId: "doodles/winking",
        shape: "circle",
        palette: "vivid",
      }),
    ).toEqual({
      variant: "doodles",
      name: "oncall",
      avatar: "doodles/winking",
      shape: "circle",
      colors: "vivid",
    });

    const legacy = resolveWinkfoldAvatarInput({
      kind: "bloub",
      shape: "squircle",
      color: "#2563eb",
      expression: "curious",
    });
    expect(legacy.variant).toBe("bloom");
    expect(legacy.shape).toBe("squircle");
    expect(legacy.colors).toEqual(["#2563eb"]);

    const asset = resolveWinkfoldAvatarInput({
      kind: "asset",
      assetPath: "https://example.com/a.png",
    });
    expect(asset.src).toBe("https://example.com/a.png");

    const editable = toEditableWinkfoldAvatar(undefined, "demo");
    expect(editable.kind).toBe("winkfold");
    expect(editable.variant).toBe("bloom");
    expect(editable.avatarId).toBe("bloom/peeking");
    expect(editable.seed).toBe("demo");
  });
});
