import {
  type BotChannelId,
  BotEscalationId,
  RuntimeRequestId,
  type TelegramChannelConfig,
  ThreadId,
} from "@t3tools/contracts";
import * as Clock from "effect/Clock";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";

import {
  type BotApprovalPrompt,
  type BotChannelAdapter,
  type BotChannelCallbacks,
  type BotEscalationPrompt,
  type BotFinalResult,
  type BotInboundAction,
  type BotMessageHandle,
  type BotReplyTarget,
} from "../../ChannelAdapter.ts";

export interface TelegramAdapterSecrets {
  readonly botToken: string;
}

const DEFAULT_API_BASE = "https://api.telegram.org";
const TELEGRAM_MAX_MESSAGE_LENGTH = 3_900;

interface TelegramApiResponse<T> {
  readonly ok: boolean;
  readonly result?: T;
  readonly description?: string;
  readonly error_code?: number;
}

interface TelegramUser {
  readonly id: number;
  readonly is_bot?: boolean;
  readonly first_name?: string;
  readonly last_name?: string;
  readonly username?: string;
}

interface TelegramChat {
  readonly id: number;
  readonly type: "private" | "group" | "supergroup" | "channel";
  readonly title?: string;
}

interface TelegramMessage {
  readonly message_id: number;
  readonly date?: number;
  readonly from?: TelegramUser;
  readonly chat: TelegramChat;
  readonly message_thread_id?: number;
  readonly text?: string;
  readonly caption?: string;
  readonly reply_to_message?: {
    readonly message_id?: number;
    readonly text?: string;
    readonly caption?: string;
    readonly from?: TelegramUser;
  };
}

interface TelegramCallbackQuery {
  readonly id: string;
  readonly from: TelegramUser;
  readonly message?: TelegramMessage;
  readonly data?: string;
}

export interface TelegramUpdate {
  readonly update_id: number;
  readonly message?: TelegramMessage;
  readonly callback_query?: TelegramCallbackQuery;
}

const decodeUnknownJson = Schema.decodeUnknownEffect(Schema.fromJsonString(Schema.Unknown));

function formatTelegramDisplayName(user: TelegramUser | undefined): string | null {
  if (!user) return null;
  const full = [user.first_name, user.last_name].filter(Boolean).join(" ").trim();
  if (full.length > 0) return user.username ? `${full} (@${user.username})` : full;
  return user.username ? `@${user.username}` : String(user.id);
}

export function stripTelegramBotMention(text: string, botUsername: string | null): string {
  if (!botUsername) return text.trim();
  const escaped = botUsername.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return text.replace(new RegExp(`@${escaped}\\b`, "gi"), "").trim();
}

export function parseTelegramCallbackData(data: string): BotInboundAction["payload"] | null {
  // Compact callback_data format (<= 64 bytes limit in Telegram Bot API):
  //   ap:<a|s|d>:<threadId>:<requestId>  OR  es:<a|r>:<escalationId>
  const parts = data.split("|");
  if (parts[0] === "es" && parts.length === 3) {
    const decision = parts[1] === "a" ? "approve" : parts[1] === "r" ? "reject" : null;
    if (!decision || !parts[2]) return null;
    return {
      kind: "escalation",
      escalationId: BotEscalationId.make(parts[2]),
      decision,
    };
  }
  if (parts[0] === "ap" && parts.length === 4) {
    const decision =
      parts[1] === "a"
        ? "accept"
        : parts[1] === "s"
          ? "acceptForSession"
          : parts[1] === "d"
            ? "decline"
            : null;
    if (!decision || !parts[2] || !parts[3]) return null;
    return {
      kind: "approval",
      threadId: ThreadId.make(parts[2]),
      requestId: RuntimeRequestId.make(parts[3]),
      decision,
    };
  }
  return null;
}

function truncateTelegramText(text: string): string {
  const trimmed = text.trim();
  if (trimmed.length <= TELEGRAM_MAX_MESSAGE_LENGTH) return trimmed;
  return `${trimmed.slice(0, TELEGRAM_MAX_MESSAGE_LENGTH - 32)}\n\n… (truncated)`;
}

function resolveTelegramTargetChatId(
  target: BotReplyTarget,
  routeToOwnerDm?: boolean,
): { readonly chatId: string; readonly threadId?: number } {
  if (routeToOwnerDm && target.ownerTargetChatId) {
    return { chatId: target.ownerTargetChatId };
  }
  const threadRaw = target.replyContext.messageThreadId;
  const threadId =
    threadRaw !== undefined && /^\d+$/.test(threadRaw) ? Number(threadRaw) : undefined;
  return {
    chatId: target.chatId,
    ...(threadId !== undefined ? { threadId } : {}),
  };
}

export function makeTelegramChannelAdapter(input: {
  readonly channelId: BotChannelId;
  readonly config: TelegramChannelConfig;
  readonly secrets: TelegramAdapterSecrets;
  readonly httpClient: HttpClient.HttpClient;
}): BotChannelAdapter {
  const { channelId, config, secrets, httpClient } = input;
  const baseUrl = (config.apiBaseUrl?.trim() || DEFAULT_API_BASE).replace(/\/+$/u, "");
  let resolvedUsername: string | null = config.botUsername?.replace(/^@/u, "").trim() || null;

  // Compact callback lookup table for long threadId/requestId values that exceed Telegram's 64-byte callback_data limit.
  const pendingCallbackPayloads = new Map<string, BotInboundAction["payload"]>();
  let callbackSeq = 0;

  const registerCallbackPayload = (payload: BotInboundAction["payload"]): string => {
    callbackSeq += 1;
    const key = `cb:${callbackSeq.toString(36)}`;
    pendingCallbackPayloads.set(key, payload);
    if (pendingCallbackPayloads.size > 512) {
      const oldest = pendingCallbackPayloads.keys().next().value;
      if (oldest !== undefined) pendingCallbackPayloads.delete(oldest);
    }
    return key;
  };

  const callApi = Effect.fn("TelegramAdapter.callApi")(function* <T>(
    method: string,
    body?: Record<string, unknown>,
  ) {
    const url = `${baseUrl}/bot${secrets.botToken}/${method}`;
    const req = HttpClientRequest.post(url).pipe(HttpClientRequest.bodyJsonUnsafe(body ?? {}));
    const response = yield* httpClient
      .execute(req)
      .pipe(Effect.mapError((cause) => `Telegram API network error (${method}): ${String(cause)}`));
    const rawText = yield* response.text.pipe(Effect.orElseSucceed(() => ""));
    const parsed = yield* decodeUnknownJson(rawText).pipe(Effect.orElseSucceed(() => null));
    if (parsed === null || typeof parsed !== "object") {
      return yield* Effect.fail(
        `Telegram API ${method} returned HTTP ${response.status} (non-JSON response).`,
      );
    }
    const payload = parsed as TelegramApiResponse<T>;
    if (!payload.ok) {
      return yield* Effect.fail(
        `Telegram API ${method} failed (${payload.error_code ?? response.status}): ${payload.description ?? "unknown error"}`,
      );
    }
    return payload.result as T;
  });

  const sendMessageRaw = Effect.fn("TelegramAdapter.sendMessage")(function* (params: {
    readonly chatId: string;
    readonly text: string;
    readonly messageThreadId?: number;
    readonly replyToMessageId?: number;
    readonly replyMarkup?: Record<string, unknown>;
  }): Effect.fn.Return<BotMessageHandle | null> {
    const res = yield* callApi<TelegramMessage>("sendMessage", {
      chat_id: params.chatId,
      text: truncateTelegramText(params.text),
      disable_web_page_preview: true,
      ...(params.messageThreadId !== undefined
        ? { message_thread_id: params.messageThreadId }
        : {}),
      ...(params.replyToMessageId !== undefined
        ? { reply_to_message_id: params.replyToMessageId }
        : {}),
      ...(params.replyMarkup !== undefined ? { reply_markup: params.replyMarkup } : {}),
    }).pipe(Effect.result);
    if (Result.isFailure(res)) {
      yield* Effect.logWarning("Telegram sendMessage failed", {
        channelId,
        chatId: params.chatId,
        detail: res.failure,
      });
      return null;
    }
    return {
      messageId: String(res.success.message_id),
      chatId: String(res.success.chat.id),
    };
  });

  const editMessageRaw = Effect.fn("TelegramAdapter.editMessage")(function* (params: {
    readonly chatId: string;
    readonly messageId: string;
    readonly text: string;
    readonly replyMarkup?: Record<string, unknown>;
  }) {
    const res = yield* callApi<TelegramMessage>("editMessageText", {
      chat_id: params.chatId,
      message_id: Number(params.messageId),
      text: truncateTelegramText(params.text),
      disable_web_page_preview: true,
      ...(params.replyMarkup !== undefined ? { reply_markup: params.replyMarkup } : {}),
    }).pipe(Effect.result);
    if (Result.isFailure(res) && !res.failure.includes("message is not modified")) {
      yield* Effect.logWarning("Telegram editMessageText failed", {
        channelId,
        chatId: params.chatId,
        messageId: params.messageId,
        detail: res.failure,
      });
    }
  });

  const testConnection: BotChannelAdapter["testConnection"] = Effect.fn(
    "TelegramAdapter.testConnection",
  )(function* () {
    const me = yield* callApi<TelegramUser>("getMe").pipe(Effect.result);
    if (Result.isFailure(me)) {
      return { ok: false, detail: me.failure };
    }
    if (me.success.username) {
      resolvedUsername = me.success.username;
    }
    return {
      ok: true,
      detail: me.success.username
        ? `Telegram Bot @${me.success.username} 连接正常。`
        : `Telegram Bot (${me.success.first_name ?? me.success.id}) 连接正常。`,
    };
  });

  const sendText: BotChannelAdapter["sendText"] = (target, text) => {
    const resolved = resolveTelegramTargetChatId(target);
    const replyToRaw = target.replyContext.replyToMessageId;
    const replyToMessageId =
      replyToRaw !== undefined && /^\d+$/.test(replyToRaw) ? Number(replyToRaw) : undefined;
    return sendMessageRaw({
      chatId: resolved.chatId,
      text,
      ...(resolved.threadId !== undefined ? { messageThreadId: resolved.threadId } : {}),
      ...(replyToMessageId !== undefined ? { replyToMessageId } : {}),
    });
  };

  const startTurn: BotChannelAdapter["startTurn"] = (target, initialLabel) => {
    const resolved = resolveTelegramTargetChatId(target);
    const replyToRaw = target.replyContext.replyToMessageId;
    const replyToMessageId =
      replyToRaw !== undefined && /^\d+$/.test(replyToRaw) ? Number(replyToRaw) : undefined;
    return sendMessageRaw({
      chatId: resolved.chatId,
      text: `⏳ ${initialLabel ?? "思考中…"}`,
      ...(resolved.threadId !== undefined ? { messageThreadId: resolved.threadId } : {}),
      ...(replyToMessageId !== undefined ? { replyToMessageId } : {}),
    });
  };

  const updateProgress: BotChannelAdapter["updateProgress"] = (target, handle, snapshot) => {
    const toolLines =
      snapshot.recentTools.length > 0
        ? `\n\n${snapshot.recentTools
            .map(
              (t) =>
                `${t.status === "completed" ? "✅" : t.status === "failed" ? "❌" : "⚙️"} ${t.label}`,
            )
            .join("\n")}`
        : "";
    const preview = snapshot.previewText.trim() ? `\n\n${snapshot.previewText.trim()}` : "";
    return editMessageRaw({
      chatId: handle.chatId || target.chatId,
      messageId: handle.messageId,
      text: `⏳ ${snapshot.statusLabel}${toolLines}${preview}`,
    });
  };

  const finishTurn: BotChannelAdapter["finishTurn"] = Effect.fn("TelegramAdapter.finishTurn")(
    function* (target, handle, result: BotFinalResult) {
      const body =
        result.text.trim() ||
        result.errorDetail ||
        (result.status === "completed" ? "（已完成）" : `任务结束：${result.status}`);
      const footerParts: string[] = [];
      if (result.modelLabel) footerParts.push(result.modelLabel);
      if (result.durationMs !== undefined && result.durationMs > 0) {
        footerParts.push(`${(result.durationMs / 1000).toFixed(1)}s`);
      }
      const finalText = footerParts.length > 0 ? `${body}\n\n[${footerParts.join(" · ")}]` : body;

      if (handle) {
        yield* editMessageRaw({
          chatId: handle.chatId || target.chatId,
          messageId: handle.messageId,
          text: finalText,
        });
      } else {
        yield* sendText(target, finalText);
      }
    },
  );

  const sendApprovalPrompt: BotChannelAdapter["sendApprovalPrompt"] = Effect.fn(
    "TelegramAdapter.sendApprovalPrompt",
  )(function* (target, prompt: BotApprovalPrompt, options) {
    const resolved = resolveTelegramTargetChatId(target, options?.routeToOwnerDm);
    const acceptKey = registerCallbackPayload({
      kind: "approval",
      threadId: prompt.threadId,
      requestId: prompt.requestId,
      decision: "accept",
    });
    const sessionKey = registerCallbackPayload({
      kind: "approval",
      threadId: prompt.threadId,
      requestId: prompt.requestId,
      decision: "acceptForSession",
    });
    const declineKey = registerCallbackPayload({
      kind: "approval",
      threadId: prompt.threadId,
      requestId: prompt.requestId,
      decision: "decline",
    });
    const sourceLine = prompt.sourceLabel ? `[${prompt.sourceLabel}]\n` : "";
    return yield* sendMessageRaw({
      chatId: resolved.chatId,
      ...(resolved.threadId !== undefined ? { messageThreadId: resolved.threadId } : {}),
      text: `🔐 ${sourceLine}${prompt.title}\n\n${prompt.detail.slice(0, 1200)}`,
      replyMarkup: {
        inline_keyboard: [
          [
            { text: "✅ 批准本次", callback_data: acceptKey },
            { text: "✅ 本会话允许", callback_data: sessionKey },
            { text: "❌ 拒绝", callback_data: declineKey },
          ],
        ],
      },
    });
  });

  const resolveApprovalPrompt: BotChannelAdapter["resolveApprovalPrompt"] = (
    target,
    handle,
    summary,
  ) =>
    editMessageRaw({
      chatId: handle.chatId || target.chatId,
      messageId: handle.messageId,
      text: `🔐 ${summary}`,
      replyMarkup: { inline_keyboard: [] },
    });

  const sendEscalationPrompt: BotChannelAdapter["sendEscalationPrompt"] = (
    target,
    prompt: BotEscalationPrompt,
    options,
  ) => {
    const resolved = resolveTelegramTargetChatId(target, options?.routeToOwnerDm);
    const approveKey = registerCallbackPayload({
      kind: "escalation",
      escalationId: prompt.escalationId,
      decision: "approve",
    });
    const rejectKey = registerCallbackPayload({
      kind: "escalation",
      escalationId: prompt.escalationId,
      decision: "reject",
    });
    return sendMessageRaw({
      chatId: resolved.chatId,
      ...(resolved.threadId !== undefined ? { messageThreadId: resolved.threadId } : {}),
      text: `⚡ 提权申请：${prompt.targetProjectLabel}\n请求权限：${prompt.requestedRuntimeMode}\n\n${prompt.summary}`,
      replyMarkup: {
        inline_keyboard: [
          [
            { text: "✅ 批准", callback_data: approveKey },
            { text: "❌ 拒绝", callback_data: rejectKey },
          ],
        ],
      },
    });
  };

  const start: BotChannelAdapter["start"] = Effect.fn("TelegramAdapter.start")(function* (
    callbacks: BotChannelCallbacks,
  ) {
    yield* callbacks.onStatusChange({ state: "connecting", lastError: null });
    let offset = 0;
    let connected = false;
    let backoffMs = 1_500;

    while (true) {
      if (!connected) {
        const meRes = yield* callApi<TelegramUser>("getMe").pipe(Effect.result);
        if (Result.isFailure(meRes)) {
          yield* callbacks.onStatusChange({ state: "error", lastError: meRes.failure });
          yield* Effect.sleep(Duration.millis(backoffMs));
          backoffMs = Math.min(backoffMs * 2, 30_000);
          continue;
        }
        if (meRes.success.username) {
          resolvedUsername = meRes.success.username;
        }
        connected = true;
        backoffMs = 1_500;
        yield* callbacks.onStatusChange({ state: "connected", lastError: null });
      }

      const updatesRes = yield* callApi<ReadonlyArray<TelegramUpdate>>("getUpdates", {
        offset,
        timeout: 25,
        allowed_updates: ["message", "callback_query"],
      }).pipe(Effect.result);

      if (Result.isFailure(updatesRes)) {
        connected = false;
        yield* callbacks.onStatusChange({ state: "reconnecting", lastError: updatesRes.failure });
        yield* Effect.sleep(Duration.millis(backoffMs));
        backoffMs = Math.min(backoffMs * 2, 30_000);
        continue;
      }

      backoffMs = 1_500;
      for (const update of updatesRes.success) {
        if (update.update_id >= offset) {
          offset = update.update_id + 1;
        }

        if (update.callback_query) {
          const cq = update.callback_query;
          const payload =
            (cq.data ? pendingCallbackPayloads.get(cq.data) : undefined) ??
            (cq.data ? parseTelegramCallbackData(cq.data) : null);
          if (payload !== null) {
            const nowMs = yield* Clock.currentTimeMillis;
            const actionResult = yield* callbacks.onAction({
              channelId,
              eventId: `tg-cb:${cq.id}`,
              actorId: String(cq.from.id),
              actorName: formatTelegramDisplayName(cq.from),
              occurredAtMs: nowMs,
              payload,
            });
            yield* callApi("answerCallbackQuery", {
              callback_query_id: cq.id,
              text: actionResult.message.slice(0, 180),
              show_alert: !actionResult.accepted,
            }).pipe(Effect.ignore);
            if (actionResult.accepted && cq.message) {
              yield* editMessageRaw({
                chatId: String(cq.message.chat.id),
                messageId: String(cq.message.message_id),
                text: `${cq.message.text ?? ""}\n\n[${actionResult.message}]`,
                replyMarkup: { inline_keyboard: [] },
              });
            }
          } else {
            yield* callApi("answerCallbackQuery", {
              callback_query_id: cq.id,
              text: "该按钮已过期。",
            }).pipe(Effect.ignore);
          }
          continue;
        }

        const msg = update.message;
        if (!msg || msg.from?.is_bot) continue;
        const rawText = (msg.text ?? msg.caption ?? "").trim();
        if (rawText.length === 0) continue;

        const chatKind = msg.chat.type === "private" ? "direct" : "group";
        const senderId = String(msg.from?.id ?? msg.chat.id);
        const chatId = String(msg.chat.id);
        const mentionedByTag =
          resolvedUsername !== null && new RegExp(`@${resolvedUsername}\\b`, "i").test(rawText);
        const repliedToBot =
          msg.reply_to_message?.from?.is_bot === true &&
          (resolvedUsername === null ||
            msg.reply_to_message.from.username?.toLowerCase() === resolvedUsername.toLowerCase());
        const mentionedBot = chatKind === "direct" || mentionedByTag || repliedToBot;
        const cleanText = stripTelegramBotMention(rawText, resolvedUsername);
        if (cleanText.length === 0) continue;

        const conversationKey =
          chatKind === "direct"
            ? `telegram:dm:${senderId}`
            : msg.message_thread_id !== undefined
              ? `telegram:topic:${chatId}:${msg.message_thread_id}`
              : `telegram:group:${chatId}`;

        const replyContext: Record<string, string> = {
          chatId,
          replyToMessageId: String(msg.message_id),
          ...(msg.message_thread_id !== undefined
            ? { messageThreadId: String(msg.message_thread_id) }
            : {}),
        };

        const quotedText =
          msg.reply_to_message?.text?.trim() || msg.reply_to_message?.caption?.trim() || undefined;

        const nowMs = yield* Clock.currentTimeMillis;
        yield* callbacks.onMessage({
          channelId,
          eventId: `tg-upd:${update.update_id}`,
          messageId: String(msg.message_id),
          conversationKey,
          chatKind,
          chatId,
          sender: {
            id: senderId,
            displayName: formatTelegramDisplayName(msg.from),
          },
          mentionedBot,
          text: cleanText,
          ...(quotedText !== undefined ? { quotedText } : {}),
          attachments: [],
          replyContext,
          occurredAtMs: msg.date !== undefined ? msg.date * 1000 : nowMs,
        });
      }
    }
  });

  return {
    channelId,
    start,
    testConnection,
    sendText,
    startTurn,
    updateProgress,
    finishTurn,
    sendApprovalPrompt,
    resolveApprovalPrompt,
    sendEscalationPrompt,
  };
}
