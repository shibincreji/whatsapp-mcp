import type { Db } from "./db.js";
import { oneLine } from "./format.js";
import { decode, textOf } from "./protobuf.js";
import type { People } from "./snapshot.js";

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
    return { tag: readableName(textOf(decode(Buffer.from(encoded, "base64")), 1)) };
  } catch {
    return {};
  }
}

export interface ResolvedName {
  /** The name on its own, or the number when there is no name. */
  name: string;
  /** The name with the number after it, for people who are not saved contacts. */
  label: string;
  source: "contact" | "business" | "profile" | "number";
}

export type NameResolver = (jids: (string | null)[], chatName?: string | null) => ResolvedName;

const resolvers = new WeakMap<Db, NameResolver>();

/**
 * The one place that decides what a person or business is called, cached for each snapshot. In order:
 * 1. Saved contact: the chat name WhatsApp stored, unless that is only a number, then the contacts database.
 * 2. Business name checked by WhatsApp.
 * 3. A name people chose themselves, marked "~" as in WhatsApp because anyone can pick any name:
 *    an unchecked business name, then a profile name.
 * 4. The number, or the raw JID when WhatsApp has no number here.
 * Pass every JID known for the person, because each source may use the phone JID or the @lid one.
 */
export function nameResolver(db: Db, people: People): NameResolver {
  const existing = resolvers.get(db);
  if (existing) return existing;

  const profile = db.prepare<[string], { name: string | null }>("SELECT ZPUSHNAME AS name FROM ZWAPROFILEPUSHNAME WHERE ZJID = ?");
  const partner = db.prepare<[string, string], { name: string | null; jid: string | null; other: string | null }>(
    `SELECT ZPARTNERNAME AS name, ZCONTACTJID AS jid, ZCONTACTIDENTIFIER AS other FROM ZWACHATSESSION
      WHERE (ZCONTACTJID = ? OR ZCONTACTIDENTIFIER = ?) AND ZSESSIONTYPE = 0`,
  );
  const cache = new Map<string, ResolvedName>();

  const resolve: NameResolver = (jids, chatName) => {
    const known = jids.filter((jid) => jid !== null);
    const key = known.join(" ");
    const hit = cache.get(key);
    if (hit && key) return hit;

    let stored = readableName(chatName);
    let ids = known;
    if (chatName === undefined && known[0]) {
      const chat = partner.get(known[0], known[0]);
      stored = readableName(chat?.name);
      ids = [...new Set([...known, chat?.jid, chat?.other].filter((jid) => jid != null))];
    }
    const first = (find: (jid: string) => string | null | undefined): string | undefined => {
      for (const jid of ids) {
        const name = readableName(find(jid));
        if (name) return name;
      }
      return undefined;
    };
    const storedIsPhone = stored !== undefined && looksLikePhone(stored);
    const phone = first((jid) => {
      const found = phoneOrJid(jid, people.phones);
      return found === jid ? undefined : found;
    });
    const number = (storedIsPhone ? stored : phone) ?? ids[0] ?? "";
    const business = ids.map((jid) => people.businesses.get(jid)).find((b) => b !== undefined && readableName(b.name) !== undefined);

    const saved = (storedIsPhone ? undefined : stored) ?? first((jid) => people.names.get(jid));
    const own = readableName(business?.name) ?? first((jid) => profile.get(jid)?.name);
    let result: ResolvedName;
    if (saved) result = { name: saved, label: saved, source: "contact" };
    else if (own) {
      const name = business?.verified ? own : `~${own}`;
      result = { name, label: number ? `${name} (${number})` : name, source: business ? "business" : "profile" };
    } else result = { name: number, label: number, source: "number" };
    if (key) cache.set(key, result);
    return result;
  };
  resolvers.set(db, resolve);
  return resolve;
}
