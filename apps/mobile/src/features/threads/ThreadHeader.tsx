import type { BotAvatarVisualState } from "@t3tools/client-runtime/bot-avatar";
import { useGT, useMessages } from "gt-react-native";
import { useAtomValue } from "@effect/atom-react";
import { AuthOrchestrationOperateScope, type BotProfile, EnvironmentId } from "@t3tools/contracts";
import * as Cause from "effect/Cause";
import { AsyncResult } from "effect/reactivity";
import { Pressable, View } from "react-native";

import { AppText as Text } from "../../components/ui/AppText";
import * as Dialog from "../../components/ui/Dialog";
import { serverEnvironment } from "../../state/server";
import { shellEnvironment } from "../../state/shell";
import { readEnvironmentScope, useEnvironmentScope } from "../../state/session";
import { useAtomCommand } from "../../state/use-atom-command";

import { AppBar } from "../../components/ui/AppBar";
import type { AppBarAction, AppBarMenu } from "../../components/ui/AppBar.types";
import { BotAvatar } from "../bots/BotAvatar";
import {
  useAdaptiveWorkspaceLayout,
  useWorkspacePaneState,
} from "../layout/AdaptiveWorkspaceLayout";
import type { ThreadInspectorMode } from "./thread-inspector-navigation";
import { useWorkspaceBackNavigation } from "../layout/workspace/useAndroidWorkspaceNavigation";
import {
  threadTerminalMenu,
  useThreadGitMenuDefinition,
  type ThreadGitControlsProps,
} from "./ThreadGitControls";

export interface ThreadHeaderBotInfo {
  readonly profile: BotProfile;
  readonly avatarState: BotAvatarVisualState;
  readonly statusText: string;
  readonly onOpenDetails: () => void;
}

export function ThreadHeader(props: {
  readonly title: string;
  readonly subtitle: string;
  readonly botHeader?: ThreadHeaderBotInfo | null | undefined;
  readonly gitControls: ThreadGitControlsProps;
  readonly onReturnToThread?: () => void;
  readonly draft?: boolean;
  readonly hasThreadCwd: boolean;
  readonly cwd: string | null;
  readonly inspectorMode: ThreadInspectorMode | null;
  readonly onOpenFilesInspector: () => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const goBack = useWorkspaceBackNavigation();
  const { toggleAuxiliaryPane, startNewTask } = useAdaptiveWorkspaceLayout();
  const { panes } = useWorkspacePaneState();
  const gitMenu = useThreadGitMenuDefinition(props.gitControls);
  const terminalMenu = threadTerminalMenu(props.gitControls, m);
  const environmentId = EnvironmentId.make(String(props.gitControls.environmentId));
  const serverConfig = useAtomValue(serverEnvironment.configValueAtom(environmentId));
  const canOperate = useEnvironmentScope(environmentId, AuthOrchestrationOperateScope);
  const openInEditor = useAtomCommand(shellEnvironment.openInEditor, { reportFailure: false });
  const filesVisible = props.inspectorMode === "files" && panes.auxiliaryPaneVisible;

  const botHeader = props.botHeader ?? null;
  if (botHeader !== null) {
    const titleWidth = Math.max(120, Math.min(320, panes.contentPaneWidth - 160));
    const statusColorClass =
      botHeader.avatarState === "alert"
        ? "text-warning-foreground"
        : botHeader.avatarState === "error"
          ? "text-danger-foreground"
          : botHeader.avatarState === "thinking" || botHeader.avatarState === "working"
            ? "text-primary-text"
            : "text-foreground-muted";
    const botActions: AppBarAction[] = [
      {
        accessibilityLabel: gt`Bot details & actions`,
        icon: "ellipsis",
        tintColor: botHeader.avatarState === "alert" ? "#f59e0b" : undefined,
        onPress: botHeader.onOpenDetails,
      },
    ];
    return (
      <AppBar
        title={botHeader.profile.name}
        titleContent={
          <Pressable
            accessibilityHint={gt`Open bot details, tasks, files, and settings`}
            accessibilityLabel={`${botHeader.profile.name}, ${botHeader.statusText}`}
            accessibilityRole="button"
            className="min-h-[44px] flex-row items-center justify-center gap-2 self-center overflow-visible px-1"
            style={{ maxWidth: titleWidth }}
            onPress={botHeader.onOpenDetails}
          >
            <View className="shrink-0 items-center justify-center overflow-visible">
              <BotAvatar
                avatar={botHeader.profile.avatar}
                size={32}
                animated={false}
                state={botHeader.avatarState}
              />
            </View>
            <View className="min-w-0 shrink items-start">
              <Text
                className="font-t3-bold text-foreground"
                numberOfLines={1}
                style={{ fontSize: 15, lineHeight: 18 }}
              >
                {botHeader.profile.name}
              </Text>
              <Text
                className={statusColorClass}
                numberOfLines={1}
                style={{ fontSize: 11, lineHeight: 13 }}
              >
                {botHeader.statusText}
              </Text>
            </View>
          </Pressable>
        }
        optionsVersion={[
          "bot",
          titleWidth,
          botHeader.profile.id,
          botHeader.profile.name,
          botHeader.profile.avatar,
          botHeader.avatarState,
          botHeader.statusText,
        ]}
        onBackToList={goBack}
        backInSplitView={
          props.onReturnToThread
            ? {
                accessibilityLabel: gt`Return to chat`,
                icon: "chevron.left",
                onPress: props.onReturnToThread,
              }
            : undefined
        }
        actions={botActions}
        hideBottomBorder
      />
    );
  }

  const actions: AppBarAction[] = props.hasThreadCwd
    ? [
        {
          accessibilityLabel: filesVisible ? gt`Close files` : gt`Open files`,
          icon: "folder",
          selected: filesVisible,
          disabled: !props.gitControls.canOpenFiles,
          separateBackground: false,
          onPress: filesVisible ? toggleAuxiliaryPane : props.onOpenFilesInspector,
        },
      ]
    : [];
  if (props.cwd && serverConfig?.availableEditors.includes("devin")) {
    actions.push({
      accessibilityLabel: gt`Open in ${{ editor: "Devin" }}`,
      icon: "desktopcomputer",
      subtitle: serverConfig.environment.label,
      overflowOnly: true,
      disabled: !canOperate,
      onPress: async () => {
        if (!props.cwd || !readEnvironmentScope(environmentId, AuthOrchestrationOperateScope))
          return;
        const result = await openInEditor({
          environmentId,
          input: { cwd: props.cwd, editor: "devin" },
        });
        if (AsyncResult.isFailure(result)) {
          Dialog.alert(gt`Open in ${{ editor: "Devin" }}`, String(Cause.squash(result.cause)));
        }
      },
    });
  }
  const menus = [gitMenu, terminalMenu].filter((menu): menu is AppBarMenu => menu !== null);

  return (
    <AppBar
      title={props.title}
      subtitle={props.subtitle}
      onBackToList={goBack}
      onCompose={props.draft ? undefined : startNewTask}
      backInSplitView={
        props.onReturnToThread
          ? {
              accessibilityLabel: gt`Return to chat`,
              icon: "chevron.left",
              onPress: props.onReturnToThread,
            }
          : undefined
      }
      actions={actions}
      menus={menus}
      hideBottomBorder
    />
  );
}
