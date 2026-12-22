import { describe, expect, it } from "vite-plus/test";

import { ComposerContextId, GuestMessageId } from "@t3tools/contracts";

import { resolveUserMessageFileCards, resolveUserMessagePresentation } from "./userMessage.ts";

describe("resolveUserMessageFileCards", () => {
  const file = {
    type: "file" as const,
    id: "report",
    name: "report.pdf",
    mimeType: "application/pdf",
    sizeBytes: 1024,
  };
  const record = {
    ...file,
    version: 1 as const,
    kind: "file" as const,
    contextId: ComposerContextId.make("report"),
    label: file.name,
    attachmentId: file.id,
  };
  const context = { version: 1 as const, records: [record] };
  const reference = "[report.pdf](t3-context://v1/file/report)";

  it("shows file cards for bare attachments and bound file references", () => {
    for (const text of ["", " \n", reference]) {
      expect(resolveUserMessageFileCards({ text, attachments: [file], context })).toEqual([file]);
    }
    expect(
      resolveUserMessageFileCards({
        text: `${reference}\n${reference}`,
        attachments: [file],
        context,
      }),
    ).toEqual([file]);
  });

  it("keeps words and unavailable or non-file references in the bubble", () => {
    for (const text of [
      `read ${reference}`,
      "[missing.pdf](t3-context://v1/file/missing)",
      "[report.pdf](t3-context://v1/mention/report)",
    ]) {
      expect(resolveUserMessageFileCards({ text, attachments: [file], context })).toBeNull();
    }
    expect(resolveUserMessageFileCards({ text: reference, attachments: [file] })).toBeNull();
    expect(
      resolveUserMessageFileCards({
        text: reference,
        attachments: [file],
        context: {
          version: 1,
          records: [
            {
              version: 1,
              kind: "file",
              contextId: record.contextId,
              label: file.name,
              payload: {},
            },
          ],
        },
      }),
    ).toBeNull();
    expect(
      resolveUserMessageFileCards({
        text: reference,
        attachments: [{ ...file, id: "other" }],
        context,
      }),
    ).toBeNull();
  });
});

describe("resolveUserMessagePresentation", () => {
  it("shows a guest's own words and name, not the attributed text the agent reads", () => {
    expect(
      resolveUserMessagePresentation({
        role: "user",
        createdBy: "user",
        text: "Message from guest Sam, sent by the owner:\n\nWhy?",
        context: {
          guest: {
            guestMessageId: GuestMessageId.make("guest-message:one"),
            name: "Sam",
            text: "Why?",
          },
        },
      }),
    ).toEqual({ text: "Why?", attribution: "guest", scheduledTaskId: undefined, guestName: "Sam" });
  });

  it("strips Bot channel sender envelopes and exposes channelOrigin", () => {
    expect(
      resolveUserMessagePresentation({
        role: "user",
        createdBy: "user",
        creationSource: "server",
        text: "[bot_instructions]\nBe concise.\n[/bot_instructions]\n\n[channel_sender: ou_123 | id: ou_123 | channel: feishu:direct | trust: owner]\n\n[quoted_message]\nPrev\n[/quoted_message]\n\nhello",
      }),
    ).toEqual({
      text: "hello",
      attribution: null,
      scheduledTaskId: undefined,
      channelOrigin: {
        channelKind: "feishu",
        chatKind: "direct",
        senderName: "ou_123",
        trust: "owner",
      },
    });
  });

  it("strips Bot collaboration envelopes and exposes bot channelOrigin", () => {
    expect(
      resolveUserMessagePresentation({
        role: "user",
        createdBy: "agent",
        creationSource: "mcp",
        text: "[bot_instructions]\nFocus on security.\n[/bot_instructions]\n\n[bot_collaboration | from: Oncall Assistant | kind: handoff | trust: owner | hop: 1/3]\n\nAudit the OAuth callback handler",
      }),
    ).toEqual({
      text: "Audit the OAuth callback handler",
      attribution: null,
      scheduledTaskId: undefined,
      channelOrigin: {
        channelKind: "bot",
        chatKind: "handoff",
        senderName: "Oncall Assistant",
        trust: "owner",
      },
    });

    expect(
      resolveUserMessagePresentation({
        role: "user",
        createdBy: "agent",
        creationSource: "mcp",
        text: "[bot_collaboration | from: DataAgent Oncall (M4 Mac Studio) | kind: question | trust: guest | hop: 1/3 | chain: env:studio:bot:oncall]\n\nCheck PR status on work MacBook",
      }),
    ).toEqual({
      text: "Check PR status on work MacBook",
      attribution: null,
      scheduledTaskId: undefined,
      channelOrigin: {
        channelKind: "bot",
        chatKind: "question",
        senderName: "DataAgent Oncall (M4 Mac Studio)",
        trust: "guest",
      },
    });
  });

  it("strips mentioned_bots and bot_room envelopes cleanly", () => {
    expect(
      resolveUserMessagePresentation({
        role: "user",
        createdBy: "user",
        creationSource: "server",
        text: "[mentioned_bots: Security Bot (bot:sec) — collaborate with them via t3_bot_ask]\n\n[channel_sender: Alice | id: 42 | channel: telegram:direct | trust: owner]\n\nAsk @Security Bot to review",
      }),
    ).toEqual({
      text: "Ask @Security Bot to review",
      attribution: null,
      scheduledTaskId: undefined,
      channelOrigin: {
        channelKind: "telegram",
        chatKind: "direct",
        senderName: "Alice",
        trust: "owner",
      },
    });

    expect(
      resolveUserMessagePresentation({
        role: "user",
        createdBy: "user",
        creationSource: "server",
        text: "[bot_room | room: Incident War Room | members: @Oncall, @Reviewer | hop: 0/2]\n\n[room_rules]\nCoordinate.\n[/room_rules]\n\n[room_transcript]\n- You: Hi\n[/room_transcript]\n\nUser: Check error spike",
      }),
    ).toEqual({
      text: "User: Check error spike",
      attribution: null,
      scheduledTaskId: undefined,
      channelOrigin: {
        channelKind: "room",
        chatKind: "group",
        senderName: "Incident War Room",
        trust: "owner",
      },
    });
    expect(
      resolveUserMessagePresentation({
        role: "user",
        createdBy: "agent",
        creationSource: "server",
        text: "[Bot collaboration completed] (From Oncall Assistant):\n\nI am Oncall Assistant.",
      }),
    ).toEqual({
      text: "I am Oncall Assistant.",
      attribution: "agent",
      scheduledTaskId: undefined,
    });

    expect(
      resolveUserMessagePresentation({
        role: "user",
        createdBy: "user",
        text: '@"Oncall Assistant" who are you?',
      }),
    ).toEqual({
      text: "@Oncall Assistant who are you?",
      attribution: null,
      scheduledTaskId: undefined,
    });
  });
});
