import { bytesOf, decode, numbersOf, textOf } from "./protobuf.js";

/**
 * Extra message details that WhatsApp stores as protobuf. The layouts are not documented; they were
 * worked out from the data. Every reader returns null or an empty list for data it cannot read.
 */
export const POLL_TYPE = 46;
export const CALL_TYPE = 59;

function read<T>(blob: unknown, fallback: T, fn: (bytes: Uint8Array) => T): T {
  if (!(blob instanceof Uint8Array)) return fallback;
  try {
    return fn(blob);
  } catch {
    return fallback;
  }
}

/** ZMETADATA field 5: the ZSTANZAID of the message this one replies to. */
export function quotedId(metadata: unknown): string | null {
  return read(metadata, null, (b) => textOf(decode(b), 5) ?? null);
}

/** ZMETADATA field 6: the JID that wrote the message this one replies to. */
export function quotedSender(metadata: unknown): string | null {
  return read(metadata, null, (b) => textOf(decode(b), 6) ?? null);
}

const OUTCOMES = ["answered", "missed", "failed", "declined", "answered on another device", "ongoing", "silenced", "silenced"];

export interface Call {
  video: boolean;
  outcome: string;
  seconds: number;
  participants: number;
}

/** ZMETADATA field 87 > 1: video 1, outcome 2, seconds 3, participants 5. */
export function readCall(metadata: unknown): Call | null {
  return read(metadata, null, (b) => {
    const call = bytesOf(decode(b), 87).flatMap((m) => bytesOf(decode(m), 1))[0];
    if (!call) return null;
    const f = decode(call);
    return {
      video: numbersOf(f, 1)[0] === 1,
      outcome: OUTCOMES[numbersOf(f, 2)[0] ?? 0] ?? "unknown outcome",
      seconds: numbersOf(f, 3)[0] ?? 0,
      participants: bytesOf(f, 5).length,
    };
  });
}

export function duration(seconds: number): string {
  if (seconds < 60) return `${Math.round(seconds)}s`;
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.floor(minutes / 60);
  if (hours < 48) return minutes % 60 ? `${hours}h ${minutes % 60}m` : `${hours}h`;
  return `${Math.round(hours / 24)} days`;
}

export function callText(metadata: unknown): string | null {
  const call = readCall(metadata);
  if (!call) return null;
  return [call.video ? "video" : "voice", call.outcome, call.seconds > 0 ? duration(call.seconds) : ""].filter(Boolean).join(", ");
}

/** ZRECEIPTINFO field 8: question 2, options 3 > 1, one vote per person 5 with zero-based option numbers 1. */
export function pollText(receipt: unknown): string | null {
  return read(receipt, null, (b) => {
    const poll = bytesOf(decode(b), 8)[0];
    if (!poll) return null;
    const f = decode(poll);
    const votes = bytesOf(f, 5).map((v) => numbersOf(decode(v), 1));
    const options = bytesOf(f, 3).map((o, i) => `${textOf(decode(o), 1) ?? "?"}: ${votes.filter((v) => v.includes(i)).length}`);
    const voters = votes.filter((v) => v.length > 0).length; // A withdrawn vote stays as an empty entry.
    return `${textOf(f, 2) ?? "?"}\n${options.map((o) => `- ${o}`).join("\n")}\n(${voters} voted)`;
  });
}

/** ZRECEIPTINFO field 7 > 1: sender JID 2 (absent for the user), emoji 3 (absent once removed). */
export function readReactions(receipt: unknown): { jid?: string; emoji: string }[] {
  return read(receipt, [], (b) =>
    bytesOf(decode(b), 7)
      .flatMap((list) => bytesOf(decode(list), 1))
      .flatMap((r) => {
        const f = decode(r);
        const emoji = textOf(f, 3);
        return emoji ? [{ jid: textOf(f, 2), emoji }] : [];
      }),
  );
}
