import { errorDisplayMessage } from "@t3tools/client-runtime/errors";
import {
  formatBotWorkspaceBytes,
  isBotWorkspaceConflictError,
  isPermittedBotWorkspaceFilePath,
} from "@t3tools/client-runtime/state/bots";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import {
  AuthOrchestrationOperateScope,
  type BotId,
  type BotWorkspaceFile,
  type EnvironmentId,
} from "@t3tools/contracts";
import { useGT, useMessages } from "gt-react-native";
import { useEffect, useState } from "react";
import { Alert, View } from "react-native";

import { AppActivityIndicator } from "../../components/ui/AppActivityIndicator";
import { AppText as Text, AppTextInput } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { SegmentedControl } from "../../components/ui/SegmentedControl";
import { Sheet } from "../../components/ui/Sheet";
import { SheetScrollView } from "../../components/ui/SheetScrollView";
import { SelectableMarkdownText } from "../../native/SelectableMarkdownText";
import { botClients } from "../../state/bots";
import { useEnvironmentScope } from "../../state/session";
import { useAtomCommand } from "../../state/use-atom-command";
import { useMarkdownPreviewStyles } from "../files/FileMarkdownPreview";

interface BotWorkspaceFileSheetProps {
  readonly environmentId: EnvironmentId;
  readonly botId: BotId;
  readonly botName: string;
  readonly relativePath: string;
  readonly onClose: () => void;
  readonly onSaved?: ((file: BotWorkspaceFile) => void) | undefined;
}

type SheetMode = "preview" | "edit";

export function BotWorkspaceFileSheet({
  environmentId,
  botId,
  botName,
  relativePath,
  onClose,
  onSaved,
}: BotWorkspaceFileSheetProps) {
  const gt = useGT();
  const messages = useMessages();
  const canEdit = useEnvironmentScope(environmentId, AuthOrchestrationOperateScope);
  const { nativeTextStyle } = useMarkdownPreviewStyles();

  const readWorkspaceFile = useAtomCommand(botClients.readWorkspaceFile, {
    reportFailure: false,
  });
  const writeWorkspaceFile = useAtomCommand(botClients.writeWorkspaceFile, {
    reportFailure: false,
  });

  const pathPermitted = isPermittedBotWorkspaceFilePath(relativePath);
  const invalidPathError = pathPermitted
    ? null
    : gt`Workspace path "${{ path: relativePath }}" is not permitted.`;

  const [mode, setMode] = useState<SheetMode>(canEdit ? "edit" : "preview");
  const [loading, setLoading] = useState(pathPermitted);
  const [saving, setSaving] = useState(false);
  const [savedContent, setSavedContent] = useState("");
  const [draft, setDraft] = useState("");
  const [loadedSha256, setLoadedSha256] = useState<string | null>(null);
  const [fileExists, setFileExists] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [conflictDetected, setConflictDetected] = useState(false);
  const [justSaved, setJustSaved] = useState(false);

  const effectiveLoadError = invalidPathError ?? loadError;
  const dirty = !loading && effectiveLoadError === null && draft !== savedContent;
  const effectiveMode: SheetMode = canEdit ? mode : "preview";

  function applyReadResult(result: Awaited<ReturnType<typeof readWorkspaceFile>>) {
    if (result._tag === "Success") {
      const file = result.value.file;
      const content = file?.content ?? "";
      setSavedContent(content);
      setDraft(content);
      setLoadedSha256(file?.sha256 ?? null);
      setFileExists(file !== null);
      setLoadError(null);
      setSaveError(null);
      setConflictDetected(false);
      setJustSaved(false);
      setLoading(false);
      return;
    }
    if (!isAtomCommandInterrupted(result)) {
      const error = squashAtomCommandFailure(result);
      setLoadError(errorDisplayMessage(error, messages) ?? gt`Failed to load workspace file.`);
    }
    setLoading(false);
  }

  async function reloadFile() {
    if (!pathPermitted) return;
    setLoading(true);
    setLoadError(null);
    setSaveError(null);
    setConflictDetected(false);
    setJustSaved(false);
    const result = await readWorkspaceFile({
      environmentId,
      input: { botId, relativePath },
    });
    applyReadResult(result);
  }

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- loads the selected bot workspace file when the sheet opens
  useEffect(() => {
    if (!pathPermitted) return;
    let active = true;
    void readWorkspaceFile({
      environmentId,
      input: { botId, relativePath },
    }).then((result) => {
      if (!active) return;
      if (result._tag === "Success") {
        const file = result.value.file;
        const content = file?.content ?? "";
        setSavedContent(content);
        setDraft(content);
        setLoadedSha256(file?.sha256 ?? null);
        setFileExists(file !== null);
        setLoadError(null);
        setSaveError(null);
        setConflictDetected(false);
        setJustSaved(false);
        setLoading(false);
        return;
      }
      if (!isAtomCommandInterrupted(result)) {
        const error = squashAtomCommandFailure(result);
        setLoadError(errorDisplayMessage(error, messages) ?? gt`Failed to load workspace file.`);
      }
      setLoading(false);
    });
    return () => {
      active = false;
    };
  }, [botId, environmentId, gt, messages, pathPermitted, readWorkspaceFile, relativePath]);

  async function handleSave() {
    if (saving || loading || !canEdit || !pathPermitted || !dirty) return;
    setSaving(true);
    setSaveError(null);
    setConflictDetected(false);
    setJustSaved(false);
    const result = await writeWorkspaceFile({
      environmentId,
      input: {
        botId,
        relativePath,
        content: draft,
        expectedSha256: loadedSha256,
      },
    });
    setSaving(false);
    if (result._tag === "Success") {
      const file = result.value.file;
      setSavedContent(file.content);
      setDraft(file.content);
      setLoadedSha256(file.sha256);
      setFileExists(true);
      setJustSaved(true);
      onSaved?.(file);
      return;
    }
    if (!isAtomCommandInterrupted(result)) {
      const error = squashAtomCommandFailure(result);
      if (isBotWorkspaceConflictError(error)) {
        setConflictDetected(true);
        setSaveError(
          gt`This file changed since you opened it. Reload the latest version before saving.`,
        );
      } else {
        setSaveError(errorDisplayMessage(error, messages) ?? gt`Failed to save workspace file.`);
      }
    }
  }

  function handleRequestClose() {
    if (saving) return;
    if (!dirty) {
      onClose();
      return;
    }
    Alert.alert(
      gt`Discard unsaved changes?`,
      gt`Your edits to "${{ file: relativePath }}" have not been saved yet.`,
      [
        { text: gt`Keep editing`, style: "cancel" },
        { text: gt`Discard`, style: "destructive", onPress: onClose },
      ],
    );
  }

  const byteSummary = formatBotWorkspaceBytes(draft);

  return (
    <Sheet dismissDisabled={saving} onClose={handleRequestClose} title={relativePath}>
      <SheetScrollView
        className="flex-1"
        contentContainerClassName="gap-4 px-4 pt-3"
        keyboardShouldPersistTaps="handled"
      >
        <View className="flex-row flex-wrap items-center justify-between gap-2 rounded-2xl bg-grouped-card px-4 py-3">
          <View className="min-w-0 flex-1 gap-0.5">
            <Text textRole="body" className="font-t3-medium text-foreground" numberOfLines={1}>
              {botName}
            </Text>
            <Text textRole="caption" className="text-foreground-muted">
              {byteSummary}
              {dirty
                ? ` · ${gt`Unsaved changes`}`
                : justSaved
                  ? ` · ${gt`Saved`}`
                  : !canEdit
                    ? ` · ${gt`Read-only`}`
                    : !loading && !fileExists && effectiveLoadError === null
                      ? ` · ${gt`Not created yet`}`
                      : ""}
            </Text>
          </View>
          <Button
            disabled={loading || saving || !pathPermitted}
            label={gt`Reload`}
            onPress={() => void reloadFile()}
            size="compact"
            tone="secondary"
          />
        </View>

        {!loading && effectiveLoadError === null && canEdit ? (
          <SegmentedControl
            onSelect={setMode}
            options={[
              { value: "edit", label: gt`Edit` },
              { value: "preview", label: gt`Preview` },
            ]}
            selected={effectiveMode}
            size="compact"
          />
        ) : null}

        {saveError ? (
          <View
            className={
              conflictDetected
                ? "gap-2.5 rounded-2xl bg-warning/15 px-4 py-3"
                : "gap-2.5 rounded-2xl bg-danger/12 px-4 py-3"
            }
          >
            <Text
              textRole="footnote"
              className={conflictDetected ? "text-warning-foreground" : "text-danger-foreground"}
            >
              {saveError}
            </Text>
            {conflictDetected ? (
              <View className="self-start">
                <Button
                  disabled={loading || saving}
                  label={gt`Reload latest`}
                  onPress={() => void reloadFile()}
                  size="compact"
                  tone="secondary"
                />
              </View>
            ) : null}
          </View>
        ) : null}

        {justSaved && !dirty ? (
          <View className="rounded-2xl bg-success/15 px-4 py-2.5">
            <Text textRole="footnote" className="text-success-foreground">
              {gt`Saved ${{ file: relativePath }}`}
            </Text>
          </View>
        ) : null}

        {loading ? (
          <View className="items-center justify-center gap-3 rounded-2xl bg-grouped-card px-4 py-12">
            <AppActivityIndicator />
            <Text textRole="footnote" className="text-foreground-muted">
              {gt`Loading workspace file…`}
            </Text>
          </View>
        ) : effectiveLoadError !== null ? (
          <View className="items-center gap-3 rounded-2xl bg-grouped-card px-4 py-8">
            <Text textRole="footnote" className="text-center text-danger-foreground">
              {effectiveLoadError}
            </Text>
            {pathPermitted ? (
              <Button
                label={gt`Retry`}
                onPress={() => void reloadFile()}
                size="compact"
                tone="secondary"
              />
            ) : null}
          </View>
        ) : effectiveMode === "edit" ? (
          <View className="rounded-2xl bg-grouped-card p-3.5">
            <AppTextInput
              autoCapitalize="none"
              autoCorrect={false}
              className="min-h-[280px] font-mono text-sm leading-5 text-foreground"
              editable={!saving}
              multiline
              onChangeText={(next) => {
                setDraft(next);
                if (justSaved) setJustSaved(false);
              }}
              placeholder={gt`Write Markdown instructions or memory notes for this bot…`}
              textAlignVertical="top"
              value={draft}
            />
          </View>
        ) : draft.trim().length === 0 ? (
          <View className="items-center gap-3 rounded-2xl bg-grouped-card px-4 py-10">
            <Text textRole="footnote" className="text-center text-foreground-muted">
              {gt`This workspace file is currently empty.`}
            </Text>
            {canEdit ? (
              <Button
                label={gt`Edit file`}
                onPress={() => setMode("edit")}
                size="compact"
                tone="secondary"
              />
            ) : null}
          </View>
        ) : (
          <View className="rounded-2xl bg-grouped-card px-4 py-4">
            <SelectableMarkdownText markdown={draft} textStyle={nativeTextStyle} />
          </View>
        )}

        {!loading && effectiveLoadError === null && canEdit ? (
          <View className="flex-row items-center justify-end gap-2.5 pt-1">
            {dirty ? (
              <Button
                disabled={saving}
                label={gt`Discard`}
                onPress={() => {
                  setDraft(savedContent);
                  setSaveError(null);
                  setConflictDetected(false);
                  setJustSaved(false);
                }}
                tone="secondary"
              />
            ) : null}
            <Button
              disabled={saving || !dirty}
              label={saving ? gt`Saving…` : gt`Save changes`}
              onPress={() => void handleSave()}
              tone="primary"
            />
          </View>
        ) : null}
      </SheetScrollView>
    </Sheet>
  );
}
