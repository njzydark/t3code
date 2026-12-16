import { ProviderInstanceId, type ProviderOptionDescriptor } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import {
  botReasoningControls,
  changeModelOption,
  switchBotModel,
  buildTraitsTriggerDisplay,
  getDescriptorStringValue,
} from "./modelTraits.ts";

describe("buildTraitsTriggerDisplay", () => {
  it.each([
    { currentValue: undefined, defaultValue: undefined, value: null, label: "Thinking" },
    { currentValue: undefined, defaultValue: "high", value: "high", label: "High" },
    { currentValue: "low", defaultValue: undefined, value: "low", label: "Low" },
    { currentValue: "max", defaultValue: "high", value: "max", label: "Max" },
    { id: "effort", currentValue: undefined, defaultValue: undefined, value: null, label: "" },
  ])("labels Pi thinking without inventing a selection: $label ($value)", (input) => {
    const descriptor: Extract<ProviderOptionDescriptor, { type: "select" }> = {
      id: input.id ?? "thinking",
      label: "Thinking",
      type: "select",
      options: ["low", "high", "max"].map((id) => ({
        id,
        label: id[0]!.toUpperCase() + id.slice(1),
        ...(id === input.defaultValue ? { isDefault: true } : {}),
      })),
      ...(input.currentValue ? { currentValue: input.currentValue } : {}),
    };

    expect(
      buildTraitsTriggerDisplay({
        descriptors: [descriptor],
        primarySelectDescriptorId: descriptor.id,
        ultrathinkPromptControlled: false,
      }).label,
    ).toBe(input.label);
    expect(getDescriptorStringValue(descriptor)).toBe(input.value);
  });

  it("keeps the Fast indicator when a custom preset's tier labels are translated", () => {
    const display = buildTraitsTriggerDisplay({
      descriptors: [
        {
          id: "serviceTier",
          label: "Velocidad",
          type: "select",
          options: [
            { id: "default", label: "Estándar", isDefault: true },
            { id: "fast", label: "Rápido" },
          ],
          currentValue: "fast",
        },
      ],
      primarySelectDescriptorId: null,
      ultrathinkPromptControlled: false,
    });

    expect(display).toMatchObject({ label: "Rápido", speedIcon: "fast" });
  });
});

it("keeps compatible bot options without persisting defaults or prompt-only levels", () => {
  const instanceId = ProviderInstanceId.make("test");
  const fast = { id: "fastMode", value: false };
  const initial = { instanceId, model: "one", options: [fast] };
  const descriptors: ProviderOptionDescriptor[] = [
    { id: "fastMode", type: "boolean", label: "Fast" },
    {
      id: "depth",
      role: "reasoning",
      type: "select",
      label: "Depth",
      promptInjectedValues: ["special"],
      options: [
        { id: "low", label: "Low", isDefault: true },
        { id: "high", label: "High" },
        { id: "special", label: "Special" },
      ],
    },
  ];
  const control = botReasoningControls(descriptors, initial)[0]!;
  expect(control.choices.map((choice) => choice.id)).toEqual([undefined, "low", "high"]);
  expect(control.selected).toBeUndefined();
  const picked = changeModelOption(initial, control.id, "high");
  expect(botReasoningControls(descriptors, picked)[0]?.value).toBe("High");
  expect(changeModelOption(picked, control.id, undefined)).toEqual(initial);
  const next = { instanceId, model: "two" };
  expect(switchBotModel(picked, next, { optionDescriptors: descriptors }).options).toEqual(
    picked.options,
  );
  expect(switchBotModel(picked, next, { optionDescriptors: descriptors.slice(0, 1) })).toEqual({
    ...next,
    options: [fast],
  });
  expect(switchBotModel(picked, next, null)).toEqual(next);
  expect(botReasoningControls(descriptors.slice(0, 1), picked)).toEqual([]);
});
