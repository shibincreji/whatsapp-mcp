import { z } from "zod";
import {
  MESSAGE_SELECT, NOT_SYSTEM, TEXT, annotations, clamp, dateArg, idList, max, ownJids, resolveChat, run, scopeChats, senderNamer,
  server, systemTypes, tz, visibleChats, zone, type Chat, type MessageRow,
} from "./core.js";
import type { Db } from "./db.js";
import { CALL_TYPE, duration, quotedId, quotedSender, readCall, readReactions } from "./details.js";
import { TEXT_HIDDEN_TYPES, clean, describe, formatDate, messageBody, nowCoreData, oneLine, truncate } from "./format.js";
import { UserError } from "./snapshot.js";

const DAY = 86_400;
const URL_PATTERN = /https?:\/\/[^\s<>"]+/gi;

const chatArg = z.string().optional().describe("Limit to one chat: name (partial, any case) or exact JID");
const afterArg = (fallback: string) =>
  z.string().optional().describe(`On or after this time: "2026-12-01" or "2026-12-01 09:00" (${zone}). Default: ${fallback}`);
const beforeArg = z.string().optional().describe("Before this time, same formats. A plain date means the start of that day");

interface Range {
  from: number;
  to: number;
  label: string;
}

function dateRange(after: string | undefined, before: string | undefined, defaultDays: number): Range {
  const to = before === undefined ? nowCoreData() : dateArg("before", before);
  const from = after === undefined ? to - defaultDays * DAY : dateArg("after", after);
  if (from >= to) throw new UserError('"after" must be earlier than "before".');
  return { from, to, label: `${formatDate(from, tz)} to ${formatDate(to, tz)} ${zone}` };
}

/** Non-system messages in some chats and a date range, newest first. */
function messagesIn(db: Db, chats: Chat[], range: Range, extra = "", params: (string | number)[] = []): MessageRow[] {
  return db
    .prepare<(string | number)[], MessageRow>(
      `${MESSAGE_SELECT}
        WHERE m.ZCHATSESSION IN (SELECT value FROM json_each(?)) AND ${NOT_SYSTEM}
          AND m.ZMESSAGEDATE >= ? AND m.ZMESSAGEDATE < ? ${extra}
        ORDER BY m.ZMESSAGEDATE DESC, m.Z_PK DESC`,
    )
    .all(idList(chats), systemTypes, range.from, range.to, ...params);
}

function count<T>(items: Iterable<T>): [T, number][] {
  const counts = new Map<T, number>();
  for (const item of items) counts.set(item, (counts.get(item) ?? 0) + 1);
  return [...counts].sort((a, b) => b[1] - a[1]);
}

function topList(entries: [string, number][], n: number): string {
  const more = entries.length > n ? `, and ${entries.length - n} more` : "";
  return entries.slice(0, n).map(([name, c]) => `${name} ${c}`).join(", ") + more;
}

/** Local "YYYY-MM-DD" and "HH:MM". */
function dayAndTime(date: number | null): [string, string] {
  const [day = "", time = ""] = formatDate(date, tz).split(" ");
  return [day, time];
}

server.registerTool(
  "summarize_chat",
  {
    title: "Digest of a WhatsApp chat",
    description:
      "A compact digest of one chat over a date range, for summarising: totals for the whole range, then the messages " +
      "grouped by day and sender. Long messages are shortened. Use get_chat for full text.",
    inputSchema: {
      chat: z.string().describe("Chat name (partial, any case) or exact JID"),
      after: afterArg("7 days before the end"),
      before: beforeArg,
      limit: z.number().default(max).describe(`Newest messages to include, at most ${max}`),
    },
    annotations,
  },
  ({ chat: query, after, before, limit }) =>
    run("summarize_chat", (db, people) => {
      const found = resolveChat(visibleChats(db, people), query);
      if ("reply" in found) return found.reply;
      const { chat } = found;
      const range = dateRange(after, before, 7);
      const rows = messagesIn(db, [chat], range);
      const head = `${chat.label} | ${chat.kind} | ${range.label}`;
      if (rows.length === 0) return `${head}\nNo messages in this range.`;

      const nameOf = senderNamer(db, people);
      const page = rows.slice(0, clamp(limit)).reverse();
      const lines: string[] = [];
      let lastDay = "";
      let lastSender = "";
      for (const m of page) {
        const [day, time] = dayAndTime(m.date);
        const sender = nameOf(m, chat);
        if (day !== lastDay) lines.push(`\n${day}`);
        if (day !== lastDay || sender !== lastSender) lines.push(`${sender}:`);
        lines.push(`  ${time} ${truncate(oneLine(describe(m)), 300)}${nameOf.reactions(m, chat)}`);
        [lastDay, lastSender] = [day, sender];
      }
      const oldest = page[0]!;
      const more =
        rows.length > page.length
          ? `\n\n${rows.length - page.length} earlier messages in this range are not shown. Use a "before" of about ${formatDate(oldest.date, tz)} to see them.`
          : "";
      const senders = topList(count(rows.map((m) => nameOf(m, chat))), 10);
      return `${head}\n${rows.length} messages, ${page.length} shown. By sender: ${senders}\n${lines.join("\n")}${more}`;
    }),
);

server.registerTool(
  "find_mentions",
  {
    title: "Find WhatsApp mentions and replies",
    description:
      "Messages that tag the user, tag everyone (@all), or reply to the user's messages, newest first. " +
      "Looks in groups unless a chat is given.",
    inputSchema: {
      kind: z.enum(["any", "mention", "reply"]).default("any"),
      chat: chatArg,
      after: afterArg("30 days before the end"),
      before: beforeArg,
      limit: z.number().default(30).describe(`Messages to return, at most ${max}`),
    },
    annotations,
  },
  ({ kind, chat: chatQuery, after, before, limit }) =>
    run("find_mentions", (db, people) => {
      const scope = scopeChats(db, people, chatQuery);
      if ("reply" in scope) return scope.reply;
      const chats = chatQuery === undefined ? scope.chats.filter((c) => c.kind === "group") : scope.chats;
      const range = dateRange(after, before, 30);
      const own = ownJids(db);
      const tags = [...own].map((jid) => `@${jid.split(/[:@]/)[0]}`);
      const quoted = db.prepare<[string], MessageRow>(`${MESSAGE_SELECT} WHERE m.ZSTANZAID = ? AND m.ZISFROMME = 1 LIMIT 1`);

      const found = messagesIn(db, chats, range, "AND m.ZISFROMME = 0").flatMap((m) => {
        const text = TEXT_HIDDEN_TYPES.includes(m.type ?? -1) ? "" : `${m.text ?? ""} ${m.title ?? ""}`;
        const why: string[] = [];
        if (kind !== "reply") {
          if (tags.some((t) => new RegExp(`${t}(?!\\d)`).test(text))) why.push("tagged you");
          else if (/(^|\s)@all\b/i.test(text)) why.push("tagged everyone");
        }
        if (kind !== "mention" && own.has(quotedSender(m.metadata) ?? "")) {
          const original = quoted.get(quotedId(m.metadata) ?? "");
          why.push(original ? `replied to your "${truncate(oneLine(describe(original)), 60)}"` : "replied to you");
        }
        return why.length > 0 ? [{ m, why: why.join(", ") }] : [];
      });
      if (found.length === 0) return `No mentions or replies found, ${range.label}.`;

      const byId = new Map(chats.map((c) => [c.id, c]));
      const nameOf = senderNamer(db, people);
      const shown = found.slice(0, clamp(limit));
      const lines = shown.map(({ m, why }) => {
        const chat = byId.get(m.chatId)!;
        const answered = readReactions(m.receipt).some((r) => r.jid === undefined || own.has(r.jid)) ? " (you reacted)" : "";
        return `- ${chat.label} | ${formatDate(m.date, tz)} | ${nameOf(m, chat)} ${why}${answered}: ${messageBody(m)}`;
      });
      return `${shown.length} of ${found.length} messages, newest first, ${range.label}\n${lines.join("\n")}`;
    }),
);

server.registerTool(
  "list_calls",
  {
    title: "List WhatsApp calls",
    description:
      "Voice and video calls, newest first: chat, time, direction, result and duration. " +
      "Only calls that appear in a chat on this Mac.",
    inputSchema: {
      missedOnly: z.boolean().default(false).describe("Only incoming calls the user did not answer on any device"),
      chat: chatArg,
      after: afterArg("30 days before the end"),
      before: beforeArg,
      limit: z.number().default(30).describe(`Calls to return, at most ${max}`),
    },
    annotations,
  },
  ({ missedOnly, chat: chatQuery, after, before, limit }) =>
    run("list_calls", (db, people) => {
      const scope = scopeChats(db, people, chatQuery);
      if ("reply" in scope) return scope.reply;
      const range = dateRange(after, before, 30);
      const byId = new Map(scope.chats.map((c) => [c.id, c]));
      const nameOf = senderNamer(db, people);
      const calls = messagesIn(db, scope.chats, range, "AND m.ZMESSAGETYPE = ?", [CALL_TYPE]).flatMap((m) => {
        const call = readCall(m.metadata);
        const missed = call !== null && !m.fromMe && call.seconds === 0 && ["missed", "silenced"].includes(call.outcome);
        return missedOnly && !missed ? [] : [{ m, call }];
      });
      if (calls.length === 0) return `No ${missedOnly ? "missed " : ""}calls found, ${range.label}.`;

      const shown = calls.slice(0, clamp(limit));
      const lines = shown.map(({ m, call }) => {
        const chat = byId.get(m.chatId)!;
        const who = chat.kind === "group" ? `${chat.label}, ${m.fromMe ? "started by you" : `from ${nameOf(m, chat)}`}` : chat.label;
        const direction = m.fromMe ? "outgoing" : "incoming";
        if (!call) return `- ${formatDate(m.date, tz)} | ${who} | ${direction}, details unreadable`;
        const outcome = m.fromMe && call.outcome === "missed" ? "no answer" : call.outcome;
        const group = call.participants > 1 ? `, ${call.participants} other people` : "";
        const length = call.seconds > 0 ? `, ${duration(call.seconds)}` : "";
        return `- ${formatDate(m.date, tz)} | ${who} | ${direction} ${call.video ? "video" : "voice"}, ${outcome}${length}${group}`;
      });
      return `${shown.length} of ${calls.length} calls, newest first, ${range.label}\n${lines.join("\n")}`;
    }),
);

server.registerTool(
  "shared_inbox",
  {
    title: "Links and documents shared on WhatsApp",
    description: "Links and documents other people shared, across chats, newest first. Documents have a #id for open_file. Use find_media for photos and videos.",
    inputSchema: {
      type: z.enum(["all", "link", "document"]).default("all"),
      chat: chatArg,
      after: afterArg("7 days before the end"),
      before: beforeArg,
      includeMine: z.boolean().default(false).describe("Also include what the user shared"),
      includeMuted: z.boolean().default(true).describe("Include chats muted in WhatsApp"),
      limit: z.number().default(50).describe(`Items to return, at most ${max}`),
    },
    annotations,
  },
  ({ type, chat: chatQuery, after, before, includeMine, includeMuted, limit }) =>
    run("shared_inbox", (db, people) => {
      const scope = scopeChats(db, people, chatQuery);
      if ("reply" in scope) return scope.reply;
      const chats = scope.chats.filter((c) => includeMuted || !c.muted);
      const range = dateRange(after, before, 7);
      const byId = new Map(chats.map((c) => [c.id, c]));
      const nameOf = senderNamer(db, people);
      const hidden = JSON.stringify(TEXT_HIDDEN_TYPES);
      const rows = messagesIn(
        db, chats, range,
        `AND (m.ZISFROMME = 0 OR ?) AND (m.ZMESSAGETYPE IN (8, 24) OR (
           m.ZMESSAGETYPE NOT IN (SELECT value FROM json_each(?)) AND (ci_contains(${TEXT}, 'http') OR ci_contains(mi.ZTITLE, 'http'))
           OR m.ZMESSAGETYPE = 7))`,
        [includeMine ? 1 : 0, hidden],
      );
      const items = rows.flatMap((m) => {
        const chat = byId.get(m.chatId)!;
        const where = `${chat.label} | ${formatDate(m.date, tz)} | ${nameOf(m, chat)}`;
        if (m.type === 8 || m.type === 24) {
          return type === "link" ? [] : [`- ${where} | ${truncate(oneLine(describe(m)), 200)} (${m.localPath ? "downloaded" : "not downloaded"}) #${m.id}`];
        }
        if (type === "document") return [];
        const links = [...new Set(clean(`${m.text ?? ""} ${m.title ?? ""}`).match(URL_PATTERN) ?? [])];
        const title = m.type === 7 ? truncate(oneLine(m.title ?? ""), 80) : "";
        return links.map((url) => `- ${where} | ${title && !title.startsWith("http") ? `${title} ` : ""}${url.replace(/[).,;*_]+$/, "")}`);
      });
      if (items.length === 0) return `Nothing shared, ${range.label}.`;
      const shown = items.slice(0, clamp(limit));
      return `${shown.length} of ${items.length} items, newest first, ${range.label}\n${shown.join("\n")}`;
    }),
);

function median(values: number[]): number | undefined {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)];
}

/** Seconds from the first unanswered message on one side to the next message from the other side. */
function replyTimes(oldestFirst: MessageRow[]): { mine: number[]; theirs: number[] } {
  const mine: number[] = [];
  const theirs: number[] = [];
  let start: MessageRow | undefined;
  for (const m of oldestFirst) {
    if (start && start.fromMe !== m.fromMe) (m.fromMe ? mine : theirs).push(m.date! - start.date!);
    if (!start || start.fromMe !== m.fromMe) start = m;
  }
  return { mine, theirs };
}

server.registerTool(
  "chat_stats",
  {
    title: "WhatsApp chat statistics",
    description:
      "Counts for one chat, or for all chats together: most active people or chats, busiest hours and days, kinds of message, " +
      "and typical reply times for a personal chat.",
    inputSchema: { chat: chatArg, after: afterArg("30 days before the end"), before: beforeArg },
    annotations,
  },
  ({ chat: chatQuery, after, before }) =>
    run("chat_stats", (db, people) => {
      const scope = scopeChats(db, people, chatQuery);
      if ("reply" in scope) return scope.reply;
      const range = dateRange(after, before, 30);
      const rows = messagesIn(db, scope.chats, range);
      const only = chatQuery === undefined ? undefined : scope.chats[0]!;
      const head = `${only ? `${only.label} | ${only.kind}` : "All chats"} | ${range.label}`;
      if (rows.length === 0) return `${head}\nNo messages in this range.`;

      const byId = new Map(scope.chats.map((c) => [c.id, c]));
      const nameOf = senderNamer(db, people);
      const times = rows.map((m) => dayAndTime(m.date));
      const weekday = (day: string): string => new Date(`${day}T00:00:00Z`).toLocaleDateString("en-GB", { weekday: "long", timeZone: "UTC" });
      const kindOf = (m: MessageRow): string => /^\[([^\]]+)\]/.exec(describe({ ...m, text: null, title: null, detail: null }))?.[1] ?? "text";
      const kinds = count(rows.map((m) => (m.type === 0 ? "text" : m.type === 7 ? "link" : kindOf(m))));
      const fromMe = rows.filter((m) => m.fromMe).length;
      const lines = [
        `Messages: ${rows.length} (${fromMe} from you) on ${new Set(times.map(([d]) => d)).size} days`,
        only
          ? `Most active: ${topList(count(rows.map((m) => nameOf(m, only))), 10)}`
          : `Busiest chats: ${topList(count(rows.map((m) => m.chatId)).map(([id, c]) => [byId.get(id)!.label, c]), 10)}`,
        `Busiest hours: ${topList(count(times.map(([, t]) => `${t.slice(0, 2)}:00`)), 5)}`,
        `Busiest days: ${topList(count(times.map(([d]) => weekday(d))), 7)}`,
        `Kinds: ${topList(kinds, 10)}`,
      ];
      if (only?.kind === "personal" && !only.business) {
        const { mine, theirs } = replyTimes([...rows].reverse());
        const show = (v: number[]): string => (v.length > 0 ? `${duration(median(v)!)} (${v.length} replies)` : "no replies");
        lines.push(`Typical reply time: you ${show(mine)}, them ${show(theirs)}`);
        const newest = rows[0]!;
        if (before === undefined && !newest.fromMe) lines.push(`Waiting for you since ${formatDate(newest.date, tz)} (${duration(nowCoreData() - newest.date!)})`);
      }
      return `${head}\n${lines.join("\n")}`;
    }),
);

server.registerTool(
  "awaiting_reply",
  {
    title: "WhatsApp chats awaiting your reply",
    description:
      "Personal chats where the other person wrote last and the user has not answered, newest first, with their last message. " +
      "Leaves out businesses, and chats where the user reacted to that message or it was an answered call.",
    inputSchema: {
      days: z.number().default(30).describe("Only chats where they last wrote within this many days"),
      includeBusiness: z.boolean().default(false),
      includeMuted: z.boolean().default(false).describe("Include chats muted in WhatsApp"),
      limit: z.number().default(30).describe(`Chats to return, at most ${max}`),
    },
    annotations,
  },
  ({ days, includeBusiness, includeMuted, limit }) =>
    run("awaiting_reply", (db, people) => {
      const now = nowCoreData();
      const newest = db.prepare<[number, string], MessageRow>(
        `${MESSAGE_SELECT} WHERE m.ZCHATSESSION = ? AND ${NOT_SYSTEM} ORDER BY m.ZMESSAGEDATE DESC, m.Z_PK DESC LIMIT 1`,
      );
      const own = ownJids(db);
      const waiting = visibleChats(db, people)
        .filter((c) => c.kind === "personal" && (includeBusiness || !c.business) && (includeMuted || !c.muted))
        .flatMap((chat) => {
          const m = newest.get(chat.id, systemTypes);
          if (!m || m.fromMe || m.date === null || m.date < now - Math.max(days, 0) * DAY) return [];
          if (readReactions(m.receipt).some((r) => r.jid === undefined || own.has(r.jid))) return [];
          const call = m.type === CALL_TYPE ? readCall(m.metadata) : null;
          if (call && (call.seconds > 0 || call.outcome.startsWith("answered"))) return [];
          return [{ chat, m }];
        });
      if (waiting.length === 0) return `No personal chats are waiting for a reply from the last ${days} days.`;
      const shown = waiting.slice(0, clamp(limit));
      const lines = shown.map(
        ({ chat, m }) =>
          `- ${chat.label} | ${chat.jid ?? "no JID"} | waiting ${duration(now - m.date!)}, since ${formatDate(m.date, tz)}\n    ${truncate(oneLine(describe(m)), 200)}`,
      );
      return `${shown.length} of ${waiting.length} chats waiting, newest first (times in ${zone})\n${lines.join("\n")}`;
    }),
);
