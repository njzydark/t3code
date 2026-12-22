import {
  BotChannelId,
  BotEscalationId,
  type FeishuChannelConfig,
  type ProviderApprovalDecision,
  RuntimeRequestId,
  ThreadId,
} from "@t3tools/contracts";
import * as Cause from "effect/Cause";
import * as Clock from "effect/Clock";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import type * as HttpClientResponse from "effect/http/HttpClientResponse";
import * as Schedule from "effect/Schedule";
import * as Schema from "effect/Schema";
import * as Scope from "effect/Scope";

import {
  type BotApprovalPrompt,
  type BotChannelAdapter,
  type BotChannelCallbacks,
  BotChannelRuntimeError,
  type BotContextEntry,
  type BotEscalationPrompt,
  type BotFinalResult,
  type BotInboundAction,
  type BotInboundAttachment,
  type BotInboundMessage,
  type BotMessageHandle,
  type BotReplyTarget,
} from "../../ChannelAdapter.ts";
import {
  buildFeishuApprovalCard,
  buildFeishuEscalationCard,
  buildFeishuFinalCard,
  buildFeishuProgressCard,
  buildFeishuResolvedCard,
  buildFeishuThinkingCard,
} from "./FeishuCardRenderer.ts";
import {
  FEISHU_FRAME_METHOD_CONTROL,
  FEISHU_FRAME_METHOD_DATA,
  FeishuFrameAssembler,
  decodeFeishuFrame,
  encodeFeishuFrame,
  getFeishuHeader,
} from "./FeishuProto.ts";

export interface FeishuAdapterSecrets {
  readonly appSecret: string;
  readonly encryptKey?: string | null | undefined;
  readonly verificationToken?: string | null | undefined;
}

interface FeishuWsEndpointResponse {
  readonly code?: number;
  readonly msg?: string;
  readonly data?: {
    readonly URL?: string;
    readonly ClientConfig?: {
      readonly PingInterval?: number;
      readonly ReconnectInterval?: number;
    };
  };
}

interface FeishuTokenResponse {
  readonly code?: number;
  readonly msg?: string;
  readonly tenant_access_token?: string;
  readonly expire?: number;
}

interface FeishuMessagePayload {
  readonly message_id?: string;
  readonly root_id?: string;
  readonly parent_id?: string;
  readonly chat_id?: string;
  readonly chat_type?: string;
  readonly message_type?: string;
  readonly content?: string;
  readonly create_time?: string;
  readonly mentions?: ReadonlyArray<{
    readonly key?: string;
    readonly name?: string;
    readonly id?: { readonly open_id?: string };
  }>;
}

interface FeishuReceiveEvent {
  readonly schema?: string;
  readonly header?: {
    readonly event_id?: string;
    readonly event_type?: string;
    readonly create_time?: string;
  };
  readonly event?: {
    readonly sender?: {
      readonly sender_type?: string;
      readonly sender_id?: { readonly open_id?: string; readonly user_id?: string };
    };
    readonly message?: FeishuMessagePayload;
    readonly operator?: {
      readonly open_id?: string;
      readonly user_id?: string;
    };
    readonly action?: {
      readonly value?: Record<string, unknown>;
    };
  };
}

const domainBaseUrl = (domain: FeishuChannelConfig["domain"]): string =>
  domain === "lark" ? "https://open.larksuite.com" : "https://open.feishu.cn";

const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder("utf-8");
const decodeJsonUnknown = Schema.decodeUnknownSync(Schema.fromJsonString(Schema.Unknown));
const encodeJsonUnknown = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown));

const tryParseJsonRecord = (raw: string): Record<string, unknown> | null => {
  try {
    const val = decodeJsonUnknown(raw);
    return val !== null && typeof val === "object" && !Array.isArray(val)
      ? (val as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
};

const readHeaderCaseInsensitive = (
  headers: HttpClientResponse.HttpClientResponse["headers"],
  name: string,
): string | undefined => {
  const lower = name.toLowerCase();
  for (const [key, value] of Object.entries(headers)) {
    if (key.toLowerCase() === lower && typeof value === "string" && value.trim().length > 0) {
      return value.trim();
    }
  }
  return undefined;
};

function formatFeishuRiskControlDetail(
  status: number,
  headers: HttpClientResponse.HttpClientResponse["headers"],
): string | null {
  const lscDecision = readHeaderCaseInsensitive(headers, "x-lsc-decision");
  const lscCode = readHeaderCaseInsensitive(headers, "x-lsc-code");
  if (!lscDecision && !lscCode) return null;

  const sourceIp =
    readHeaderCaseInsensitive(headers, "x-lsc-source-ip") ??
    readHeaderCaseInsensitive(headers, "x-request-ip");
  let actionSummary = lscCode ? `code ${lscCode}` : "access blocked";
  if (lscDecision) {
    const parsed = tryParseJsonRecord(lscDecision);
    const actions = parsed && Array.isArray(parsed.actions) ? parsed.actions : [];
    const firstAction =
      actions[0] && typeof actions[0] === "object" ? (actions[0] as Record<string, unknown>) : null;
    const params =
      firstAction?.params && typeof firstAction.params === "object"
        ? (firstAction.params as Record<string, unknown>)
        : null;
    const code = params?.code;
    const msg = typeof params?.msg === "string" ? params.msg : null;
    if (code !== undefined || msg !== null) {
      actionSummary = [code !== undefined ? `code ${String(code)}` : null, msg]
        .filter((part): part is string => part !== null)
        .join(": ");
    }
  }
  const ipHint = sourceIp ? `，当前出口 IP: ${sourceIp}` : "";
  return `飞书开放平台安全风控/IP 白名单拦截了 OpenAPI 请求（HTTP ${status}，${actionSummary}${ipHint}）。请检查飞书开放平台「安全设置 → IP 白名单」或应用风控策略。`;
}

const isBotChannelRuntimeError = Schema.is(BotChannelRuntimeError);

function extractRuntimeErrorDetail(cause: Cause.Cause<BotChannelRuntimeError>): {
  readonly stage: string | null;
  readonly detail: string | null;
} {
  const err = Cause.squash(cause);
  if (isBotChannelRuntimeError(err)) {
    return { stage: err.stage, detail: err.detail ?? err.message };
  }
  if (err instanceof Error && err.message.trim().length > 0) {
    return { stage: null, detail: err.message };
  }
  return { stage: null, detail: null };
}

export function extractFeishuMessageText(
  messageType: string,
  rawContent: string,
  mentions?: FeishuMessagePayload["mentions"],
): {
  readonly text: string;
  readonly imageKeys: ReadonlyArray<string>;
  readonly fileKey?: { readonly key: string; readonly name: string } | undefined;
  readonly audioKey?: string | undefined;
} {
  const parsed = tryParseJsonRecord(rawContent);
  if (parsed === null) {
    return { text: rawContent.trim(), imageKeys: [] };
  }

  if (messageType === "text") {
    let text = typeof parsed.text === "string" ? parsed.text : "";
    for (const mention of mentions ?? []) {
      if (mention.key) {
        text = text.replaceAll(mention.key, "").trim();
      }
    }
    return { text: text.trim(), imageKeys: [] };
  }

  if (messageType === "post") {
    const lines: string[] = [];
    const imageKeys: string[] = [];
    const title = typeof parsed.title === "string" ? parsed.title.trim() : "";
    if (title) lines.push(title);
    const contentRows = Array.isArray(parsed.content) ? parsed.content : [];
    for (const row of contentRows) {
      if (!Array.isArray(row)) continue;
      const parts: string[] = [];
      for (const node of row) {
        if (!node || typeof node !== "object") continue;
        const rec = node as Record<string, unknown>;
        if (rec.tag === "text" && typeof rec.text === "string") parts.push(rec.text);
        else if (rec.tag === "a" && typeof rec.text === "string") {
          parts.push(typeof rec.href === "string" ? `[${rec.text}](${rec.href})` : rec.text);
        } else if (rec.tag === "code_block" && typeof rec.text === "string") {
          parts.push(`\n\`\`\`\n${rec.text}\n\`\`\`\n`);
        } else if (rec.tag === "img" && typeof rec.image_key === "string") {
          imageKeys.push(rec.image_key);
        }
      }
      if (parts.length > 0) lines.push(parts.join(""));
    }
    return { text: lines.join("\n").trim(), imageKeys };
  }

  if (messageType === "image") {
    const imageKey = typeof parsed.image_key === "string" ? parsed.image_key : undefined;
    return { text: "", imageKeys: imageKey ? [imageKey] : [] };
  }

  if (messageType === "file") {
    const fileKey = typeof parsed.file_key === "string" ? parsed.file_key : undefined;
    const fileName = typeof parsed.file_name === "string" ? parsed.file_name : "attachment.bin";
    return {
      text: "",
      imageKeys: [],
      ...(fileKey ? { fileKey: { key: fileKey, name: fileName } } : {}),
    };
  }

  if (messageType === "audio") {
    const fileKey = typeof parsed.file_key === "string" ? parsed.file_key : undefined;
    return { text: "", imageKeys: [], ...(fileKey ? { audioKey: fileKey } : {}) };
  }

  return { text: typeof parsed.text === "string" ? parsed.text.trim() : "", imageKeys: [] };
}

export function makeFeishuChannelAdapter(input: {
  readonly channelId: BotChannelId;
  readonly config: FeishuChannelConfig;
  readonly secrets: FeishuAdapterSecrets;
  readonly httpClient: HttpClient.HttpClient;
  readonly transcribeAudio?: (bytes: Uint8Array, mimeType: string) => Effect.Effect<string | null>;
}): BotChannelAdapter {
  const { channelId, config, secrets, httpClient, transcribeAudio } = input;
  const baseUrl = domainBaseUrl(config.domain);

  let cachedToken: { readonly value: string; readonly expiresAtMs: number } | null = null;
  let seqCounter = 1n;

  const failChannel = (
    stage: string,
    options?: { readonly detail?: string | undefined; readonly cause?: unknown },
  ) =>
    new BotChannelRuntimeError({
      channelId,
      stage,
      ...(options?.detail !== undefined ? { detail: options.detail } : {}),
      ...(options?.cause === undefined ? {} : { cause: options.cause }),
    });

  const decodeFeishuHttpJson = Effect.fn("FeishuAdapter.decodeFeishuHttpJson")(function* <T>(
    res: HttpClientResponse.HttpClientResponse,
    stage: string,
  ) {
    const rawText = yield* res.text.pipe(Effect.orElseSucceed(() => ""));
    const riskDetail = formatFeishuRiskControlDetail(res.status, res.headers);
    if (riskDetail !== null) {
      return yield* failChannel("auth.risk_control", { detail: riskDetail });
    }
    const parsed = tryParseJsonRecord(rawText);
    if (res.status < 200 || res.status >= 300) {
      const code = parsed?.code;
      const msg = typeof parsed?.msg === "string" ? parsed.msg : null;
      const detail =
        code !== undefined || msg !== null
          ? `飞书接口返回 HTTP ${res.status}（${[
              code !== undefined ? `code ${String(code)}` : null,
              msg,
            ]
              .filter((part): part is string => part !== null)
              .join(": ")}）`
          : `飞书接口返回 HTTP ${res.status}${rawText.trim().length > 0 ? `：${rawText.trim().slice(0, 160)}` : "（空响应体）"}`;
      return yield* failChannel(`${stage}.http_${res.status}`, { detail });
    }
    if (parsed === null) {
      return yield* failChannel(`${stage}.json`, {
        detail: `飞书接口返回空响应体或非 JSON 内容（HTTP ${res.status}）。`,
      });
    }
    return parsed as T;
  });

  const postJson = Effect.fn("FeishuAdapter.postJson")(function* <T>(
    url: string,
    body: unknown,
    headers?: Readonly<Record<string, string>>,
  ) {
    const req = HttpClientRequest.post(url).pipe(
      HttpClientRequest.setHeader("content-type", "application/json; charset=utf-8"),
      HttpClientRequest.setHeaders(headers ?? {}),
      HttpClientRequest.bodyText(encodeJsonUnknown(body), "application/json; charset=utf-8"),
    );
    const res = yield* httpClient
      .execute(req)
      .pipe(Effect.mapError((cause) => failChannel("http.post", { cause })));
    return yield* decodeFeishuHttpJson<T>(res, "http.post");
  });

  const getTenantToken = Effect.fn("FeishuAdapter.getTenantToken")(function* () {
    const nowMs = yield* Clock.currentTimeMillis;
    if (cachedToken && cachedToken.expiresAtMs - 120_000 > nowMs) {
      return cachedToken.value;
    }
    const response = yield* postJson<FeishuTokenResponse>(
      `${baseUrl}/open-apis/auth/v3/tenant_access_token/internal`,
      { app_id: config.appId, app_secret: secrets.appSecret },
    );
    if (response.code !== 0 || !response.tenant_access_token) {
      const reason = [
        response.code !== undefined ? `code ${String(response.code)}` : null,
        response.msg ?? null,
      ]
        .filter((part): part is string => part !== null)
        .join(": ");
      return yield* failChannel("auth.token", {
        detail: reason
          ? `飞书鉴权失败（${reason}），请检查 App ID / App Secret 与平台域名（飞书/Lark）。`
          : "App ID / App Secret 鉴权失败，请检查凭证与域名（飞书/Lark）。",
      });
    }
    const ttlMs = Math.max(300, response.expire ?? 7200) * 1_000;
    cachedToken = { value: response.tenant_access_token, expiresAtMs: nowMs + ttlMs };
    return cachedToken.value;
  });

  const apiRequest = Effect.fn("FeishuAdapter.apiRequest")(function* <T>(
    method: "GET" | "POST" | "PATCH",
    apiPath: string,
    body?: unknown,
  ) {
    const token = yield* getTenantToken();
    const baseReq =
      method === "GET"
        ? HttpClientRequest.get(`${baseUrl}${apiPath}`)
        : method === "PATCH"
          ? HttpClientRequest.patch(`${baseUrl}${apiPath}`)
          : HttpClientRequest.post(`${baseUrl}${apiPath}`);
    const reqWithHeaders = baseReq.pipe(
      HttpClientRequest.setHeader("authorization", `Bearer ${token}`),
    );
    const req =
      body === undefined
        ? reqWithHeaders
        : reqWithHeaders.pipe(
            HttpClientRequest.bodyText(encodeJsonUnknown(body), "application/json; charset=utf-8"),
          );
    const res = yield* httpClient
      .execute(req)
      .pipe(Effect.mapError((cause) => failChannel(`api.${method}`, { cause })));
    const parsed = yield* decodeFeishuHttpJson<{
      readonly code?: number;
      readonly msg?: string;
      readonly data?: T;
    }>(res, `api.${method}`);
    if (parsed.code !== 0) {
      const reason = [
        parsed.code !== undefined ? `code ${String(parsed.code)}` : null,
        parsed.msg ?? null,
      ]
        .filter((part): part is string => part !== null)
        .join(": ");
      return yield* failChannel(`api.${method}.code_${parsed.code ?? "unknown"}`, {
        detail: reason ? `飞书 OpenAPI 错误（${reason}）` : `飞书 OpenAPI 调用失败（${apiPath}）`,
      });
    }
    return parsed.data;
  });

  const downloadResource = Effect.fn("FeishuAdapter.downloadResource")(function* (
    messageId: string,
    fileKey: string,
    type: "image" | "file",
  ) {
    const token = yield* getTenantToken().pipe(Effect.orElseSucceed(() => null));
    if (token === null) return null;
    const req = HttpClientRequest.get(
      `${baseUrl}/open-apis/im/v1/messages/${encodeURIComponent(messageId)}/resources/${encodeURIComponent(fileKey)}?type=${type}`,
    ).pipe(HttpClientRequest.setHeader("authorization", `Bearer ${token}`));
    const res = yield* httpClient.execute(req).pipe(Effect.orElseSucceed(() => null));
    if (!res || res.status < 200 || res.status >= 300) return null;
    const buf = yield* res.arrayBuffer.pipe(Effect.orElseSucceed(() => null));
    if (!buf) return null;
    const contentType = res.headers["content-type"];
    const mimeType =
      typeof contentType === "string"
        ? contentType.split(";")[0]?.trim() || "application/octet-stream"
        : "application/octet-stream";
    return { bytes: new Uint8Array(buf), mimeType };
  });

  const fetchQuotedMessageText = Effect.fn("FeishuAdapter.fetchQuotedMessageText")(function* (
    parentId: string,
  ) {
    const data = yield* apiRequest<{
      readonly items?: ReadonlyArray<{
        readonly msg_type?: string;
        readonly body?: { readonly content?: string };
      }>;
    }>("GET", `/open-apis/im/v1/messages/${encodeURIComponent(parentId)}`).pipe(
      Effect.orElseSucceed(() => undefined),
    );
    const item = data?.items?.[0];
    if (!item?.body?.content) return undefined;
    const extracted = extractFeishuMessageText(item.msg_type ?? "text", item.body.content);
    return extracted.text.length > 0 ? extracted.text : undefined;
  });

  const sendCardMessage = Effect.fn("FeishuAdapter.sendCardMessage")(function* (
    target: BotReplyTarget,
    card: Record<string, unknown>,
    options?: { readonly routeToOwnerDm?: boolean },
  ) {
    const content = encodeJsonUnknown(card);
    if (options?.routeToOwnerDm && target.ownerTargetChatId) {
      const data = yield* apiRequest<{ readonly message_id?: string }>(
        "POST",
        `/open-apis/im/v1/messages?receive_id_type=open_id`,
        {
          receive_id: target.ownerTargetChatId,
          msg_type: "interactive",
          content,
        },
      ).pipe(
        Effect.tapError((err) =>
          Effect.logWarning("Feishu sendCardMessage (owner DM) failed", {
            channelId,
            detail: err.detail ?? err.message,
          }),
        ),
        Effect.orElseSucceed(() => undefined),
      );
      return data?.message_id
        ? ({
            messageId: data.message_id,
            chatId: target.ownerTargetChatId,
          } satisfies BotMessageHandle)
        : null;
    }

    const replyToMessageId = target.replyContext.replyToMessageId;
    if (replyToMessageId && target.chatKind === "group") {
      const replied = yield* apiRequest<{ readonly message_id?: string }>(
        "POST",
        `/open-apis/im/v1/messages/${encodeURIComponent(replyToMessageId)}/reply`,
        {
          msg_type: "interactive",
          content,
          reply_in_thread: true,
        },
      ).pipe(
        Effect.tapError((err) =>
          Effect.logWarning("Feishu sendCardMessage (group reply) failed", {
            channelId,
            detail: err.detail ?? err.message,
          }),
        ),
        Effect.orElseSucceed(() => undefined),
      );
      if (replied?.message_id) {
        return { messageId: replied.message_id, chatId: target.chatId } satisfies BotMessageHandle;
      }
    }

    const sent = yield* apiRequest<{ readonly message_id?: string }>(
      "POST",
      `/open-apis/im/v1/messages?receive_id_type=chat_id`,
      {
        receive_id: target.chatId,
        msg_type: "interactive",
        content,
      },
    ).pipe(
      Effect.tapError((err) =>
        Effect.logWarning("Feishu sendCardMessage failed", {
          channelId,
          detail: err.detail ?? err.message,
        }),
      ),
      Effect.orElseSucceed(() => undefined),
    );
    return sent?.message_id
      ? ({ messageId: sent.message_id, chatId: target.chatId } satisfies BotMessageHandle)
      : null;
  });

  const patchCardMessage = Effect.fn("FeishuAdapter.patchCardMessage")(function* (
    messageId: string,
    card: Record<string, unknown>,
  ) {
    return yield* apiRequest<unknown>(
      "PATCH",
      `/open-apis/im/v1/messages/${encodeURIComponent(messageId)}`,
      { content: encodeJsonUnknown(card) },
    ).pipe(
      Effect.tapError((err) =>
        Effect.logWarning("Feishu patchCardMessage failed", {
          channelId,
          messageId,
          detail: err.detail ?? err.message,
        }),
      ),
      Effect.as(true),
      Effect.orElseSucceed(() => false),
    );
  });

  const fetchWsEndpoint = Effect.fn("FeishuAdapter.fetchWsEndpoint")(function* () {
    const res = yield* postJson<FeishuWsEndpointResponse>(
      `${baseUrl}/callback/ws/endpoint`,
      { AppID: config.appId, AppSecret: secrets.appSecret },
      { locale: "zh" },
    );
    if (res.code !== 0 || !res.data?.URL) {
      const reason = [res.code !== undefined ? `code ${String(res.code)}` : null, res.msg ?? null]
        .filter((part): part is string => part !== null)
        .join(": ");
      return yield* failChannel("ws.endpoint", {
        detail: reason
          ? `无法获取飞书长连接节点（${reason}），请在开放平台开启「使用长连接接收事件」。`
          : "无法获取飞书长连接节点，请在开放平台开启「使用长连接接收事件」。",
      });
    }
    return {
      url: res.data.URL,
      pingIntervalSec: Math.max(15, res.data.ClientConfig?.PingInterval ?? 120),
      reconnectIntervalSec: Math.max(5, res.data.ClientConfig?.ReconnectInterval ?? 10),
    };
  });

  const handleDecodedEvent = Effect.fn("FeishuAdapter.handleDecodedEvent")(function* (
    eventPayload: FeishuReceiveEvent,
    callbacks: BotChannelCallbacks,
  ) {
    const eventType = eventPayload.header?.event_type;
    const eventId = eventPayload.header?.event_id ?? null;
    const nowMs = yield* Clock.currentTimeMillis;

    if (eventType === "im.message.receive_v1") {
      const msg = eventPayload.event?.message;
      const sender = eventPayload.event?.sender;
      if (!msg?.chat_id || !msg.message_id) return;
      if (sender?.sender_type === "app") return;

      const senderId = sender?.sender_id?.open_id ?? sender?.sender_id?.user_id ?? "unknown";
      const chatKind = msg.chat_type === "p2p" ? "direct" : "group";
      const mentionedBot =
        chatKind === "direct" || (msg.mentions !== undefined && msg.mentions.length > 0);
      const extracted = extractFeishuMessageText(
        msg.message_type ?? "text",
        msg.content ?? "{}",
        msg.mentions,
      );

      const attachments: Array<BotInboundAttachment> = [];
      for (const imageKey of extracted.imageKeys) {
        const dl = yield* downloadResource(msg.message_id, imageKey, "image");
        if (dl) {
          attachments.push({
            kind: "image",
            name: `${imageKey}.png`,
            mimeType: dl.mimeType,
            bytes: dl.bytes,
          });
        }
      }
      if (extracted.fileKey) {
        const dl = yield* downloadResource(msg.message_id, extracted.fileKey.key, "file");
        if (dl) {
          attachments.push({
            kind: "file",
            name: extracted.fileKey.name,
            mimeType: dl.mimeType,
            bytes: dl.bytes,
          });
        }
      }

      let finalText = extracted.text;
      if (extracted.audioKey && config.enableVoiceTranscription) {
        const dl = yield* downloadResource(msg.message_id, extracted.audioKey, "file");
        if (dl) {
          const transcript = transcribeAudio
            ? yield* transcribeAudio(dl.bytes, dl.mimeType).pipe(Effect.orElseSucceed(() => null))
            : null;
          if (transcript && transcript.trim().length > 0) {
            finalText = `[语音转文字] ${transcript.trim()}`;
          } else {
            attachments.push({
              kind: "audio",
              name: `${extracted.audioKey}.opus`,
              mimeType: dl.mimeType,
              bytes: dl.bytes,
            });
          }
        }
      }

      const quotedText = msg.parent_id ? yield* fetchQuotedMessageText(msg.parent_id) : undefined;
      const conversationKey =
        chatKind === "direct"
          ? `feishu:dm:${senderId}`
          : `feishu:topic:${msg.root_id || msg.message_id}`;
      const createdAtMs = msg.create_time ? Number.parseInt(msg.create_time, 10) : nowMs;

      const inbound: BotInboundMessage = {
        channelId,
        eventId,
        messageId: msg.message_id,
        conversationKey,
        chatKind,
        chatId: msg.chat_id,
        sender: { id: senderId, displayName: null },
        mentionedBot,
        text: finalText,
        ...(quotedText !== undefined ? { quotedText } : {}),
        attachments,
        replyContext: {
          chatId: msg.chat_id,
          replyToMessageId: msg.message_id,
          ...(msg.root_id ? { rootId: msg.root_id } : {}),
        },
        occurredAtMs: Number.isFinite(createdAtMs) ? createdAtMs : nowMs,
      };
      yield* callbacks.onMessage(inbound);
      return;
    }

    if (eventType === "card.action.trigger") {
      const value = eventPayload.event?.action?.value;
      const actorId =
        eventPayload.event?.operator?.open_id ?? eventPayload.event?.operator?.user_id ?? "unknown";
      if (!value || typeof value !== "object") return;
      const actionKind = value.t3_action;
      const occurredAtMs = eventPayload.header?.create_time
        ? Number.parseInt(eventPayload.header.create_time, 10)
        : nowMs;

      if (
        actionKind === "approval" &&
        typeof value.threadId === "string" &&
        typeof value.requestId === "string" &&
        typeof value.decision === "string"
      ) {
        const action: BotInboundAction = {
          channelId,
          eventId,
          actorId,
          actorName: null,
          occurredAtMs: Number.isFinite(occurredAtMs) ? occurredAtMs : nowMs,
          payload: {
            kind: "approval",
            threadId: ThreadId.make(value.threadId),
            requestId: RuntimeRequestId.make(value.requestId),
            decision: value.decision as ProviderApprovalDecision,
          },
        };
        yield* callbacks.onAction(action);
      } else if (
        actionKind === "escalation" &&
        typeof value.escalationId === "string" &&
        (value.decision === "approve" || value.decision === "reject")
      ) {
        const action: BotInboundAction = {
          channelId,
          eventId,
          actorId,
          actorName: null,
          occurredAtMs: Number.isFinite(occurredAtMs) ? occurredAtMs : nowMs,
          payload: {
            kind: "escalation",
            escalationId: BotEscalationId.make(value.escalationId),
            decision: value.decision,
          },
        };
        yield* callbacks.onAction(action);
      }
    }
  });

  const runLongConnectionOnce = Effect.fn("FeishuAdapter.runLongConnectionOnce")(function* (
    callbacks: BotChannelCallbacks,
    scope: Scope.Scope,
  ) {
    yield* callbacks.onStatusChange({ state: "connecting", lastError: null });
    // Verify OpenAPI REST token before marking connected: Feishu's WS endpoint does not enforce
    // app IP allowlists, so checking tenant_access_token here avoids a false-positive "connected" state.
    yield* getTenantToken();
    const endpoint = yield* fetchWsEndpoint();
    const parsedUrl = new URL(endpoint.url);
    const serviceId = Number.parseInt(parsedUrl.searchParams.get("service_id") ?? "0", 10) || 0;
    const assembler = new FeishuFrameAssembler();
    const services = yield* Effect.context<never>();
    const runFork = Effect.runForkWith(services);

    yield* Effect.callback<void, BotChannelRuntimeError>((resume) => {
      const ws = new WebSocket(endpoint.url, "pbbp2");
      ws.binaryType = "arraybuffer";
      let pingFiber: Fiber.Fiber<unknown, never> | null = null;
      let closed = false;

      const finish = (stage?: string) => {
        if (closed) return;
        closed = true;
        if (pingFiber !== null) {
          runFork(Fiber.interrupt(pingFiber).pipe(Effect.ignore));
          pingFiber = null;
        }
        try {
          ws.close();
        } catch {}
        resume(stage ? Effect.fail(failChannel(stage)) : Effect.void);
      };

      ws.addEventListener("open", () => {
        runFork(callbacks.onStatusChange({ state: "connected", lastError: null }));
        const sendPing = Effect.sync(() => {
          if (ws.readyState !== WebSocket.OPEN) return;
          const pingBytes = encodeFeishuFrame({
            seqId: seqCounter++,
            logId: 0n,
            service: serviceId,
            method: FEISHU_FRAME_METHOD_CONTROL,
            headers: [{ key: "type", value: "ping" }],
            payloadEncoding: "",
            payloadType: "",
            payload: new Uint8Array(),
          });
          ws.send(pingBytes);
        });
        pingFiber = runFork(
          Effect.repeat(sendPing, Schedule.spaced(Duration.seconds(endpoint.pingIntervalSec))),
        );
      });

      ws.addEventListener("message", (ev) => {
        if (!(ev.data instanceof ArrayBuffer)) return;
        const dataBytes = new Uint8Array(ev.data);
        runFork(
          Effect.gen(function* () {
            const startMs = yield* Clock.currentTimeMillis;
            const frame = yield* Effect.try({
              try: () => decodeFeishuFrame(dataBytes),
              catch: (cause) => failChannel("ws.decode", { cause }),
            }).pipe(Effect.orElseSucceed(() => null));
            if (frame === null || frame.method === FEISHU_FRAME_METHOD_CONTROL) return;
            if (frame.method !== FEISHU_FRAME_METHOD_DATA) return;

            const assembled = assembler.push(frame, startMs);
            const typeHeader = getFeishuHeader(frame, "type");
            const ackBody =
              typeHeader === "card"
                ? encodeJsonUnknown({
                    code: 200,
                    data: btoa(encodeJsonUnknown({ toast: { type: "info", content: "处理中…" } })),
                  })
                : encodeJsonUnknown({ code: 200 });
            const endMs = yield* Clock.currentTimeMillis;
            const ackBytes = encodeFeishuFrame({
              ...frame,
              headers: [
                ...frame.headers,
                { key: "biz_rt", value: String(Math.max(0, endMs - startMs)) },
              ],
              payload: textEncoder.encode(ackBody),
            });
            if (ws.readyState === WebSocket.OPEN) {
              ws.send(ackBytes);
            }

            if (assembled !== null) {
              const parsed = tryParseJsonRecord(textDecoder.decode(assembled));
              if (parsed !== null) {
                yield* Effect.forkIn(scope)(
                  handleDecodedEvent(parsed as FeishuReceiveEvent, callbacks).pipe(
                    Effect.catchCause((cause) =>
                      Effect.logWarning("Feishu event processing failed", { channelId, cause }),
                    ),
                  ),
                );
              }
            }
          }),
        );
      });

      ws.addEventListener("error", () => finish("ws.error"));
      ws.addEventListener("close", () => finish("ws.closed"));

      return Effect.sync(() => {
        if (!closed) {
          closed = true;
          if (pingFiber !== null) {
            runFork(Fiber.interrupt(pingFiber).pipe(Effect.ignore));
            pingFiber = null;
          }
          try {
            ws.close();
          } catch {}
        }
      });
    });
  });

  const start: BotChannelAdapter["start"] = Effect.fn("FeishuAdapter.start")(function* (callbacks) {
    if (config.connectionMode !== "long_connection") {
      yield* callbacks.onStatusChange({ state: "connected", lastError: null });
      return;
    }
    const scope = yield* Effect.scope;
    let attempt = 0;
    while (true) {
      const exit = yield* Effect.exit(runLongConnectionOnce(callbacks, scope));
      if (exit._tag === "Success") {
        attempt = 0;
      } else {
        attempt += 1;
        const { stage, detail } = extractRuntimeErrorDetail(exit.cause);
        const isConfigOrAuthError =
          stage === "auth.risk_control" || stage === "auth.token" || stage === "ws.endpoint";
        const backoffMs = isConfigOrAuthError
          ? Math.min(60_000, 15_000 * Math.min(attempt, 4))
          : Math.min(60_000, 2_000 * Math.pow(2, Math.min(attempt, 5)));
        yield* callbacks.onStatusChange({
          state: isConfigOrAuthError ? "error" : "reconnecting",
          lastError: isConfigOrAuthError
            ? (detail ?? "飞书 OpenAPI 鉴权失败，请检查凭证或 IP 白名单。")
            : detail
              ? `${detail}（${Math.round(backoffMs / 1000)}s 后重连）`
              : `长连接断开，${Math.round(backoffMs / 1000)}s 后重连`,
        });
        yield* Effect.sleep(Duration.millis(backoffMs));
      }
    }
  });

  const testConnection: BotChannelAdapter["testConnection"] = Effect.fn(
    "FeishuAdapter.testConnection",
  )(function* () {
    const tokenExit = yield* Effect.exit(getTenantToken());
    if (tokenExit._tag === "Failure") {
      const { detail } = extractRuntimeErrorDetail(tokenExit.cause);
      return {
        ok: false,
        detail: detail ?? "App ID / App Secret 鉴权失败，请检查凭证与域名（飞书/Lark）。",
      };
    }
    if (config.connectionMode === "long_connection") {
      const wsExit = yield* Effect.exit(fetchWsEndpoint());
      if (wsExit._tag === "Failure") {
        const { detail } = extractRuntimeErrorDetail(wsExit.cause);
        return {
          ok: false,
          detail:
            detail ??
            "凭证有效，但无法获取飞书长连接节点；请在开放平台开启「使用长连接接收事件」。",
        };
      }
      return { ok: true, detail: "凭证有效，OpenAPI 与飞书长连接节点均可达。" };
    }
    return { ok: true, detail: "飞书凭证验证通过（Webhook 模式）。" };
  });

  const sendText: BotChannelAdapter["sendText"] = Effect.fn("FeishuAdapter.sendText")(
    function* (target, text) {
      const data = yield* apiRequest<{ readonly message_id?: string }>(
        "POST",
        `/open-apis/im/v1/messages?receive_id_type=chat_id`,
        {
          receive_id: target.chatId,
          msg_type: "text",
          content: encodeJsonUnknown({ text }),
        },
      ).pipe(
        Effect.tapError((err) =>
          Effect.logWarning("Feishu sendText failed", {
            channelId,
            detail: err.detail ?? err.message,
          }),
        ),
        Effect.orElseSucceed(() => undefined),
      );
      return data?.message_id
        ? ({ messageId: data.message_id, chatId: target.chatId } satisfies BotMessageHandle)
        : null;
    },
  );

  const startTurn: BotChannelAdapter["startTurn"] = (target, initialLabel = "思考中…") =>
    sendCardMessage(target, buildFeishuThinkingCard(initialLabel));

  const updateProgress: BotChannelAdapter["updateProgress"] = Effect.fn(
    "FeishuAdapter.updateProgress",
  )(function* (_target, handle, snapshot) {
    yield* patchCardMessage(handle.messageId, buildFeishuProgressCard(snapshot));
  });

  const finishTurn: BotChannelAdapter["finishTurn"] = Effect.fn("FeishuAdapter.finishTurn")(
    function* (target, handle, result: BotFinalResult) {
      const { card } = buildFeishuFinalCard(result);
      if (handle) {
        const patched = yield* patchCardMessage(handle.messageId, card);
        if (patched) return;
      }
      yield* sendCardMessage(target, card).pipe(Effect.ignore);
    },
  );

  const sendApprovalPrompt: BotChannelAdapter["sendApprovalPrompt"] = (
    target,
    prompt: BotApprovalPrompt,
    options,
  ) => sendCardMessage(target, buildFeishuApprovalCard(prompt), options);

  const resolveApprovalPrompt: BotChannelAdapter["resolveApprovalPrompt"] = Effect.fn(
    "FeishuAdapter.resolveApprovalPrompt",
  )(function* (_target, handle, summary) {
    yield* patchCardMessage(handle.messageId, buildFeishuResolvedCard(summary));
  });

  const sendEscalationPrompt: BotChannelAdapter["sendEscalationPrompt"] = (
    target,
    prompt: BotEscalationPrompt,
    options,
  ) => sendCardMessage(target, buildFeishuEscalationCard(prompt), options);

  const fetchRecentContext: NonNullable<BotChannelAdapter["fetchRecentContext"]> = Effect.fn(
    "FeishuAdapter.fetchRecentContext",
  )(function* (target, limit) {
    const data = yield* apiRequest<{
      readonly items?: ReadonlyArray<{
        readonly msg_type?: string;
        readonly sender?: { readonly id?: string; readonly sender_type?: string };
        readonly body?: { readonly content?: string };
      }>;
    }>(
      "GET",
      `/open-apis/im/v1/messages?container_id_type=chat&container_id=${encodeURIComponent(target.chatId)}&sort_type=ByCreateTimeDesc&page_size=${Math.min(50, Math.max(1, limit))}`,
    ).pipe(Effect.orElseSucceed(() => undefined));

    const items = data?.items ?? [];
    const entries: Array<BotContextEntry> = [];
    for (const item of [...items].reverse()) {
      if (!item.body?.content) continue;
      const extracted = extractFeishuMessageText(item.msg_type ?? "text", item.body.content);
      if (!extracted.text) continue;
      entries.push({
        senderName: item.sender?.sender_type === "app" ? "Bot" : (item.sender?.id ?? "user"),
        text: extracted.text.slice(0, 500),
      });
    }
    return entries;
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
    fetchRecentContext,
  };
}
