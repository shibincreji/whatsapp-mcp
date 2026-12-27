// Prints how the most recent chats are named and where each name came from. Never prints message text.
// Usage: npm run check-names [-- <number of chats>]
import { snapshots, visibleChats } from "../dist/core.js";
import { nameResolver } from "../dist/names.js";

const count = Number(process.argv[2] ?? 20);
try {
  const { db, people } = snapshots.get();
  const names = nameResolver(db, people);
  const chats = visibleChats(db, people);
  const sourceOf = (c) => (c.kind === "group" ? "group" : names([c.jid, c.otherJid], c.name).source);
  const flags = (c) =>
    [
      c.jid?.endsWith("@lid") && "@lid chat",
      c.kind === "personal" && c.business && sourceOf(c) !== "business" && "business without a registered name",
      sourceOf(c) === "number" && "no name found",
      c.shortName.startsWith("~") && "name not checked by WhatsApp",
      /\p{Extended_Pictographic}/u.test(c.label) && "emoji",
    ].filter(Boolean);
  for (const c of chats.slice(0, count)) console.log([c.label, sourceOf(c), ...flags(c)].join(" | "));
  const totals = {};
  for (const c of chats) totals[sourceOf(c)] = (totals[sourceOf(c)] ?? 0) + 1;
  console.log(`\nAll ${chats.length} chats by source:`, totals);
} finally {
  snapshots.close();
}
