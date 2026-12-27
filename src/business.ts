/**
 * Business notifications (ZMESSAGETYPE 19) keep their text in ZWAMEDIAITEM.ZMETADATA, a protobuf
 * message, not in ZTEXT. The template is at field 24 > 1: header 2, body 6, footer 7.
 */
export const BUSINESS_TYPE = 19;

/** Return the contents of every length-delimited field with this number. Throws on malformed data. */
export function fields(buf: Uint8Array, wanted: number): Uint8Array[] {
  const found: Uint8Array[] = [];
  let pos = 0;
  const varint = (): number => {
    let value = 0;
    for (let i = 0; i < 10; i++) {
      const byte = buf[pos++];
      if (byte === undefined) break;
      value += (byte & 0x7f) * 2 ** (7 * i);
      if (byte < 0x80) return value;
    }
    throw new Error("malformed varint");
  };
  while (pos < buf.length) {
    const key = varint();
    const wire = key % 8;
    if (wire === 0) varint();
    else if (wire === 1) pos += 8;
    else if (wire === 5) pos += 4;
    else if (wire === 2) {
      const length = varint();
      if (pos + length > buf.length) throw new Error("malformed length");
      if (Math.floor(key / 8) === wanted) found.push(buf.subarray(pos, pos + length));
      pos += length;
    } else throw new Error("unsupported wire type");
  }
  if (pos !== buf.length) throw new Error("truncated field");
  return found;
}

/** Header, body and footer of a business notification, or null if it cannot be read. */
export function businessText(metadata: unknown): string | null {
  if (!(metadata instanceof Uint8Array)) return null;
  try {
    const template = fields(metadata, 24).flatMap((m) => fields(m, 1))[0];
    if (!template) return null;
    const decoder = new TextDecoder("utf-8", { fatal: true });
    const parts = [2, 6, 7].flatMap((n) => fields(template, n).map((v) => decoder.decode(v).trim()));
    return parts.filter(Boolean).join("\n") || null;
  } catch {
    return null; // The message then shows as a plain [business message].
  }
}
