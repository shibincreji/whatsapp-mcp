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
| `src/snapshot.ts` | Copies the database out, checks the copy, refreshes it and cleans it up. Also copies out single media files for `open_file`. The only code that touches the WhatsApp folder |
| `src/db.ts` | Opens a snapshot read-only and refuses any path inside the WhatsApp folder |
| `src/index.ts` | The first six tools, and starting and stopping |
| `src/insights.ts` | The other six: digest, mentions, calls, inbox, stats and awaiting reply |
| `src/files.ts` | `open_file`: reads one downloaded file |
| `src/core.ts` | Shared by all tools: settings, exclusions, limits and chat lookup |
| `src/format.ts` | Message labels, dates and safe text output |
| `src/protobuf.ts` | Reads WhatsApp's binary fields |
| `src/business.ts` | Decodes the text of business notifications |
| `src/details.ts` | Decodes calls, polls, reactions and replies |
| `src/names.ts` | Decides what every chat and sender is called |

## What it does

| Tool | Inputs | Returns |
|---|---|---|
| `list_recent_chats` | `limit` = 20, `unreadOnly` = false, `type` = all / personal / group | Chats, newest activity first, with unread count and a short preview |
| `get_chat` | `chat`, `limit` = 50, `before` (optional), `includeSystem` = false | Messages from one chat, oldest to newest |
| `search_messages` | `query`, `chat` (optional), `limit` = 30, `after` / `before` (optional) | Matching messages, newest first, with a snippet |
| `get_unread` | `limit` = 50, `perChat` = 10, `type` = all / personal / group, `includeMuted` = false | Unread messages grouped by chat. Does not mark anything as read |
| `list_starred` | `chat` (optional), `limit` = 30 | Starred messages, newest first |
| `find_media` | `query`, `type`, `sender`, `chat`, `after` / `before` (all optional), `limit` = 20 | Photos, videos, audio and documents, newest first |
| `summarize_chat` | `chat`, `after` / `before` (default last 7 days), `limit` = 200 | One chat's messages in compact form, grouped by day, for Claude to summarise |
| `find_mentions` | `kind` = any / mention / reply, `chat`, `after` / `before` (default last 30 days), `limit` = 30 | Group messages that tag you, tag everyone, or reply to you |
| `list_calls` | `missedOnly` = false, `chat`, `after` / `before` (default last 30 days), `limit` = 30 | Voice and video calls with direction, outcome and length |
| `shared_inbox` | `type` = all / link / document, `chat`, `after` / `before` (default last 7 days), `includeMine` = false, `includeMuted` = true, `limit` = 50 | Links and documents people shared, across chats |
| `chat_stats` | `chat` (optional), `after` / `before` (default last 30 days) | Message counts, most active people, busiest hours and days, and typical reply times |
| `awaiting_reply` | `days` = 30, `includeBusiness` = false, `includeMuted` = false, `limit` = 30 | Personal chats where the other person wrote last |
| `open_file` | `id` (from `find_media` or `shared_inbox`), `page` = 1 | One downloaded file: PDFs, Word documents and text files as text, photos and scanned pages as pictures |

- `chat` is a name (partial, any case) or an exact JID. If several chats match, you get the candidates.
- Names follow one order everywhere: saved contact, business name checked by WhatsApp, name the person chose, then the number. Names people chose themselves start with `~`, because anyone can pick any name. Unsaved chats show the number too, such as `Example Bank (+91 …)`, and you can search by either.
- Dates look like `2026-12-27` or `2026-12-27 18:30`, in the time zone set in `config.json`. `after` is inclusive and `before` is exclusive.
- `before` in `get_chat` also accepts the `#id` marker printed at the end of a reply, to read the next older page.
- System messages (group changes, `[chat history shared]` notices for new members, and notices WhatsApp adds itself) never affect chat order or previews. `get_chat` hides them unless `includeSystem` is true.
- `get_unread` lists people first, then businesses, then groups. Every chat gets one message before any chat gets more, and it says how many chats the limit cut off. It skips chats you muted in WhatsApp and says how many it skipped.
- `find_media` types are any, image, video, audio, document, pdf, gif and sticker. `any` leaves out stickers. `query` looks in file names and captions, and `sender` takes a name or `me`.
- Polls show their options and vote counts, and reactions appear at the end of a message, such as `{👍 Name}`.
- `awaiting_reply` skips chats where you reacted to the last message or answered the call.
- `open_file` only works on files already downloaded in WhatsApp on this Mac. `find_media` and `shared_inbox` say which ones are.
- Every limit is capped at `maxMessagesPerCall` (200).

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

## Known limits

- Call outcomes, polls, reactions and replies are read from undocumented binary fields, so a WhatsApp update could break them. Anything unreadable falls back to a plain label.
- `find_mentions` looks in groups only, unless you name a chat. If the message being replied to is not on this Mac, it shows the reply without quoting the original.
- Status updates, broadcast lists, and hidden or removed chats are left out.
- `search_messages` covers message text and business notifications. Use `find_media` for captions and document names.
- `open_file` cannot show videos, audio, spreadsheets or presentations. It uses the macOS tools `osascript` (PDFKit), `sips` and `textutil`. Photos, videos and a few documents have no file name.
- Some mutes are stored under a different kind of ID that matches no chat, so `get_unread` may still show those chats.
- `list_starred` has only been tested with simulated stars, because the test database had none.
- `[business message]` shows a notification's header, body and footer, but not its buttons.
- Group members who are not saved contacts and have no profile name here show as their phone number, or as a raw ID such as `…@lid` if there is no number either. If they set a tag for the group, it is shown next to it.
- WhatsApp's levels for business names are undocumented. Names at levels 2 and 3 count as checked, and level 1 gets a `~`.
- Business accounts are recognised from undocumented flags and message types, so a small business using an ordinary account counts as a person.
- Message types that could not be identified show as `[type N]` (about 1% of messages in testing). The labels are in `src/format.ts`. `[deleted]` (type 14) and type 10 as `[system]` are likely, not certain.
- Only messages synced to WhatsApp Desktop on this Mac are available.

## Checking names

`npm test` checks the naming rules with made-up people. `npm run check-names` prints the names of your 20 most recent chats and where each came from, without any message text.

## Removing it

```bash
claude mcp remove whatsapp --scope user
```

Then remove the `whatsapp` entry from `claude_desktop_config.json` if you added it, turn off Full Disk Access if nothing else needs it, and delete this folder.

## Licence

[MIT](LICENSE)
