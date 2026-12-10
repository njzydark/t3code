import {
  type ChatAttachment,
  type ChatFileAttachment,
  type GuestMessageAttribution,
  type OrchestrationMessageContext,
  type OrchestrationV2Actor,
  type OrchestrationV2CreationSource,
  type OrchestrationV2IdleCompaction,
  type OrchestrationV2UserMessageInputIntent,
  ScheduledTaskId,
} from "@t3tools/contracts";
import {
  isAttachmentOnlyBootstrapPrompt,
  replaceComposerContextReferences,
} from "@t3tools/shared/composerContextReferences";
import { filePreviewKind } from "@t3tools/shared/filePreview";
import { imageMimeType } from "@t3tools/shared/image";
import { videoMimeType } from "@t3tools/shared/video";
import { msg } from "gt-i18n";

/** The working row while T3 Code's own compaction runs. */
export const IDLE_COMPACTING_LABELS = {
  beforeCacheExpires: msg("Compacting before the cache expires…"),
  onReturn: msg("Compacting…"),
} satisfies Record<OrchestrationV2IdleCompaction, string>;

/** Leads the finished compaction's token counts, in place of "Context compacted". */
export const IDLE_COMPACTION_TITLES = {
  beforeCacheExpires: msg("Auto-compacted before cache expiry"),
  onReturn: msg("Context compacted before sending"),
} satisfies Record<OrchestrationV2IdleCompaction, string>;

const LEGACY_AUTOMATION_PREFIX = /^\[Triggered by schedule task: [^\r\n]+\]\r?\n\r?\n/;
const LEGACY_AUTOMATION_MESSAGE_ID = /^scheduled-task-message:(.+):\d+:(?:scheduled|manual)$/;
const BOT_INSTRUCTIONS_PREFIX =
  /^\[bot_instructions\]\r?\n[\s\S]*?\r?\n\[\/bot_instructions\]\r?\n\r?\n/;
const MENTIONED_BOTS_PREFIX = /^\[mentioned_bots:[^\r\n]*\]\r?\n\r?\n/i;
const CHANNEL_SENDER_PREFIX =
  /^\[channel_sender:\s*([^|\r\n]+?)\s*\|\s*id:\s*([^|\r\n]+?)\s*\|\s*channel:\s*([a-z0-9_-]+):([a-z0-9_-]+)\s*\|\s*trust:\s*([a-z0-9_-]+)\]\r?\n\r?\n/i;
const BOT_COLLABORATION_PREFIX =
  /^\[bot_collaboration\s*\|\s*from:\s*([^|\r\n]+?)\s*\|\s*kind:\s*(question|handoff)\s*\|\s*trust:\s*([a-z0-9_-]+)\s*\|\s*hop:\s*\d+\/\d+(?:\s*\|\s*chain:\s*[^\]\r\n]+)?\]\r?\n\r?\n/i;
const BOT_ROOM_PREFIX =
  /^\[bot_room\s*\|\s*room:\s*([^|\r\n]+?)\s*\|\s*members:\s*([^|\r\n]*?)\s*\|\s*hop:\s*\d+\/\d+\]\r?\n\r?\n/i;
const BOT_WAKE_PREFIX =
  /^(?:\[(?:Bot collaboration|Background task)[^\r\n]*\][^\r\n]*:|Dispatched task[^\r\n]*:)\r?\n\r?\n/i;
const CHANNEL_CONTEXT_BLOCK =
  /^\[(?:recent_group_context|quoted_message|room_transcript|room_rules)\]\r?\n[\s\S]*?\r?\n\[\/(?:recent_group_context|quoted_message|room_transcript|room_rules)\]\r?\n\r?\n/;

export interface UserMessageChannelOrigin {
  readonly channelKind: string;
  readonly chatKind: string;
  readonly senderName: string;
  readonly trust: string;
}

function parseChannelSenderEnvelope(rawText: string): {
  readonly text: string;
  readonly channelOrigin: UserMessageChannelOrigin;
} | null {
  let cursor = rawText;
  const instructionsMatch = BOT_INSTRUCTIONS_PREFIX.exec(cursor);
  if (instructionsMatch !== null) {
    cursor = cursor.slice(instructionsMatch[0].length);
  }
  const mentionedMatch = MENTIONED_BOTS_PREFIX.exec(cursor);
  if (mentionedMatch !== null) {
    cursor = cursor.slice(mentionedMatch[0].length);
  }
  const senderMatch = CHANNEL_SENDER_PREFIX.exec(cursor);
  if (senderMatch !== null) {
    cursor = cursor.slice(senderMatch[0].length);
    while (true) {
      const blockMatch = CHANNEL_CONTEXT_BLOCK.exec(cursor);
      if (blockMatch === null) break;
      cursor = cursor.slice(blockMatch[0].length);
    }
    return {
      text: cursor,
      channelOrigin: {
        senderName: senderMatch[1]!.trim(),
        channelKind: senderMatch[3]!.toLowerCase(),
        chatKind: senderMatch[4]!.toLowerCase(),
        trust: senderMatch[5]!.toLowerCase(),
      },
    };
  }
  const collabMatch = BOT_COLLABORATION_PREFIX.exec(cursor);
  if (collabMatch !== null) {
    cursor = cursor.slice(collabMatch[0].length);
    return {
      text: cursor,
      channelOrigin: {
        senderName: collabMatch[1]!.trim(),
        channelKind: "bot",
        chatKind: collabMatch[2]!.toLowerCase(),
        trust: collabMatch[3]!.toLowerCase(),
      },
    };
  }
  const roomMatch = BOT_ROOM_PREFIX.exec(cursor);
  if (roomMatch !== null) {
    cursor = cursor.slice(roomMatch[0].length);
    while (true) {
      const blockMatch = CHANNEL_CONTEXT_BLOCK.exec(cursor);
      if (blockMatch === null) break;
      cursor = cursor.slice(blockMatch[0].length);
    }
    return {
      text: cursor,
      channelOrigin: {
        senderName: roomMatch[1]!.trim(),
        channelKind: "room",
        chatKind: "group",
        trust: "owner",
      },
    };
  }
  return null;
}

export function resolveUserMessageFileCards(message: {
  readonly text: string;
  readonly attachments: ReadonlyArray<ChatAttachment>;
  readonly context?: OrchestrationMessageContext | undefined;
}): ReadonlyArray<ChatFileAttachment> | null {
  const files = message.attachments.filter(
    (attachment): attachment is ChatFileAttachment =>
      attachment.type === "file" &&
      imageMimeType(attachment) === null &&
      videoMimeType(attachment) === null &&
      filePreviewKind(attachment) !== "audio",
  );
  if (files.length === 0 || files.length !== message.attachments.length) return null;
  const fileIds = new Set(files.map((file) => file.id));
  const remaining = replaceComposerContextReferences(message.text, (reference) => {
    const record = message.context?.records.find((item) => item.contextId === reference.contextId);
    return reference.kind === "file" &&
      record?.kind === "file" &&
      "attachmentId" in record &&
      fileIds.has(record.attachmentId)
      ? ""
      : reference.label || reference.kind;
  });
  return remaining.trim() === "" ? files : null;
}

export function resolveUserMessagePresentation(message: {
  readonly id?: string;
  readonly role: string;
  readonly text: string;
  readonly createdBy?: OrchestrationV2Actor;
  readonly creationSource?: OrchestrationV2CreationSource;
  readonly scheduledTaskId?: ScheduledTaskId | undefined;
  readonly context?: { readonly guest?: GuestMessageAttribution | undefined } | undefined;
}): {
  readonly text: string;
  readonly attribution: "automation" | "agent" | "t3code" | "guest" | null;
  readonly scheduledTaskId: ScheduledTaskId | undefined;
  /** Set when `attribution` is "guest". */
  readonly guestName?: string;
  /** Set when the message originated from an external Bot channel (e.g. Feishu). */
  readonly channelOrigin?: UserMessageChannelOrigin;
} {
  if (message.role !== "user") {
    return { text: message.text, attribution: null, scheduledTaskId: undefined };
  }
  // The stored text names the guest for the agent; people see the guest's own words.
  const guest = message.context?.guest;
  if (guest !== undefined) {
    return {
      text: guest.text,
      attribution: "guest",
      scheduledTaskId: undefined,
      guestName: guest.name,
    };
  }
  const channelEnvelope = parseChannelSenderEnvelope(message.text);
  if (channelEnvelope !== null) {
    return {
      text: isAttachmentOnlyBootstrapPrompt(channelEnvelope.text) ? "" : channelEnvelope.text,
      attribution: null,
      scheduledTaskId: undefined,
      channelOrigin: channelEnvelope.channelOrigin,
    };
  }
  if (message.scheduledTaskId !== undefined) {
    return {
      text: message.text,
      attribution: "automation",
      scheduledTaskId: message.scheduledTaskId,
    };
  }
  const legacyPrefix = LEGACY_AUTOMATION_PREFIX.exec(message.text);
  const legacyTaskId = legacyPrefix
    ? LEGACY_AUTOMATION_MESSAGE_ID.exec(message.id ?? "")?.[1]
    : undefined;
  if (legacyPrefix !== null && (legacyTaskId !== undefined || message.createdBy === "agent")) {
    return {
      text: message.text.slice(legacyPrefix[0].length),
      attribution: "automation",
      scheduledTaskId: legacyTaskId === undefined ? undefined : ScheduledTaskId.make(legacyTaskId),
    };
  }
  if (
    BOT_WAKE_PREFIX.test(message.text) &&
    (message.createdBy === "agent" || message.createdBy === "system")
  ) {
    return {
      text: message.text.replace(BOT_WAKE_PREFIX, ""),
      attribution: "agent",
      scheduledTaskId: undefined,
    };
  }
  const cleanText = isAttachmentOnlyBootstrapPrompt(message.text)
    ? ""
    : message.text.replace(/@"([^"\r\n]+)"/g, "@$1");
  return {
    // The agent needs words to start a turn; people sent only the attachments.
    text: cleanText,
    attribution:
      message.createdBy !== "agent"
        ? null
        : message.creationSource === "server"
          ? "t3code"
          : "agent",
    scheduledTaskId: undefined,
  };
}

type GroupableUserMessage = Parameters<typeof resolveUserMessagePresentation>[0] & {
  readonly inputIntent?: OrchestrationV2UserMessageInputIntent;
};

export function resolveUserMessageGrouping(
  message: GroupableUserMessage | undefined,
  previous: GroupableUserMessage | undefined,
  next: GroupableUserMessage | undefined,
) {
  const isOwnMessage = (value: GroupableUserMessage | undefined) =>
    value?.role === "user" && resolveUserMessagePresentation(value).attribution === null;
  const isSteer = (value: GroupableUserMessage | undefined) =>
    value?.inputIntent === "steer" || value?.inputIntent === "promoted_queued_to_steer";
  const groupedWithPrevious = isOwnMessage(message) && isOwnMessage(previous);
  return {
    groupedWithPrevious,
    groupedWithNext: isOwnMessage(message) && isOwnMessage(next),
    continuesSteer: groupedWithPrevious && isSteer(message) && isSteer(previous),
  };
}
