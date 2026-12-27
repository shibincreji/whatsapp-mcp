import { bytesOf, decode, textOf } from "./protobuf.js";

/**
 * Business notifications (ZMESSAGETYPE 19) keep their text in ZWAMEDIAITEM.ZMETADATA, a protobuf
 * message, not in ZTEXT. The template is at field 24 > 1: header 2, body 6, footer 7.
 */
export const BUSINESS_TYPE = 19;

/** Header, body and footer of a business notification, or null if it cannot be read. */
export function businessText(metadata: unknown): string | null {
  if (!(metadata instanceof Uint8Array)) return null;
  try {
    const template = bytesOf(decode(metadata), 24).flatMap((m) => bytesOf(decode(m), 1))[0];
    if (!template) return null;
    const parts = decode(template);
    return [2, 6, 7].map((no) => textOf(parts, no)?.trim()).filter(Boolean).join("\n") || null;
  } catch {
    return null; // The message then shows as a plain [business message].
  }
}
