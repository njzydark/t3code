import type {
  BotApprovalPrompt,
  BotEscalationPrompt,
  BotFinalResult,
  BotProgressSnapshot,
} from "../../ChannelAdapter.ts";

const MAX_CARD_MARKDOWN_CHARS = 8_000;

function formatDurationCompact(ms: number | undefined): string {
  if (ms === undefined || !Number.isFinite(ms)) return "";
  if (ms < 1_000) return `${Math.round(ms)}ms`;
  const seconds = ms / 1_000;
  if (seconds < 60) return `${seconds.toFixed(1)}s`;
  const minutes = Math.floor(seconds / 60);
  const rem = Math.round(seconds % 60);
  return `${minutes}m ${rem}s`;
}

export function buildFeishuThinkingCard(label: string): Record<string, unknown> {
  return {
    config: { wide_screen_mode: true },
    header: {
      template: "blue",
      title: { tag: "plain_text", content: `🤖 ${label}` },
    },
    elements: [
      {
        tag: "markdown",
        content: "正在处理你的请求，请稍候…",
      },
    ],
  };
}

export function buildFeishuProgressCard(snapshot: BotProgressSnapshot): Record<string, unknown> {
  const elements: Array<Record<string, unknown>> = [];
  if (snapshot.recentTools.length > 0) {
    const lines = snapshot.recentTools.map((tool) => {
      const icon = tool.status === "completed" ? "✓" : tool.status === "failed" ? "✗" : "⟳";
      return `${icon} ${tool.label}`;
    });
    elements.push({
      tag: "note",
      elements: [{ tag: "plain_text", content: lines.join("\n") }],
    });
  }
  const preview =
    snapshot.previewText.trim().length > 0
      ? snapshot.previewText.slice(-3_500)
      : "正在分析上下文与执行工具…";
  elements.push({
    tag: "markdown",
    content: preview,
  });
  return {
    config: { wide_screen_mode: true },
    header: {
      template: "blue",
      title: { tag: "plain_text", content: `🤖 ${snapshot.statusLabel}` },
    },
    elements,
  };
}

export function buildFeishuFinalCard(result: BotFinalResult): {
  readonly card: Record<string, unknown>;
  readonly truncated: boolean;
} {
  const isOk = result.status === "completed";
  const rawBody =
    result.text.trim().length > 0
      ? result.text.trim()
      : (result.errorDetail ?? (isOk ? "（已完成）" : `任务结束：${result.status}`));
  const truncated = rawBody.length > MAX_CARD_MARKDOWN_CHARS;
  const body = truncated
    ? `${rawBody.slice(0, MAX_CARD_MARKDOWN_CHARS)}\n\n…（内容较长已截断，完整结果请查看 T3 Code Thread \`${result.threadId}\`）`
    : rawBody;

  const metaParts: string[] = [];
  if (result.modelLabel) metaParts.push(result.modelLabel);
  const dur = formatDurationCompact(result.durationMs);
  if (dur) metaParts.push(dur);

  const elements: Array<Record<string, unknown>> = [
    {
      tag: "markdown",
      content: body,
    },
    ...(metaParts.length > 0
      ? [
          {
            tag: "note",
            elements: [{ tag: "plain_text", content: metaParts.join(" · ") }],
          },
        ]
      : []),
  ];

  return {
    truncated,
    card: {
      config: { wide_screen_mode: true },
      header: {
        template: isOk ? "green" : result.status === "failed" ? "red" : "orange",
        title: {
          tag: "plain_text",
          content: isOk ? "✅ 已完成" : result.status === "failed" ? "❌ 执行失败" : "⚠️ 已中断",
        },
      },
      elements,
    },
  };
}

export function buildFeishuApprovalCard(prompt: BotApprovalPrompt): Record<string, unknown> {
  const elements: Array<Record<string, unknown>> = [];
  if (prompt.sourceLabel) {
    elements.push({
      tag: "note",
      elements: [{ tag: "plain_text", content: prompt.sourceLabel }],
    });
  }
  elements.push({
    tag: "markdown",
    content: prompt.detail.slice(0, 2_000),
  });
  if (prompt.kind === "approval") {
    elements.push({
      tag: "action",
      actions: [
        {
          tag: "button",
          type: "primary",
          text: { tag: "plain_text", content: "批准本次" },
          value: {
            t3_action: "approval",
            threadId: prompt.threadId,
            requestId: prompt.requestId,
            decision: "accept",
          },
        },
        {
          tag: "button",
          type: "danger",
          text: { tag: "plain_text", content: "拒绝" },
          value: {
            t3_action: "approval",
            threadId: prompt.threadId,
            requestId: prompt.requestId,
            decision: "decline",
          },
        },
      ],
    });
  } else {
    elements.push({
      tag: "note",
      elements: [{ tag: "plain_text", content: "请在 T3 Code 移动端或桌面端回答此提问。" }],
    });
  }
  return {
    config: { wide_screen_mode: true },
    header: {
      template: "orange",
      title: { tag: "plain_text", content: `🔐 ${prompt.title}` },
    },
    elements,
  };
}

export function buildFeishuResolvedCard(summary: string): Record<string, unknown> {
  return {
    config: { wide_screen_mode: true },
    header: {
      template: "grey",
      title: { tag: "plain_text", content: "✓ 审批已处理" },
    },
    elements: [
      {
        tag: "markdown",
        content: summary,
      },
    ],
  };
}

export function buildFeishuEscalationCard(prompt: BotEscalationPrompt): Record<string, unknown> {
  return {
    config: { wide_screen_mode: true },
    header: {
      template: "orange",
      title: { tag: "plain_text", content: "⚡ 申请授权启动独立工作任务" },
    },
    elements: [
      {
        tag: "markdown",
        content: [
          `**目标项目**：${prompt.targetProjectLabel}`,
          `**申请模式**：\`${prompt.requestedRuntimeMode}\``,
          `**任务摘要**：${prompt.summary}`,
        ].join("\n"),
      },
      {
        tag: "action",
        actions: [
          {
            tag: "button",
            type: "primary",
            text: { tag: "plain_text", content: "批准执行" },
            value: {
              t3_action: "escalation",
              escalationId: prompt.escalationId,
              decision: "approve",
            },
          },
          {
            tag: "button",
            type: "danger",
            text: { tag: "plain_text", content: "拒绝" },
            value: {
              t3_action: "escalation",
              escalationId: prompt.escalationId,
              decision: "reject",
            },
          },
        ],
      },
    ],
  };
}
