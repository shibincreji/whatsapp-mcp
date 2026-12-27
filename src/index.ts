#!/usr/bin/env node
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
import {
  FILE_NAME, MESSAGE_SELECT, NOT_SYSTEM, TEXT, annotations, clamp, dateArg, idList, lastSeen, max, normalize, resolveChat, run,
  scopeChats, senderNamer, server, snapshots, systemTypes, tz, visibleChats, zone, type Chat, type MessageRow,
} from "./core.js";
import {
  TEXT_HIDDEN_TYPES, clean, describe, fileSize, formatDate, messageBody, oneLine, snippet, truncate,
} from "./format.js";
import "./files.js";
import "./insights.js";
import { UserError } from "./snapshot.js";

const PREVIEW_CHARS = 80;

server.registerTool(
  "list_recent_chats",
  {
    title: "List recent WhatsApp chats",
    description:
      `List chats, newest activity first: name, type, last message time (${zone}), unread count, JID and a short preview. ` +
      "System messages do not count as activity.",
    inputSchema: {
      limit: z.number().default(20).describe(`Chats to return, at most ${max}`),
      unreadOnly: z.boolean().default(false).describe("Only chats with unread messages, or marked as unread"),
      type: z.enum(["all", "personal", "group"]).default("all"),
    },
    annotations,
  },
  ({ limit, unreadOnly, type }) =>
    run("list_recent_chats", (db, people) => {
      const matching = visibleChats(db, people).filter((c) => (type === "all" || c.kind === type) && (!unreadOnly || (c.unread ?? 0) !== 0));
      const shown = matching.slice(0, clamp(limit));
      if (shown.length === 0) return "No chats match.";
      const lines = shown.map((c) => {
        const n = c.unread ?? 0;
        const unread = n < 0 ? "marked unread" : `${n} unread`; // -1 is a chat the person marked as unread.
        const preview = c.lastDate === null ? "" : `\n    ${truncate(oneLine(describe(c)), PREVIEW_CHARS)}`;
        return `- ${c.label} | ${c.kind} | ${lastSeen(c)} | ${unread} | ${c.jid ?? "no JID"}${preview}`;
      });
      return `${shown.length} of ${matching.length} chats, newest first (times in ${zone})\n${lines.join("\n")}`;
    }),
);

server.registerTool(
  "get_chat",
  {
    title: "Read a WhatsApp chat",
    description:
      "Read messages from one chat, oldest to newest: time, sender, text or a media placeholder, and {reactions}. " +
      "If several chats match the name, returns the candidates instead.",
    inputSchema: {
      chat: z.string().describe("Chat name (partial, any case) or exact JID"),
      limit: z.number().default(50).describe(`Newest messages to return, at most ${max}`),
      includeSystem: z.boolean().default(false).describe("Also show system events, such as group changes"),
      before: z
        .string()
        .optional()
        .describe(`Only messages before this: "2026-12-27", "2026-12-27 18:30" (${zone}), or the "#id" cursor from an earlier reply`),
    },
    annotations,
  },
  ({ chat: query, limit, before, includeSystem }) =>
    run("get_chat", (db, people) => {
      const found = resolveChat(visibleChats(db, people), query);
      if ("reply" in found) return found.reply;
      const { chat } = found;

      let where = "m.ZCHATSESSION = ?";
      const params: (string | number)[] = [chat.id];
      if (!includeSystem) {
        where += ` AND ${NOT_SYSTEM}`;
        params.push(systemTypes);
      }
      const cursor = /^#(\d+)$/.exec(before?.trim() ?? "");
      if (cursor) {
        const at = db
          .prepare<[number, number], { date: number }>("SELECT ZMESSAGEDATE AS date FROM ZWAMESSAGE WHERE Z_PK = ? AND ZCHATSESSION = ?")
          .get(Number(cursor[1]), chat.id);
        if (!at) throw new UserError("That cursor does not belong to this chat.");
        where += " AND (m.ZMESSAGEDATE, m.Z_PK) < (?, ?)";
        params.push(at.date, Number(cursor[1]));
      } else if (before !== undefined) {
        where += " AND m.ZMESSAGEDATE < ?";
        params.push(dateArg("before", before));
      }

      const n = clamp(limit);
      const rows = db
        .prepare<(string | number)[], MessageRow>(`${MESSAGE_SELECT} WHERE ${where} ORDER BY m.ZMESSAGEDATE DESC, m.Z_PK DESC LIMIT ?`)
        .all(...params, n + 1);
      const more = rows.length > n;
      const page = rows.slice(0, n).reverse();
      const head = `${chat.label} | ${chat.kind} | ${chat.jid ?? "no JID"}`;
      if (page.length === 0) return `${head}\nNo messages${before ? " before that point" : ""}.`;

      const nameOf = senderNamer(db, people);
      const lines = page.map((m) => `[${formatDate(m.date, tz)}] ${nameOf(m, chat)}: ${messageBody(m)}${nameOf.reactions(m, chat)}`);
      const older = more ? `\n\nOlder messages exist: call again with before "#${page[0]!.id}".` : "";
      return `${head}\n${page.length} messages, oldest first (times in ${zone})\n\n${lines.join("\n")}${older}`;
    }),
);

server.registerTool(
  "search_messages",
  {
    title: "Search WhatsApp messages",
    description:
      "Case-insensitive search of message text, including business notifications, newest first: chat, time, sender and a snippet around the match. " +
      "Does not search media captions or file names.",
    inputSchema: {
      query: z.string().describe("Text to find"),
      chat: z.string().optional().describe("Limit to one chat: name (partial, any case) or exact JID"),
      limit: z.number().default(30).describe(`Matches to return, at most ${max}`),
      after: z.string().optional().describe(`On or after this time: "2026-12-01" or "2026-12-01 09:00" (${zone})`),
      before: z.string().optional().describe(`Before this time, same formats. A plain date means the start of that day`),
    },
    annotations,
  },
  ({ query, chat: chatQuery, limit, after, before }) =>
    run("search_messages", (db, people) => {
      const needle = query.trim().toLowerCase();
      if (!needle) throw new UserError("Give some text to search for.");

      const scope = scopeChats(db, people, chatQuery);
      if ("reply" in scope) return scope.reply;
      const { chats } = scope;

      const n = clamp(limit);
      const rows = db
        .prepare<(string | number | null)[], MessageRow>(
          `${MESSAGE_SELECT}
            WHERE m.ZCHATSESSION IN (SELECT value FROM json_each(?))
              AND COALESCE(m.ZMESSAGETYPE, -1) NOT IN (SELECT value FROM json_each(?))
              AND m.ZMESSAGEDATE >= COALESCE(?, m.ZMESSAGEDATE)
              AND (? IS NULL OR m.ZMESSAGEDATE < ?)
              AND ci_contains(${TEXT}, ?)
            ORDER BY m.ZMESSAGEDATE DESC, m.Z_PK DESC LIMIT ?`,
        )
        .all(
          idList(chats),
          JSON.stringify(TEXT_HIDDEN_TYPES),
          after === undefined ? null : dateArg("after", after),
          ...(before === undefined ? [null, null] : [dateArg("before", before), dateArg("before", before)]),
          needle,
          n + 1,
        );
      if (rows.length === 0) return "No messages match.";

      const byId = new Map(chats.map((c) => [c.id, c]));
      const nameOf = senderNamer(db, people);
      const lines = rows.slice(0, n).map((m) => {
        const chat = byId.get(m.chatId)!;
        return `- ${chat.label} | ${formatDate(m.date, tz)} | ${nameOf(m, chat)}: ${snippet(clean(m.text ?? ""), needle)}`;
      });
      const more = rows.length > n ? "\nMore matches exist: raise the limit or narrow the dates." : "";
      return `${lines.length} matches, newest first (times in ${zone})\n${lines.join("\n")}${more}`;
    }),
);

server.registerTool(
  "get_unread",
  {
    title: "Get unread WhatsApp messages",
    description:
      "Unread messages grouped by chat: people first, then businesses, then groups, newest activity first within each. " +
      "Every chat gets one message before any gets more. Muted chats are skipped and counted at the end. " +
      "Does not mark anything as read.",
    inputSchema: {
      limit: z.number().default(50).describe(`Messages to return in total, at most ${max}`),
      perChat: z.number().default(10).describe("Newest unread messages to show for each chat"),
      type: z.enum(["all", "personal", "group"]).default("all"),
      includeMuted: z.boolean().default(false).describe("Also include chats muted in WhatsApp"),
    },
    annotations,
  },
  ({ limit, perChat, type, includeMuted }) =>
    run("get_unread", (db, people) => {
      const unread = visibleChats(db, people).filter((c) => (c.unread ?? 0) !== 0 && (type === "all" || c.kind === type));
      const rank = (c: Chat): number => (c.kind === "group" ? 2 : c.business ? 1 : 0);
      const wanted = unread.filter((c) => includeMuted || !c.muted).sort((a, b) => rank(a) - rank(b));
      // Unread messages are the newest incoming ones since the person last wrote in the chat.
      const newest = db.prepare<(string | number)[], MessageRow>(
        `${MESSAGE_SELECT}
          WHERE m.ZCHATSESSION = ? AND m.ZISFROMME = 0 AND ${NOT_SYSTEM}
            AND m.ZMESSAGEDATE > COALESCE(
              (SELECT MAX(ZMESSAGEDATE) FROM ZWAMESSAGE WHERE ZCHATSESSION = ? AND ZISFROMME = 1), -1e18)
          ORDER BY m.ZMESSAGEDATE DESC, m.Z_PK DESC LIMIT ?`,
      );
      const nameOf = senderNamer(db, people);
      const entries = wanted.map((chat) => {
        const count = Math.min(chat.unread ?? 0, clamp(perChat));
        return { chat, rows: count > 0 ? newest.all(chat.id, systemTypes, chat.id, count) : [], take: 0 };
      });
      // Hand out the limit one message at a time, in order, so every chat gets one before any gets more.
      let left = clamp(limit);
      for (let round = 1; left > 0 && entries.some((e) => e.rows.length >= round); round++) {
        for (const e of entries) {
          if (left === 0) break;
          if (e.rows.length < round) continue;
          e.take = round;
          left--;
        }
      }
      const cut = entries.filter((e) => e.rows.length > 0 && e.take === 0);
      const shown = entries.filter((e) => !cut.includes(e));

      const blocks = shown.map(({ chat: c, rows, take }) => {
        const count = c.unread ?? 0;
        const kind = c.kind === "personal" && c.business ? "business" : c.kind;
        const note = rows.length === 0 ? ", messages not on this Mac" : take < count ? `, showing newest ${take}` : "";
        const status = count < 0 ? "marked unread" : `${count} unread${note}`;
        const lines = rows
          .slice(0, take)
          .reverse()
          .map((m) => `  [${formatDate(m.date, tz)}] ${nameOf(m, c)}: ${messageBody(m)}`);
        return [`${c.label} | ${kind} | ${c.jid ?? "no JID"} | ${status}`, ...lines].join("\n");
      });
      const unreadIn = (chats: Chat[]): number => chats.reduce((sum, c) => sum + Math.max(c.unread ?? 0, 0), 0);
      const notes: string[] = [];
      if (cut.length > 0) {
        notes.push(`Limit reached: ${cut.length} more chats with ${unreadIn(cut.map((e) => e.chat))} unread are not shown. Raise the limit to see them.`);
      }
      const muted = unread.filter((c) => !wanted.includes(c));
      if (muted.length > 0) {
        notes.push(`Skipped ${muted.length} muted chats with ${unreadIn(muted)} unread. Use includeMuted to see them.`);
      }
      const head = shown.length > 0 ? `${shown.length} chats with unread messages (times in ${zone})` : "No unread messages.";
      return [head, ...blocks, notes.join("\n")].filter(Boolean).join("\n\n");
    }),
);

server.registerTool(
  "list_starred",
  {
    title: "List starred WhatsApp messages",
    description: "Messages the user has starred, newest first: chat, time, sender and text or a media placeholder.",
    inputSchema: {
      chat: z.string().optional().describe("Limit to one chat: name (partial, any case) or exact JID"),
      limit: z.number().default(30).describe(`Messages to return, at most ${max}`),
    },
    annotations,
  },
  ({ chat: chatQuery, limit }) =>
    run("list_starred", (db, people) => {
      const scope = scopeChats(db, people, chatQuery);
      if ("reply" in scope) return scope.reply;
      const n = clamp(limit);
      const rows = db
        .prepare<(string | number)[], MessageRow>(
          `${MESSAGE_SELECT}
            WHERE m.ZSTARRED = 1 AND m.ZCHATSESSION IN (SELECT value FROM json_each(?))
            ORDER BY m.ZMESSAGEDATE DESC, m.Z_PK DESC LIMIT ?`,
        )
        .all(idList(scope.chats), n + 1);
      if (rows.length === 0) return "No starred messages found in this Mac's copy of WhatsApp.";
      const byId = new Map(scope.chats.map((c) => [c.id, c]));
      const nameOf = senderNamer(db, people);
      const lines = rows.slice(0, n).map((m) => {
        const chat = byId.get(m.chatId)!;
        return `- ${chat.label} | ${formatDate(m.date, tz)} | ${nameOf(m, chat)}: ${messageBody(m)}`;
      });
      const more = rows.length > n ? "\nMore exist: raise the limit or choose a chat." : "";
      return `${lines.length} starred messages, newest first (times in ${zone})\n${lines.join("\n")}${more}`;
    }),
);

/** What each find_media type matches. Files sent as documents also count as what they contain. */
const MEDIA_FILTERS = {
  any: "m.ZMESSAGETYPE IN (1, 2, 3, 8, 11, 20, 24, 26, 42, 43)",
  image: "(m.ZMESSAGETYPE IN (1, 20, 26, 42) OR (m.ZMESSAGETYPE = 8 AND mi.ZVCARDSTRING LIKE 'image/%'))",
  video: "(m.ZMESSAGETYPE IN (2, 43) OR (m.ZMESSAGETYPE = 8 AND mi.ZVCARDSTRING LIKE 'video/%'))",
  audio: "(m.ZMESSAGETYPE = 3 OR (m.ZMESSAGETYPE = 8 AND mi.ZVCARDSTRING LIKE 'audio/%'))",
  document: "m.ZMESSAGETYPE IN (8, 24)",
  pdf: "(m.ZMESSAGETYPE IN (8, 24) AND mi.ZVCARDSTRING LIKE 'application/pdf%')",
  gif: "m.ZMESSAGETYPE = 11",
  sticker: "m.ZMESSAGETYPE = 15",
} as const;

server.registerTool(
  "find_media",
  {
    title: "Find WhatsApp media",
    description:
      "Find photos, videos, audio and documents by file name or caption, type, sender, chat or date, newest first. " +
      "Gives each file a #id for open_file, and says whether it is downloaded. Only documents have file names.",
    inputSchema: {
      query: z.string().optional().describe("Text in the file name or caption"),
      type: z
        .enum(Object.keys(MEDIA_FILTERS) as [keyof typeof MEDIA_FILTERS, ...(keyof typeof MEDIA_FILTERS)[]])
        .default("any")
        .describe('"any" leaves out stickers'),
      sender: z.string().optional().describe('Sender name (partial, any case), or "me"'),
      chat: z.string().optional().describe("Limit to one chat: name (partial, any case) or exact JID"),
      limit: z.number().default(20).describe(`Files to return, at most ${max}`),
      after: z.string().optional().describe(`On or after this time: "2026-12-01" or "2026-12-01 09:00" (${zone})`),
      before: z.string().optional().describe("Before this time, same formats. A plain date means the start of that day"),
    },
    annotations,
  },
  ({ query, type, sender, chat: chatQuery, limit, after, before }) =>
    run("find_media", (db, people) => {
      const scope = scopeChats(db, people, chatQuery);
      if ("reply" in scope) return scope.reply;

      let where = `${MEDIA_FILTERS[type]} AND m.ZCHATSESSION IN (SELECT value FROM json_each(?))`;
      const params: (string | number)[] = [idList(scope.chats)];
      const needle = query?.trim().toLowerCase();
      if (needle) {
        where += ` AND (ci_contains(${FILE_NAME}, ?) OR ci_contains(mi.ZTITLE, ?) OR ci_contains(${TEXT}, ?))`;
        params.push(needle, needle, needle);
      }
      if (after !== undefined) {
        where += " AND m.ZMESSAGEDATE >= ?";
        params.push(dateArg("after", after));
      }
      if (before !== undefined) {
        where += " AND m.ZMESSAGEDATE < ?";
        params.push(dateArg("before", before));
      }

      const byId = new Map(scope.chats.map((c) => [c.id, c]));
      const nameOf = senderNamer(db, people);
      const from = sender === undefined ? "" : normalize(sender);
      // Names are resolved outside SQL, so the sender filter and the limit are applied here.
      const matches = db
        .prepare<(string | number)[], MessageRow>(`${MESSAGE_SELECT} WHERE ${where} ORDER BY m.ZMESSAGEDATE DESC, m.Z_PK DESC`)
        .all(...params)
        .map((m) => ({ m, chat: byId.get(m.chatId)!, name: nameOf(m, byId.get(m.chatId)!) }))
        .filter(({ m, name }) => !from || (from === "me" ? m.fromMe === 1 : m.fromMe !== 1 && normalize(name).includes(from)));
      if (matches.length === 0) return "No media matches.";

      const lines = matches.slice(0, clamp(limit)).map(({ m, chat, name }) => {
        const mime = oneLine(m.mime ?? "").split(";")[0] || "type unknown";
        return `- ${chat.label} | ${formatDate(m.date, tz)} | ${name} | ${truncate(oneLine(describe(m)), 200)} (${mime}, ${fileSize(m.size)}, ${m.localPath ? "downloaded" : "not downloaded"}) #${m.id}`;
      });
      return `${lines.length} of ${matches.length} files, newest first (times in ${zone})\n${lines.join("\n")}`;
    }),
);

// ---------- Lifecycle ----------

process.on("exit", () => snapshots.close());
for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"] as const) process.on(signal, () => process.exit(0));
process.stdin.on("end", () => process.exit(0));
process.stdin.on("close", () => process.exit(0));

await server.connect(new StdioServerTransport());
console.error("[whatsapp-mcp] ready");
