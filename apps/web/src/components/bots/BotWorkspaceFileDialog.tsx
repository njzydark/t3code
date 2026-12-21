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
  type ScopedThreadRef,
} from "@t3tools/contracts";
import { T, useGT, useMessages, Var } from "gt-react";
import {
  AlertTriangleIcon,
  CheckIcon,
  EyeIcon,
  FileTextIcon,
  LockIcon,
  PencilIcon,
  RefreshCwIcon,
  RotateCcwIcon,
} from "lucide-react";
import { type KeyboardEvent, useEffect, useState } from "react";

import { cn } from "../../lib/utils";
import { botClients } from "../../state/bots";
import { useEnvironmentScope } from "../../state/session";
import { useAtomCommand } from "../../state/use-atom-command";
import { formatRelativeTimeLabel } from "@t3tools/client-runtime/relative-time";
import ChatMarkdown from "../ChatMarkdown";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import {
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogTitle,
} from "../ui/dialog";
import { Spinner } from "../ui/spinner";
import { stackedThreadToast, toastManager } from "../ui/toast";

interface BotWorkspaceFileDialogProps {
  readonly environmentId: EnvironmentId;
  readonly botId: BotId;
  readonly botName: string;
  readonly relativePath: string;
  readonly threadRef?: ScopedThreadRef | undefined;
  readonly onClose: () => void;
  readonly onSaved?: ((file: BotWorkspaceFile) => void) | undefined;
}

type ViewerMode = "edit" | "preview";

export function BotWorkspaceFileDialog({
  environmentId,
  botId,
  botName,
  relativePath,
  threadRef,
  onClose,
  onSaved,
}: BotWorkspaceFileDialogProps) {
  const gt = useGT();
  const messages = useMessages();
  const canEdit = useEnvironmentScope(environmentId, AuthOrchestrationOperateScope);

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

  const [mode, setMode] = useState<ViewerMode>(canEdit ? "edit" : "preview");
  const [loading, setLoading] = useState(pathPermitted);
  const [saving, setSaving] = useState(false);
  const [savedContent, setSavedContent] = useState("");
  const [draft, setDraft] = useState("");
  const [loadedSha256, setLoadedSha256] = useState<string | null>(null);
  const [updatedAt, setUpdatedAt] = useState<string | null>(null);
  const [loadedAtMs, setLoadedAtMs] = useState<number>(() => Date.now());
  const [fileExists, setFileExists] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [conflictDetected, setConflictDetected] = useState(false);
  const [justSaved, setJustSaved] = useState(false);
  const [confirmDiscardOpen, setConfirmDiscardOpen] = useState(false);

  const effectiveLoadError = invalidPathError ?? loadError;
  const dirty = !loading && effectiveLoadError === null && draft !== savedContent;
  const effectiveMode: ViewerMode = canEdit ? mode : "preview";

  const applyReadResult = (result: Awaited<ReturnType<typeof readWorkspaceFile>>) => {
    if (result._tag === "Success") {
      const file = result.value.file;
      const content = file?.content ?? "";
      setSavedContent(content);
      setDraft(content);
      setLoadedSha256(file?.sha256 ?? null);
      setUpdatedAt(file?.updatedAt ?? null);
      setLoadedAtMs(Date.now());
      setFileExists(file !== null);
      setLoadError(null);
      setSaveError(null);
      setConflictDetected(false);
      setJustSaved(false);
      setConfirmDiscardOpen(false);
      setLoading(false);
      return;
    }
    if (!isAtomCommandInterrupted(result)) {
      const error = squashAtomCommandFailure(result);
      setLoadError(errorDisplayMessage(error, messages) ?? gt`Failed to load workspace file.`);
    }
    setLoading(false);
  };

  const reloadFile = async () => {
    if (!pathPermitted) return;
    setLoading(true);
    setLoadError(null);
    setSaveError(null);
    setConflictDetected(false);
    setJustSaved(false);
    setConfirmDiscardOpen(false);
    const result = await readWorkspaceFile({
      environmentId,
      input: { botId, relativePath },
    });
    applyReadResult(result);
  };

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- fetches the selected bot workspace file when the dialog opens or target path changes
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
        setUpdatedAt(file?.updatedAt ?? null);
        setLoadedAtMs(Date.now());
        setFileExists(file !== null);
        setLoadError(null);
        setSaveError(null);
        setConflictDetected(false);
        setJustSaved(false);
        setConfirmDiscardOpen(false);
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

  const handleSave = async () => {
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
      setUpdatedAt(file.updatedAt);
      setLoadedAtMs(Date.now());
      setFileExists(true);
      setJustSaved(true);
      setConfirmDiscardOpen(false);
      onSaved?.(file);
      toastManager.add(
        stackedThreadToast({
          title: gt`Saved ${{ file: relativePath }}`,
          type: "success",
        }),
      );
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
  };

  const handleRequestClose = () => {
    if (saving) return;
    if (dirty) {
      setConfirmDiscardOpen(true);
      return;
    }
    onClose();
  };

  const handleEditorKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "s") {
      event.preventDefault();
      void handleSave();
    }
  };

  const byteSummary = formatBotWorkspaceBytes(draft);
  const updatedRelative = updatedAt ? formatRelativeTimeLabel(updatedAt, messages, loadedAtMs) : "";

  return (
    <>
      <DialogHeader>
        <div className="flex flex-wrap items-center justify-between gap-2 pr-8">
          <div className="flex min-w-0 items-center gap-2">
            <FileTextIcon aria-hidden className="size-4 shrink-0 text-muted-foreground" />
            <DialogTitle>
              <span className="truncate font-mono text-base">{relativePath}</span>
            </DialogTitle>
            {dirty ? (
              <Badge size="sm" variant="warning">
                <T>Unsaved</T>
              </Badge>
            ) : justSaved ? (
              <Badge size="sm" variant="success">
                <CheckIcon className="size-3" />
                <T>Saved</T>
              </Badge>
            ) : !canEdit ? (
              <Badge size="sm" variant="outline">
                <LockIcon className="size-3" />
                <T>Read-only</T>
              </Badge>
            ) : null}
          </div>

          {!loading && effectiveLoadError === null ? (
            <div className="flex items-center gap-1.5">
              {canEdit ? (
                <div
                  aria-label={gt`View mode`}
                  className="inline-flex items-center rounded-lg border border-border/70 bg-muted/45 p-0.5"
                  role="tablist"
                >
                  <button
                    aria-selected={effectiveMode === "edit"}
                    className={cn(
                      "inline-flex cursor-pointer items-center gap-1 rounded-md px-2 py-1 text-xs font-medium transition-colors",
                      effectiveMode === "edit"
                        ? "bg-background text-foreground shadow-xs"
                        : "text-muted-foreground hover:text-foreground",
                    )}
                    onClick={() => setMode("edit")}
                    role="tab"
                    type="button"
                  >
                    <PencilIcon className="size-3" />
                    <T>Edit</T>
                  </button>
                  <button
                    aria-selected={effectiveMode === "preview"}
                    className={cn(
                      "inline-flex cursor-pointer items-center gap-1 rounded-md px-2 py-1 text-xs font-medium transition-colors",
                      effectiveMode === "preview"
                        ? "bg-background text-foreground shadow-xs"
                        : "text-muted-foreground hover:text-foreground",
                    )}
                    onClick={() => setMode("preview")}
                    role="tab"
                    type="button"
                  >
                    <EyeIcon className="size-3" />
                    <T>Preview</T>
                  </button>
                </div>
              ) : null}
              <Button
                aria-label={gt`Reload file`}
                disabled={loading || saving}
                onClick={() => void reloadFile()}
                size="icon-xs"
                title={gt`Reload latest`}
                variant="ghost"
              >
                <RefreshCwIcon className="size-3.5 text-muted-foreground" />
              </Button>
            </div>
          ) : null}
        </div>
        <DialogDescription>
          <span className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs">
            <span>{botName}</span>
            <span>·</span>
            <span className="tabular-nums">{byteSummary}</span>
            {updatedRelative ? (
              <>
                <span>·</span>
                <span>
                  <T>
                    Updated <Var>{updatedRelative}</Var>
                  </T>
                </span>
              </>
            ) : !loading && !fileExists && effectiveLoadError === null ? (
              <>
                <span>·</span>
                <span>
                  <T>Not created yet: save to create</T>
                </span>
              </>
            ) : null}
          </span>
        </DialogDescription>
      </DialogHeader>

      <DialogPanel>
        <div className="space-y-3 pt-1">
          {saveError ? (
            <div
              className={cn(
                "flex flex-wrap items-center justify-between gap-2 rounded-lg border px-3 py-2 text-xs",
                conflictDetected
                  ? "border-warning/40 bg-warning/10 text-warning-foreground"
                  : "border-destructive/40 bg-destructive/10 text-destructive-foreground",
              )}
              role="alert"
            >
              <div className="flex min-w-0 flex-1 items-start gap-2">
                <AlertTriangleIcon className="mt-0.5 size-3.5 shrink-0" />
                <span className="min-w-0 flex-1">{saveError}</span>
              </div>
              {conflictDetected ? (
                <Button
                  disabled={loading || saving}
                  onClick={() => void reloadFile()}
                  size="xs"
                  variant="outline"
                >
                  <RefreshCwIcon className="size-3" />
                  <T>Reload latest</T>
                </Button>
              ) : null}
            </div>
          ) : null}

          {loading ? (
            <div className="flex min-h-[18rem] items-center justify-center gap-2 text-sm text-muted-foreground">
              <Spinner className="size-4" />
              <span>
                <T>Loading workspace file…</T>
              </span>
            </div>
          ) : effectiveLoadError !== null ? (
            <div className="flex min-h-[14rem] flex-col items-center justify-center gap-3 rounded-xl border border-border/70 bg-muted/25 px-6 py-8 text-center">
              <AlertTriangleIcon className="size-5 text-destructive" />
              <p className="max-w-md text-sm text-foreground">{effectiveLoadError}</p>
              {pathPermitted ? (
                <Button onClick={() => void reloadFile()} size="sm" variant="outline">
                  <RefreshCwIcon className="size-3.5" />
                  <T>Retry</T>
                </Button>
              ) : null}
            </div>
          ) : effectiveMode === "edit" ? (
            <div className="flex flex-col gap-1.5">
              <textarea
                aria-label={gt`Contents of ${{ file: relativePath }}`}
                className="min-h-[22rem] max-h-[55vh] w-full resize-y rounded-xl border border-input bg-background px-3.5 py-3 font-mono text-xs leading-relaxed text-foreground shadow-xs/5 outline-none transition-shadow focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring disabled:opacity-64 dark:bg-input/28"
                disabled={saving}
                onChange={(event) => {
                  setDraft(event.target.value);
                  if (justSaved) setJustSaved(false);
                  if (confirmDiscardOpen) setConfirmDiscardOpen(false);
                }}
                onKeyDown={handleEditorKeyDown}
                placeholder={gt`Write Markdown instructions or memory notes for this bot…`}
                spellCheck={false}
                value={draft}
              />
              <div className="flex items-center justify-between text-2xs text-muted-foreground">
                <span>
                  <T>Protected by SHA-256 concurrency check</T>
                </span>
                <span>
                  <T>Press ⌘S / Ctrl+S to save</T>
                </span>
              </div>
            </div>
          ) : draft.trim().length === 0 ? (
            <div className="flex min-h-[16rem] flex-col items-center justify-center gap-2 rounded-xl border border-dashed border-border/70 bg-muted/20 px-6 py-10 text-center text-sm text-muted-foreground">
              <p>
                <T>This workspace file is currently empty.</T>
              </p>
              {canEdit ? (
                <Button onClick={() => setMode("edit")} size="xs" variant="outline">
                  <PencilIcon className="size-3" />
                  <T>Edit file</T>
                </Button>
              ) : null}
            </div>
          ) : (
            <div className="min-h-[16rem] max-h-[55vh] overflow-y-auto rounded-xl border border-border/70 bg-muted/20 px-4 py-3.5">
              <ChatMarkdown
                className="text-sm"
                cwd={undefined}
                environmentId={environmentId}
                text={draft}
                threadRef={threadRef}
              />
            </div>
          )}
        </div>
      </DialogPanel>

      <DialogFooter>
        <div className="flex w-full flex-wrap items-center justify-between gap-2">
          {confirmDiscardOpen ? (
            <div className="flex w-full flex-wrap items-center justify-between gap-2">
              <span className="text-xs font-medium text-warning-foreground">
                <T>Discard unsaved changes to this file?</T>
              </span>
              <div className="flex items-center gap-2">
                <Button
                  onClick={() => setConfirmDiscardOpen(false)}
                  size="sm"
                  type="button"
                  variant="outline"
                >
                  <T>Keep editing</T>
                </Button>
                <Button onClick={onClose} size="sm" type="button" variant="destructive">
                  <T>Discard &amp; close</T>
                </Button>
              </div>
            </div>
          ) : (
            <>
              <div className="flex items-center gap-2">
                {dirty && canEdit ? (
                  <Button
                    disabled={saving}
                    onClick={() => {
                      setDraft(savedContent);
                      setSaveError(null);
                      setConflictDetected(false);
                      setJustSaved(false);
                    }}
                    size="sm"
                    type="button"
                    variant="ghost"
                  >
                    <RotateCcwIcon className="size-3.5" />
                    <T>Discard changes</T>
                  </Button>
                ) : null}
              </div>
              <div className="flex items-center gap-2">
                <Button
                  disabled={saving}
                  onClick={handleRequestClose}
                  size="sm"
                  type="button"
                  variant="outline"
                >
                  <T>Close</T>
                </Button>
                {canEdit ? (
                  <Button
                    disabled={saving || loading || effectiveLoadError !== null || !dirty}
                    onClick={() => void handleSave()}
                    size="sm"
                    type="button"
                  >
                    {saving ? (
                      <>
                        <Spinner className="size-3.5" />
                        <T>Saving…</T>
                      </>
                    ) : (
                      <T>Save changes</T>
                    )}
                  </Button>
                ) : null}
              </div>
            </>
          )}
        </div>
      </DialogFooter>
    </>
  );
}
