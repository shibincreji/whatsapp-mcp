# whatsapp-mcp

A local, read-only [MCP](https://modelcontextprotocol.io) server that lets Claude read your WhatsApp Desktop chats on a Mac. It works from a short-lived copy of the database, cannot send messages, and has a list of chats it must never show.

This is an unofficial project, not affiliated with or endorsed by WhatsApp or Meta. It relies on WhatsApp's undocumented database layout, which can change with any update. Use it only with your own account.

## How it works

```mermaid
flowchart LR
  A[WhatsApp Desktop database] -->|copy files| B[Private temp snapshot]
  B -->|open read-only| C[Query and filter]
  C -->|plain text over stdio| D[Claude]
```

| File | Role |
|---|---|
| `src/snapshot.ts` | Copies the database out, checks the copy, refreshes it and cleans it up. The only code that touches the WhatsApp folder |
| `src/db.ts` | Opens a snapshot read-only and refuses any path inside the WhatsApp folder |
| `src/index.ts` | The six tools, exclusions and limits |
| `src/format.ts` | Message labels, dates and safe text output |
| `src/business.ts` | Decodes the text of business notifications |
| `src/names.ts` | Reads sender names |

## What it does

| Tool | Inputs | Returns |
|---|---|---|
| `list_recent_chats` | `limit` = 20, `unreadOnly` = false, `type` = all / personal / group | Chats, newest activity first, with unread count and a short preview |
| `get_chat` | `chat`, `limit` = 50, `before` (optional), `includeSystem` = false | Messages from one chat, oldest to newest |
| `search_messages` | `query`, `chat` (optional), `limit` = 30, `after` / `before` (optional) | Matching messages, newest first, with a snippet |
| `get_unread` | `limit` = 50, `perChat` = 10, `type` = all / personal / group, `includeMuted` = false | Unread messages grouped by chat. Does not mark anything as read |
| `list_starred` | `chat` (optional), `limit` = 30 | Starred messages, newest first |
| `find_media` | `query`, `type`, `sender`, `chat`, `after` / `before` (all optional), `limit` = 20 | Photos, videos, audio and documents, newest first |

- `chat` is a name (partial, any case) or an exact JID. If several chats match, you get the candidates.
- Dates look like `2026-12-27` or `2026-12-27 18:30`, in the time zone set in `config.json`. `after` is inclusive and `before` is exclusive.
- `before` in `get_chat` also accepts the `#id` marker printed at the end of a reply, to read the next older page.
- System messages (group changes, `[chat history shared]` notices for new members, and notices WhatsApp adds itself) never affect chat order or previews. `get_chat` hides them unless `includeSystem` is true.
- `get_unread` lists people first, then businesses, then groups. Every chat gets one message before any chat gets more, and it says how many chats the limit cut off. It skips chats you muted in WhatsApp and says how many it skipped.
- `find_media` types are any, image, video, audio, document, pdf, gif and sticker. `any` leaves out stickers. `query` looks in file names and captions, and `sender` takes a name or `me`.
- Every limit is capped at `maxMessagesPerCall` (200).

## Privacy and safety

- The server copies the three `ChatStorage.sqlite` files to a private temp folder and opens only that copy, read-only. It reads contact names and phone numbers from copies of `ContactsV2.sqlite` and `LID.sqlite` in the same way, and deletes those copies straight away. `src/db.ts` refuses any path inside the WhatsApp folder.
- The copy is replaced when it is older than `snapshotTtlSeconds` and deleted when the server exits. If the server is killed, the next start deletes the leftover copy.
- The server itself makes no network calls and cannot send messages. Logs contain only status and error names.
- **Whatever a tool returns becomes part of your conversation with Claude, so it is sent to Anthropic.** That includes the phone numbers of group members who have no name. Exclude any chat you do not want read.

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

Add the full chat name (any case), the JID, or the part of the JID before `@` to `excludedChats` in `config.json`, then restart the server:

```json
"excludedChats": ["Family", "910000000000@s.whatsapp.net"]
```

- Excluded chats do not appear in any tool.
- A name excludes every chat with that exact name, and stops matching if the chat is renamed. A JID is safer. `list_recent_chats` shows JIDs.
- Excluding a person hides your one-to-one chat with them, not their messages in groups.

## Known limits

- Status updates, broadcast lists, and hidden or removed chats are left out.
- `search_messages` covers message text and business notifications. Use `find_media` for captions and document names.
- `find_media` tells you where a file is, but cannot open it: this database does not record where files are saved. Photos, videos and a few documents have no file name.
- Some mutes are stored under a different kind of ID that matches no chat, so `get_unread` may still show those chats.
- `list_starred` has only been tested with simulated stars, because the test database had none.
- `[business message]` shows a notification's header, body and footer, but not its buttons.
- Group members who are not saved contacts and have no profile name here show as their phone number, or as a raw ID such as `…@lid` if there is no number either. If they set a tag for the group, it is shown next to it.
- Business accounts are recognised from undocumented flags and message types, so a small business using an ordinary account counts as a person.
- Message types that could not be identified show as `[type N]` (about 1% of messages in testing). The labels are in `src/format.ts`. `[deleted]` (type 14) and type 10 as `[system]` are likely, not certain.
- Only messages synced to WhatsApp Desktop on this Mac are available.

## Removing it

```bash
claude mcp remove whatsapp --scope user
```

Then remove the `whatsapp` entry from `claude_desktop_config.json` if you added it, turn off Full Disk Access if nothing else needs it, and delete this folder.

## Licence

[MIT](LICENSE)
