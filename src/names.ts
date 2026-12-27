import { fields } from "./business.js";
import { oneLine } from "./format.js";

/** A name column's value, or undefined if it is blank. */
export function readableName(s: string | null | undefined): string | undefined {
  return oneLine(s ?? "") || undefined;
}

/** Chats with people who are not saved contacts are named after their phone number. */
export function looksLikePhone(name: string): boolean {
  return /^\+?[\d\s().-]+$/.test(name);
}

/** "+<number>" for a person's JID, or the JID itself when WhatsApp has no number for it here. */
export function phoneOrJid(jid: string, phones: ReadonlyMap<string, string>): string {
  const number = phones.get(jid) ?? /^(\d+)@s\.whatsapp\.net$/.exec(jid)?.[1];
  const digits = number?.replace(/\D/g, "");
  return digits ? `+${digits}` : jid;
}

/**
 * ZWAGROUPMEMBER.ZFIRSTNAME usually holds "+" and a base64 protobuf record instead of a name.
 * "+IAE=" is an empty record. Field 1 is the tag a member chose for that group, which is not a name.
 */
export function parseFirstName(value: string | null): { name?: string; tag?: string } {
  const encoded = /^\+([A-Za-z0-9+/]+={0,2})$/.exec(value ?? "")?.[1];
  if (encoded === undefined) return { name: readableName(value) };
  try {
    const tag = fields(Buffer.from(encoded, "base64"), 1)[0];
    return { tag: tag && readableName(new TextDecoder("utf-8", { fatal: true }).decode(tag)) };
  } catch {
    return {};
  }
}
