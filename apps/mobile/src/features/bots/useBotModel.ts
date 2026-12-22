import { botReasoningControls } from "@t3tools/client-runtime/model-traits";
import type { EnvironmentId, ModelSelection, ProjectId, RuntimeMode } from "@t3tools/contracts";
import { useGT, useMessages } from "gt-react-native";

import { buildModelOptions } from "../../lib/modelOptions";
import { resolveProviderOptionDescriptors } from "../../lib/providerOptions";
import { useEnvironmentServerConfig } from "../../state/entities";

export function useBotModel(
  environmentId: EnvironmentId,
  projectId: ProjectId | null,
  selection: ModelSelection | null,
) {
  const gt = useGT();
  const config = useEnvironmentServerConfig(environmentId);
  const models = buildModelOptions(config, selection, undefined, projectId);
  const available = models.filter((model) => !model.isUnavailable);
  const current = selection
    ? models.find(
        ({ selection: pick }) =>
          pick.instanceId === selection.instanceId && pick.model === selection.model,
      )
    : (available.find((model) => model.selection.instanceId !== "devReplay" && !model.isLegacy) ??
      available[0]);
  const model = selection ?? current?.selection ?? null;
  const label = current
    ? `${current.providerLabel} · ${current.label}`
    : model
      ? `${model.instanceId} · ${model.model}`
      : gt`Choose model`;
  const descriptors = resolveProviderOptionDescriptors({
    capabilities: current?.capabilities,
    selections: model?.options,
  });
  const controls = botReasoningControls(descriptors, model, useMessages());
  return { available, current, model, label, controls };
}

export function botRuntimeModeLabel(gt: ReturnType<typeof useGT>, mode: RuntimeMode) {
  switch (mode) {
    case "approval-required":
      return gt`Approval`;
    case "auto-accept-edits":
      return gt`Auto-accept`;
    case "auto":
      return gt`Auto`;
    case "full-access":
      return gt`Full access`;
  }
}
