import type {
  BotChannelId,
  BotChatKind,
  BotEscalationId,
  BotSenderTrust,
  ChatAttachment,
  ProviderApprovalDecision,
  ProviderUserInputAnswers,
  RuntimeRequestId,
  ThreadId,
} from "@t3tools/contracts";
import * as Schema from "effect/Schema";
import type * as Effect from "effect/Effect";
import type * as Scope from "effect/Scope";

export class BotChannelRuntimeError extends Schema.TaggedError<BotChannelRuntimeError>()(
  "BotChannelRuntimeError",
  {
    channelId: Schema.String,
    stage: Schema.String,
    detail: Schema.optional(Schema.String),
    cause: Schema.optional(Schema.Defect()),
  },
) {
  override get message(): string {
    return this.detail ?? `Bot channel ${this.channelId} failed during ${this.stage}.`;
  }
}

export interface BotInboundAttachment {
  readonly kind: "image" | "file" | "audio";
  readonly name: string;
  readonly mimeType: string;
  readonly bytes: Uint8Array;
}

export interface BotContextEntry {
  readonly senderName: string;
  readonly text: string;
  readonly occurredAtIso?: string | undefined;
}

export interface BotInboundMessage {
  readonly channelId: BotChannelId;
  readonly eventId: string | null;
  readonly messageId: string | null;
  readonly conversationKey: string;
  readonly chatKind: BotChatKind;
  readonly chatId: string;
  readonly sender: {
    readonly id: string;
    readonly displayName: string | null;
  };
  readonly mentionedBot: boolean;
  readonly text: string;
  readonly quotedText?: string | undefined;
  readonly attachments: ReadonlyArray<BotInboundAttachment>;
  readonly replyContext: Readonly<Record<string, string>>;
  readonly occurredAtMs: number;
}

export interface BotInboundAction {
  readonly channelId: BotChannelId;
  readonly eventId: string | null;
  readonly actorId: string;
  readonly actorName: string | null;
  readonly occurredAtMs: number;
  readonly payload:
    | {
        readonly kind: "approval";
        readonly threadId: ThreadId;
        readonly requestId: RuntimeRequestId;
        readonly decision: ProviderApprovalDecision;
      }
    | {
        readonly kind: "user_input";
        readonly threadId: ThreadId;
        readonly requestId: RuntimeRequestId;
        readonly answers: ProviderUserInputAnswers;
      }
    | {
        readonly kind: "escalation";
        readonly escalationId: BotEscalationId;
        readonly decision: "approve" | "reject";
      };
}

export interface BotReplyTarget {
  readonly channelId: BotChannelId;
  readonly chatId: string;
  readonly chatKind: BotChatKind;
  readonly replyContext: Readonly<Record<string, string>>;
  readonly ownerTargetChatId?: string | undefined;
}

export interface BotMessageHandle {
  readonly messageId: string;
  readonly chatId: string;
}

export interface BotToolActivity {
  readonly label: string;
  readonly status: "running" | "completed" | "failed";
}

export interface BotProgressSnapshot {
  readonly statusLabel: string;
  readonly previewText: string;
  readonly recentTools: ReadonlyArray<BotToolActivity>;
}

export interface BotFinalResult {
  readonly status: "completed" | "failed" | "cancelled" | "interrupted";
  readonly text: string;
  readonly durationMs?: number | undefined;
  readonly modelLabel?: string | undefined;
  readonly threadId: ThreadId;
  readonly errorDetail?: string | undefined;
}

export interface BotApprovalPrompt {
  readonly threadId: ThreadId;
  readonly requestId: RuntimeRequestId;
  readonly kind: "approval" | "user_input";
  readonly title: string;
  readonly detail: string;
  readonly sourceLabel?: string | undefined;
}

export interface BotEscalationPrompt {
  readonly escalationId: BotEscalationId;
  readonly targetProjectLabel: string;
  readonly requestedRuntimeMode: string;
  readonly summary: string;
}

export interface BotChannelCallbacks {
  readonly onMessage: (message: BotInboundMessage) => Effect.Effect<void>;
  readonly onAction: (
    action: BotInboundAction,
  ) => Effect.Effect<{ readonly accepted: boolean; readonly message: string }>;
  readonly onStatusChange: (status: {
    readonly state: "connecting" | "connected" | "reconnecting" | "error";
    readonly lastError?: string | null;
  }) => Effect.Effect<void>;
}

export interface BotChannelAdapter {
  readonly channelId: BotChannelId;
  readonly start: (
    callbacks: BotChannelCallbacks,
  ) => Effect.Effect<void, BotChannelRuntimeError, Scope.Scope>;
  readonly testConnection: () => Effect.Effect<{ readonly ok: boolean; readonly detail: string }>;
  readonly sendText: (
    target: BotReplyTarget,
    text: string,
  ) => Effect.Effect<BotMessageHandle | null>;
  readonly startTurn: (
    target: BotReplyTarget,
    initialLabel?: string,
  ) => Effect.Effect<BotMessageHandle | null>;
  readonly updateProgress: (
    target: BotReplyTarget,
    handle: BotMessageHandle,
    snapshot: BotProgressSnapshot,
  ) => Effect.Effect<void>;
  readonly finishTurn: (
    target: BotReplyTarget,
    handle: BotMessageHandle | null,
    result: BotFinalResult,
  ) => Effect.Effect<void>;
  readonly sendApprovalPrompt: (
    target: BotReplyTarget,
    prompt: BotApprovalPrompt,
    options?: { readonly routeToOwnerDm?: boolean },
  ) => Effect.Effect<BotMessageHandle | null>;
  readonly resolveApprovalPrompt: (
    target: BotReplyTarget,
    handle: BotMessageHandle,
    summary: string,
  ) => Effect.Effect<void>;
  readonly sendEscalationPrompt: (
    target: BotReplyTarget,
    prompt: BotEscalationPrompt,
    options?: { readonly routeToOwnerDm?: boolean },
  ) => Effect.Effect<BotMessageHandle | null>;
  readonly fetchRecentContext?: (
    target: BotReplyTarget,
    limit: number,
  ) => Effect.Effect<ReadonlyArray<BotContextEntry>>;
}

export interface CoalescedBotTurnInput {
  readonly text: string;
  readonly attachments: ReadonlyArray<ChatAttachment>;
  readonly senderTrust: BotSenderTrust;
  readonly senderDisplay: string;
}

const SECRET_PATTERNS: ReadonlyArray<readonly [RegExp, string]> = [
  [/\bBearer\s+[A-Za-z0-9._~+/-]{16,}=*/gi, "Bearer [REDACTED]"],
  [/\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/g, "[REDACTED_JWT]"],
  [/\b(?:sk|pk|t3bot|ghp|gho|glpat|xoxb|xoxp|cli)_[A-Za-z0-9_-]{16,}\b/g, "[REDACTED_TOKEN]"],
  [/\bAKIA[0-9A-Z]{16}\b/g, "[REDACTED_AWS_KEY]"],
  [
    /(?:password|passwd|secret|api[_-]?key|access[_-]?token|cookie)\s*[:=]\s*["']?[^\s"'`]{8,}["']?/gi,
    "[REDACTED_CREDENTIAL]",
  ],
  [/[a-zA-Z][a-zA-Z0-9+.-]*:\/\/[^/\s:@]+:[^/\s@]+@/g, "[REDACTED_DSN]://"],
];

/** Scrub common credentials and tokens before posting output to shared group channels. */
export function redactOutboundGroupText(text: string): string {
  let out = text;
  for (const [pattern, replacement] of SECRET_PATTERNS) {
    out = out.replace(pattern, replacement);
  }
  return out;
}

export function formatSenderEnvelope(input: {
  readonly channelKind: string;
  readonly chatKind: BotChatKind;
  readonly senderName: string;
  readonly senderId: string;
  readonly trust: BotSenderTrust;
  readonly quotedText?: string | undefined;
  readonly recentContext?: ReadonlyArray<BotContextEntry> | undefined;
  readonly body: string;
}): string {
  const parts: string[] = [
    `[channel_sender: ${input.senderName} | id: ${input.senderId} | channel: ${input.channelKind}:${input.chatKind} | trust: ${input.trust}]`,
  ];
  if (input.recentContext && input.recentContext.length > 0) {
    const contextLines = input.recentContext.map((entry) => `- ${entry.senderName}: ${entry.text}`);
    parts.push(`[recent_group_context]\n${contextLines.join("\n")}\n[/recent_group_context]`);
  }
  if (input.quotedText && input.quotedText.trim().length > 0) {
    parts.push(`[quoted_message]\n${input.quotedText.trim()}\n[/quoted_message]`);
  }
  parts.push(input.body);
  return parts.join("\n\n");
}
