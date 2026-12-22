import {
  type ChatAttachment,
  type ChatFileAttachment,
  type ComposerContextRecord,
  type GuestMessageAttribution,
  type OrchestrationMessageContext,
  type OrchestrationV2Actor,
  type OrchestrationV2CreationSource,
  type OrchestrationV2IdleCompaction,
  type OrchestrationV2TurnItem,
  type OrchestrationV2UserMessageInputIntent,
  type ReviewCommentContextRecord,
  ScheduledTaskId,
} from "@t3tools/contracts";
import {
  collectComposerContextReferences,
  isAttachmentOnlyBootstrapPrompt,
  replaceComposerContextReferences,
} from "@t3tools/shared/composerContextReferences";
import { filePreviewKind } from "@t3tools/shared/filePreview";
import { imageMimeType } from "@t3tools/shared/image";
import { isFileQuoteReviewComment } from "@t3tools/shared/reviewCommentFormat";
import { voiceMessageDuration } from "@t3tools/shared/speech";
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

/** A recording shown as a player already has a visible attachment. Hide its inline file reference. */
export function withoutVoiceReferences(
  text: string,
  context: OrchestrationMessageContext | undefined,
  attachments: readonly { readonly id: string }[],
): string {
  const ids = context?.records.flatMap((record) =>
    record.kind === "file" &&
    "attachmentId" in record &&
    voiceMessageDuration(record) !== null &&
    attachments.some((attachment) => attachment.id === record.attachmentId)
      ? [record.contextId]
      : [],
  );
  if (!ids?.length) return text;
  let result = "";
  let cursor = 0;
  for (const ref of collectComposerContextReferences(text)) {
    if (!ids.includes(ref.contextId)) continue;
    result += text.slice(cursor, ref.start);
    cursor = ref.end;
    if (text[cursor] === " " && (!result || result.endsWith(" "))) cursor++;
    if (cursor === text.length && result.endsWith(" ")) result = result.slice(0, -1);
  }
  return result + text.slice(cursor);
}

export function fileQuotePreview(record: ReviewCommentContextRecord) {
  // A selection within an excerpt can have a zero-based index relative to that excerpt.
  const firstLine = Number(/^L(\d+)/u.exec(record.rangeLabel)?.[1]) || record.startIndex + 1;
  const lines = record.diff.split(/\r?\n/, 2).map((text, offset) => ({
    number: firstLine + offset,
    text,
  }));
  return {
    lines,
    code: lines.some((line) => line.text.length > 1_000)
      ? null
      : lines.map((line) => line.text).join("\n"),
  };
}

export function splitUserMessageFileQuotes(
  source: string,
  records?: readonly ComposerContextRecord[],
) {
  const quotes: { record: ReviewCommentContextRecord; start: number }[] = [];
  if (!records?.some((record) => record.kind === "review-comment")) {
    return { text: source, quotes };
  }
  let text = "";
  let cursor = 0;
  for (const ref of collectComposerContextReferences(source)) {
    if (ref.kind !== "review-comment") continue;
    const record = records.find((item) => item.contextId === ref.contextId);
    if (
      record?.kind !== "review-comment" ||
      !("sectionId" in record) ||
      record.pullRequest ||
      !isFileQuoteReviewComment(record)
    ) {
      continue;
    }
    quotes.push({ record, start: ref.start });
    text += source.slice(cursor, ref.start);
    cursor = ref.end;
    if (source[cursor] === " " && (!text || text.endsWith(" "))) cursor++;
  }
  return { text: text + source.slice(cursor), quotes };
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

function isSteerIntent(intent: OrchestrationV2UserMessageInputIntent | undefined) {
  return intent === "steer" || intent === "promoted_queued_to_steer";
}

/** What the label on a user message says about its delivery, or null for no label. */
export function resolveUserMessageDelivery(input: {
  readonly intent: OrchestrationV2UserMessageInputIntent | undefined;
  readonly status: OrchestrationV2TurnItem["status"] | undefined;
  readonly continuesSteer: boolean;
}): {
  readonly isSteer: boolean;
  readonly state: "unread" | "cancelled" | "failed" | "delivered";
} | null {
  const isSteer = isSteerIntent(input.intent);
  // A queued message whose turn could not start is failed.
  if (input.status === "failed") return { isSteer, state: "failed" };
  if (!isSteer) return null;
  if (input.status === "cancelled") return { isSteer, state: "cancelled" };
  if (input.continuesSteer) return null;
  return { isSteer, state: input.status === "pending" ? "unread" : "delivered" };
}

export function resolveUserMessageGrouping(
  message: GroupableUserMessage | undefined,
  previous: GroupableUserMessage | undefined,
  next: GroupableUserMessage | undefined,
) {
  const isOwnMessage = (value: GroupableUserMessage | undefined) =>
    value?.role === "user" && resolveUserMessagePresentation(value).attribution === null;
  const isSteer = (value: GroupableUserMessage | undefined) => isSteerIntent(value?.inputIntent);
  const groupedWithPrevious = isOwnMessage(message) && isOwnMessage(previous);
  return {
    groupedWithPrevious,
    groupedWithNext: isOwnMessage(message) && isOwnMessage(next),
    continuesSteer: groupedWithPrevious && isSteer(message) && isSteer(previous),
  };
}
