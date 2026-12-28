# whatsapp-mcp

Ask Claude about your own WhatsApp chats: who is waiting for a reply, what you missed in a group, where that PDF went.

This is a local, **read-only** [MCP](https://modelcontextprotocol.io) server for WhatsApp Desktop on a Mac. It cannot send messages, it works from a short-lived copy of the database, and you can list chats it must never show.

![Demo: four questions, the tool each one uses, and what the server returns. The last asks for an excluded chat and gets nothing.](docs/demo.gif)

The demo is real server output on invented chats. Run it yourself with `npm install && npm run demo`. It needs neither WhatsApp nor a Mac.

> Unofficial: not affiliated with or endorsed by WhatsApp or Meta. It relies on WhatsApp's undocumented database layout, which can change with any update. Use it only with your own account.

## What you can ask

| Ask Claude | Tool it uses |
|---|---|
| "Who is waiting for a reply from me?" | `awaiting_reply` |
| "Catch me up on the football group since Friday" | `summarize_chat` |
| "Did anyone tag me this week?" | `find_mentions` |
| "Find the rent agreement Dev sent and tell me the notice period" | `find_media`, `open_file` |
| "What links did people share with me this week?" | `shared_inbox` |

There are 13 tools. The others list chats, read one chat, search messages, and show unread and starred messages, calls and statistics. See the [reference](docs/reference.md) for all of them.

## How it works

```mermaid
flowchart TB
  subgraph mac["Your Mac"]
    A[("WhatsApp Desktop<br/>database")] -->|"copy, never open"| B[("Private copy<br/>deleted after 2 min")]
    B -->|"open read-only"| C["whatsapp-mcp<br/>drops excluded chats"]
    C <-->|"stdio, no network"| D["Claude app<br/>or Claude Code"]
  end
  D <-->|"your question and<br/>the tool's answer"| E["Anthropic"]
```

- **Copy, then read.** WhatsApp may be writing to its database at any moment, so the server never opens the original. It copies the files, retries if they changed halfway, checks the copy is intact, and opens it read-only. The code refuses any path inside WhatsApp's own folder.
- **One gate for exclusions.** Every tool gets its chats from the same function, so an excluded chat cannot slip through one of them.
- **Undocumented data.** Calls, polls, reactions and business messages are stored as binary protobuf with no published schema. A small decoder reads them, and anything it cannot read falls back to a plain label.
- **Messages are data.** Other people write them, so the server tells Claude never to treat them as instructions.

## Privacy and safety

- The server copies the three `ChatStorage.sqlite` files to a private temp folder and opens only that copy, read-only. It reads contact names, phone numbers and business names from copies of `ContactsV2.sqlite`, `LID.sqlite` and `Biz/Biz.sqlite` in the same way, and deletes those copies straight away. `src/db.ts` refuses any path inside the WhatsApp folder.
- `open_file` copies only the file you ask for, from WhatsApp's `Message/Media` folder and nowhere else, and deletes the copy after reading it. Files it cannot show (such as videos) stay as a private copy until the server exits.
- The copy is deleted when it is older than `snapshotTtlSeconds` (2 minutes by default) or the server exits, and the next question takes a new one. If the server is killed, the next start deletes the leftover copy, in either of the temp folders macOS may use.
- The server itself makes no network calls and cannot send messages. Logs contain only status and error names.
- **Whatever a tool returns becomes part of your conversation with Claude, so it is sent to Anthropic.** That includes the contents of files you open and the phone numbers of group members who have no name. Exclude any chat you do not want read.

## Setup

Needs macOS, WhatsApp Desktop, and Node 22 or later (tested with 26.13.0).

```bash
npm install
```

```bash
npm run build
```

```bash
cp config.example.json config.json
```

Then set `timezone` in `config.json`. That file is ignored by Git, because it can name private chats.

### macOS permission

The app that launches the server needs Full Disk Access: System Settings > Privacy & Security > Full Disk Access. Quit and reopen the app after changing it.

- Claude Code in a terminal: allow the terminal app.
- Claude desktop app: allow **Claude**. For Claude Code sessions inside the app, you may also need the `claude.app` helper inside `~/Library/Application Support/Claude/`.

If macOS still blocks it, allow the `node` program itself (`which node` shows where it is). You need to do that again after changing Node version.

Full Disk Access also covers other protected data, such as Mail and Messages.

### Claude Code

Run this from the project folder:

```bash
claude mcp add whatsapp --scope user -- node "$PWD/dist/index.js"
```

### Claude Desktop

Add this to `~/Library/Application Support/Claude/claude_desktop_config.json`, merging it with any `mcpServers` already there, then restart Claude:

```json
{
  "mcpServers": {
    "whatsapp": {
      "command": "/full/path/to/node",
      "args": ["/full/path/to/whatsapp-mcp/dist/index.js"]
    }
  }
}
```

Run `which node` for the first path. Desktop apps usually do not see a Node installed with nvm, so use the full path. After changing Node version, update the path and run `npm rebuild better-sqlite3`.

## Excluding chats

Add the full chat name (any case), the number as shown, either JID (phone or `@lid`), or the part of the JID before `@` to `excludedChats` in `config.json`, then restart the server:

```json
"excludedChats": ["Family", "910000000000@s.whatsapp.net"]
```

- Excluded chats do not appear in any tool.
- A name excludes every chat with that exact name, and stops matching if the chat is renamed. A JID is safer. `list_recent_chats` shows JIDs.
- Excluding a person hides your one-to-one chat with them, not their messages in groups.

## Limits

- Only messages synced to WhatsApp Desktop on this Mac are available, and only as fresh as the last time it was open.
- `open_file` needs the file to be downloaded in WhatsApp already, and cannot show videos, audio, spreadsheets or presentations.
- A WhatsApp update can break parts of this.

The [full list](docs/reference.md#known-limits) is in the reference.

## Removing it

```bash
claude mcp remove whatsapp --scope user
```

Then remove the `whatsapp` entry from `claude_desktop_config.json` if you added it, turn off Full Disk Access if nothing else needs it, and delete this folder.

## Licence

[MIT](LICENSE)
