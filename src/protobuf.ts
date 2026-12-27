/** A decoded protobuf field: a number for varints, bytes for strings and nested messages. Fixed-width fields are skipped. */
export interface Field {
  no: number;
  value: number | Uint8Array;
}

/** Decode one protobuf message without a schema. Throws on malformed data. */
export function decode(buf: Uint8Array): Field[] {
  const found: Field[] = [];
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
    const no = Math.floor(key / 8);
    const wire = key % 8;
    if (wire === 0) found.push({ no, value: varint() });
    else if (wire === 1) pos += 8;
    else if (wire === 5) pos += 4;
    else if (wire === 2) {
      const length = varint();
      if (pos + length > buf.length) throw new Error("malformed length");
      found.push({ no, value: buf.subarray(pos, pos + length) });
      pos += length;
    } else throw new Error("unsupported wire type");
  }
  if (pos !== buf.length) throw new Error("truncated field");
  return found;
}

export function bytesOf(fields: Field[], no: number): Uint8Array[] {
  return fields.flatMap((f) => (f.no === no && typeof f.value !== "number" ? [f.value] : []));
}

export function numbersOf(fields: Field[], no: number): number[] {
  return fields.flatMap((f) => (f.no === no && typeof f.value === "number" ? [f.value] : []));
}

const utf8 = new TextDecoder("utf-8", { fatal: true });

export function textOf(fields: Field[], no: number): string | undefined {
  const bytes = bytesOf(fields, no)[0];
  return bytes && utf8.decode(bytes);
}
