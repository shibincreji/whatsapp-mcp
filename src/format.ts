const CORE_DATA_EPOCH = 978307200;

/** ZMESSAGETYPE -> placeholder. Based on media metadata in this database, see README. */
const LABELS: Record<number, string> = {
  1: "image", 20: "image", 26: "image", 42: "image",
  2: "video", 43: "video",
  3: "voice note",
  4: "contact",
  5: "location",
  6: "system", 10: "system", 89: "system",
  8: "document", 24: "document",
  11: "GIF",
  14: "deleted",
  15: "sticker",
  19: "business message",
  59: "call",
  75: "chat history shared",
};

/** Types that show their text, caption or file name after the label. For the rest ZTITLE can be an internal ID. */
const CAPTIONED = new Set([1, 2, 8, 11, 19, 20, 24, 26, 42, 43]);

/** Not real messages: group events, and notices WhatsApp adds itself, some to many chats at once during a sync. */
export const SYSTEM_TYPES: readonly number[] = [6, 10, 75, 89];

/** Types whose ZTEXT is internal data or was deleted by the sender, so it is never shown or searched. */
export const TEXT_HIDDEN_TYPES: readonly number[] = [...SYSTEM_TYPES, 14];

const MAX_TEXT = 2000;

export interface Content {
  type: number | null;
  text: string | null;
  title: string | null;
  fileName: string | null;
}

/** Remove control and direction characters. Keeps newlines, tabs and the joiners that emoji and Indic scripts need. */
export function clean(s: string): string {
  return s.replace(/\r\n?/g, "\n").replace(/[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u200e\u200f\u2028-\u202e\u2066-\u2069\ufeff]/g, "");
}

export function oneLine(s: string): string {
  return clean(s).replace(/\s+/g, " ").trim();
}

export function truncate(s: string, max: number): string {
  const chars = Array.from(s);
  return chars.length <= max ? s : chars.slice(0, max - 1).join("") + "…";
}

export function describe({ type, text, title, fileName }: Content): string {
  const t = type ?? -1;
  const label = LABELS[t];
  const hidden = TEXT_HIDDEN_TYPES.includes(t);
  const body = hidden ? "" : clean(text ?? "").trim();
  if (!label) return body || (t === 0 ? "[empty message]" : `[type ${type ?? "unknown"}]`);
  const caption = CAPTIONED.has(t) ? body || clean(title ?? "").trim() : "";
  const name = oneLine(fileName ?? "");
  return [`[${label}]`, name, caption === name ? "" : caption].filter(Boolean).join(" ");
}

/** Message body for a transcript. Continuation lines are indented so text cannot pose as another message. */
export function messageBody(content: Content): string {
  const full = describe(content);
  const chars = Array.from(full);
  const text = chars.length > MAX_TEXT ? `${chars.slice(0, MAX_TEXT).join("")}… [+${chars.length - MAX_TEXT} chars]` : full;
  return text.replace(/\n/g, "\n    ");
}

export function fileSize(bytes: number | null): string {
  if (!bytes || bytes < 0) return "size unknown";
  return bytes < 1_000_000 ? `${Math.max(1, Math.round(bytes / 1000))} KB` : `${(bytes / 1_000_000).toFixed(1)} MB`;
}

/** One line of text around the first match. `needle` must be lower case. */
export function snippet(text: string, needle: string, radius = 80): string {
  const at = text.toLowerCase().indexOf(needle);
  const start = Math.max(0, at - radius);
  const end = Math.min(text.length, Math.max(at, 0) + needle.length + radius);
  // toWellFormed: the cut can fall inside an emoji.
  const part = oneLine(text.slice(start, end).toWellFormed().replace(/\ufffd/g, ""));
  return `${start > 0 ? "…" : ""}${part}${end < text.length ? "…" : ""}`;
}

/** Some name columns hold encoded tokens instead of a name. Return undefined for those and for blanks. */
export function readableName(s: string | null | undefined): string | undefined {
  const name = oneLine(s ?? "");
  if (!name) return undefined;
  const encoded = /^[A-Za-z0-9+/]{16,}={0,2}$/.test(name) && /[0-9+/=]/.test(name);
  return encoded ? undefined : name;
}

function wallClock(ms: number, timeZone: string): Record<string, string> {
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone, hourCycle: "h23",
    year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit",
  }).formatToParts(ms);
  return Object.fromEntries(parts.map((p) => [p.type, p.value]));
}

export function formatUnixMs(ms: number, timeZone: string): string {
  const p = wallClock(ms, timeZone);
  return `${p.year}-${p.month}-${p.day} ${p.hour}:${p.minute}`;
}

export function formatDate(coreData: number | null, timeZone: string): string {
  return coreData === null ? "unknown time" : formatUnixMs((coreData + CORE_DATA_EPOCH) * 1000, timeZone);
}

export function nowCoreData(): number {
  return Date.now() / 1000 - CORE_DATA_EPOCH;
}

export function zoneLabel(timeZone: string): string {
  return timeZone === "Asia/Kolkata" ? "IST" : timeZone;
}

/**
 * Parse "YYYY-MM-DD", "YYYY-MM-DD HH:MM[:SS]" (in the configured time zone) or
 * the same with Z or an offset. Returns a Core Data timestamp, or undefined.
 */
export function parseDate(input: string, timeZone: string): number | undefined {
  const m = /^(\d{4})-(\d\d)-(\d\d)(?:[T ](\d\d):(\d\d)(?::(\d\d)(?:\.\d+)?)?\s*(Z|[+-]\d\d:?\d\d)?)?$/i.exec(input.trim());
  if (!m) return undefined;
  const [y, mo, d, h, mi, s] = [m[1], m[2], m[3], m[4] ?? 0, m[5] ?? 0, m[6] ?? 0].map(Number) as [
    number, number, number, number, number, number,
  ];
  const utc = Date.UTC(y, mo - 1, d, h, mi, s);
  const check = new Date(utc);
  if (check.getUTCMonth() !== mo - 1 || check.getUTCDate() !== d || h > 23 || mi > 59 || s > 59) return undefined;

  let ms: number;
  const zone = m[7];
  if (zone) {
    const o = /([+-])(\d\d):?(\d\d)/.exec(zone);
    const offset = o ? (o[1] === "-" ? -1 : 1) * (Number(o[2]) * 60 + Number(o[3])) : 0;
    ms = utc - offset * 60_000;
  } else {
    const offsetAt = (t: number): number => {
      const p = wallClock(t, timeZone);
      return Date.UTC(+p.year!, +p.month! - 1, +p.day!, +p.hour!, +p.minute!, +p.second!) - t;
    };
    ms = utc - offsetAt(utc);
    ms = utc - offsetAt(ms); // Second pass settles times near a clock change.
  }
  return ms / 1000 - CORE_DATA_EPOCH;
}
