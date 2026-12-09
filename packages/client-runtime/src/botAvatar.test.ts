import { describe, expect, it } from "vite-plus/test";

import {
  BOT_WINKFOLD_PALETTES,
  BOT_WINKFOLD_SHAPES,
  BOT_WINKFOLD_VARIANTS,
  resolveWinkfoldAvatarInput,
  toEditableWinkfoldAvatar,
} from "./botAvatar.ts";

describe("botAvatar", () => {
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
