# T3 Bot & Omnichannel Assistants

T3 Bot lets you run persistent personal assistants inside T3 Code—with their own identity, long-term memory, and workspace—that you can chat with from the desktop/web/mobile app as well as **Feishu / Lark** and **Telegram**.

Bots can answer questions directly, dispatch coding tasks into any of your T3 Code projects (including [Linked Environments](./remote-access.md)), collaborate with each other via `@BotName`, and work together inside **Multi-Bot Group Rooms**.

## Getting started

1. Switch the sidebar workspace mode from **T3 Code** to **T3 Bot** using the top-left workspace menu, pressing `⌘⌥M` / `Ctrl+Alt+M` (customizable in **Settings → Keybindings**), or opening **Settings → Bots & channels**.
2. Click **Create bot** (or **+** in the Bot sidebar), pick a name, Winkfold avatar style, default model/provider, and maximum permission mode.
3. Start chatting immediately in the app. Every bot gets its own isolated workspace folder containing editable Markdown files (loaded automatically across providers):
   - `SOUL.md` & `IDENTITY.md` — personality and role instructions.
   - `MEMORY.md` — persistent notes (`## Notes`), recent dispatched task summaries, and previous session highlights (older entries automatically roll into `topics/memory-archive.md` when `MEMORY.md` grows past 12 KB).
   - `PREFERENCES.md` — user preferences learned or edited over time.
   - `topics/<slug>.md` — optional topic-specific memory files managed by you or the bot (`t3_bot_memory_read` / `t3_bot_memory_write`).

## Home Chat vs. Side Chats

- **Home Chat**: Each bot's default main conversation. When you connect a direct-message channel (Feishu DM or Telegram DM), it binds to the bot's Home Chat so your IM and T3 Bot app stay in one continuous conversation.
- **Side Chats**: Click **+ New topic** in the right-hand Bot details card to open an independent topic thread in the same bot workspace. Side Chats share the bot's `SOUL.md` and `MEMORY.md`, but never hijack or mix with your IM Home Chat.

## Connecting channels

Open **Settings → Bots & channels** and click **Add channel**.

### Feishu / Lark (Long Connection)

No public webhook URL or port forwarding is required.

1. Create a self-built app in the Feishu / Lark Open Platform and enable the **Bot** capability.
2. Under **Events & Callbacks**, choose **Receive events through persistent connection (Long Connection)** and subscribe to `im.message.receive_v1` (plus interactive card callbacks if you want in-chat approval buttons).
3. Grant message read/send permissions and publish a version of the app.
4. Enter the **App ID** and **App Secret** in T3 Code, choose **Feishu (China)** or **Lark (International)**, and click **Test connection**.
5. Send a message to the bot in Feishu to trigger a 6-digit pairing code, then approve it in **Settings → Bots & channels → Pending approvals**.

> **Enterprise Feishu note:** If long connection connects but `Test connection` fails with HTTP 403 (`Risk control blocked`), your company's Feishu tenant enforces Lark Security Control (LSC) on OpenAPI egress IPs even when the app's own IP allowlist is empty. Connect through your corporate network/VPN, ask your Feishu admin to allowlist your host IP, or use a personal Feishu team for local development.

### Telegram (Long Polling)

No public webhook URL is required.

1. Create a bot via `@BotFather` and copy the bot token.
2. Add a **Telegram** channel in **Settings → Bots & channels**, paste the token (optionally set a custom Bot API base URL if using a proxy), and click **Test connection**.
3. Message your Telegram bot and approve the pairing request in T3 Code.

## IM slash commands

Inside Feishu or Telegram, bots handle these commands immediately without spending model tokens:

| Command                        | Who    | What it does                                                                                                                 |
| ------------------------------ | ------ | ---------------------------------------------------------------------------------------------------------------------------- |
| `/help`                        | Anyone | Show available commands.                                                                                                     |
| `/new`                         | Anyone | Save highlights to `MEMORY.md` and rotate this IM chat to a fresh thread (in-flight dispatched tasks follow the new thread). |
| `/status`                      | Anyone | Show bot model, permission ceiling, current thread, turn count, and running dispatched tasks.                                |
| `/stop`                        | Anyone | Interrupt the currently running turn.                                                                                        |
| `/remember <note>`             | Owner  | Append a permanent note to `MEMORY.md` (`## Notes`).                                                                         |
| `/project [name]`              | Owner  | List projects or set the default project override for this IM session.                                                       |
| `/model [name]`                | Owner  | List available models or switch the model for this IM session.                                                               |
| `/mode <approval\|auto\|full>` | Owner  | Adjust permission mode within the bot and chat ceiling.                                                                      |
| `/env`                         | Anyone | Show current environment and Linked Environments status.                                                                     |

## Multi-bot collaboration & Group Rooms

- **`@BotName` anywhere**: In any bot chat or ordinary T3 Code thread, type `@` to mention another enabled bot. The active agent can discover peers (`t3_bot_list`) and ask or hand off work (`t3_bot_ask`) with automatic cycle prevention and permission-mode narrowing.
- **Group Rooms**: Once you have at least 2 bots, click **+ → New group** in the Bot sidebar (or **New group** on mobile) to create a shared room with optional group rules (`Group soul`) and a default responder.
  - Mention one or more bots (`@BotA @BotB`) to run them in parallel, or send a message without mentions to address the default responder.
  - Each bot keeps one persistent thread per group room across turns so it retains full tool history and prompt cache while receiving only new group messages since its last turn.
  - Bots can hand off to another `@Mentioned` room member automatically up to the room's configured max relay hops.
  - On mobile, both 1v1 Bot chats and Group Rooms show centered live avatars/status in the header, with associated tasks, conversations, workspace files, schedules, and settings tucked into the top-right **⋯** details sheet.

## Scheduled tasks with bots

If you create a [scheduled task](./project-settings.md) targeting a bot's workspace project, each completed run automatically appends a summary to the bot's `MEMORY.md` and mirrors the report to the bot's connected direct IM Home Chat. You can toggle or run a bot's schedules in place from its details panel; disabling a bot pauses its scheduled tasks automatically, and deleting a bot removes them cleanly.
