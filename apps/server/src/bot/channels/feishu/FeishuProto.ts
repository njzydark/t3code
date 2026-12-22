export interface FeishuProtoHeader {
  readonly key: string;
  readonly value: string;
}

export interface FeishuProtoFrame {
  readonly seqId: bigint;
  readonly logId: bigint;
  readonly service: number;
  readonly method: number;
  readonly headers: ReadonlyArray<FeishuProtoHeader>;
  readonly payloadEncoding: string;
  readonly payloadType: string;
  readonly payload: Uint8Array;
  readonly logIdNew?: string | undefined;
}

export const FEISHU_FRAME_METHOD_CONTROL = 0;
export const FEISHU_FRAME_METHOD_DATA = 1;

const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder("utf-8");

function encodeVarint(value: bigint, out: Array<number>): void {
  let v = BigInt.asUintN(64, value);
  while (v >= 0x80n) {
    out.push(Number((v & 0x7fn) | 0x80n));
    v >>= 7n;
  }
  out.push(Number(v));
}

function decodeVarint(
  buf: Uint8Array,
  offset: number,
): { readonly value: bigint; readonly next: number } {
  let result = 0n;
  let shift = 0n;
  let pos = offset;
  while (pos < buf.length) {
    const byte = buf[pos]!;
    pos += 1;
    result |= BigInt(byte & 0x7f) << shift;
    if ((byte & 0x80) === 0) {
      return { value: result, next: pos };
    }
    shift += 7n;
    if (shift > 63n) {
      throw new Error("Feishu pbbp2 varint overflow");
    }
  }
  throw new Error("Unexpected EOF while reading Feishu pbbp2 varint");
}

function encodeTag(fieldNumber: number, wireType: number, out: Array<number>): void {
  encodeVarint(BigInt((fieldNumber << 3) | wireType), out);
}

function encodeBytesField(fieldNumber: number, bytes: Uint8Array, out: Array<number>): void {
  if (bytes.byteLength === 0) return;
  encodeTag(fieldNumber, 2, out);
  encodeVarint(BigInt(bytes.byteLength), out);
  for (let i = 0; i < bytes.byteLength; i++) {
    out.push(bytes[i]!);
  }
}

function encodeStringField(fieldNumber: number, value: string, out: Array<number>): void {
  if (value.length === 0) return;
  encodeBytesField(fieldNumber, textEncoder.encode(value), out);
}

function encodeHeader(header: FeishuProtoHeader): Uint8Array {
  const out: Array<number> = [];
  encodeStringField(1, header.key, out);
  encodeStringField(2, header.value, out);
  return new Uint8Array(out);
}

function decodeHeader(bytes: Uint8Array): FeishuProtoHeader {
  let key = "";
  let value = "";
  let pos = 0;
  while (pos < bytes.length) {
    const tag = decodeVarint(bytes, pos);
    pos = tag.next;
    const field = Number(tag.value >> 3n);
    const wire = Number(tag.value & 7n);
    if (wire === 2) {
      const len = decodeVarint(bytes, pos);
      const end = len.next + Number(len.value);
      const slice = bytes.subarray(len.next, end);
      if (field === 1) key = textDecoder.decode(slice);
      else if (field === 2) value = textDecoder.decode(slice);
      pos = end;
    } else if (wire === 0) {
      pos = decodeVarint(bytes, pos).next;
    } else if (wire === 1) {
      pos += 8;
    } else if (wire === 5) {
      pos += 4;
    } else {
      throw new Error(`Unsupported wire type ${wire} in Feishu header`);
    }
  }
  return { key, value };
}

export function encodeFeishuFrame(frame: FeishuProtoFrame): Uint8Array {
  const out: Array<number> = [];
  if (frame.seqId !== 0n) {
    encodeTag(1, 0, out);
    encodeVarint(frame.seqId, out);
  }
  if (frame.logId !== 0n) {
    encodeTag(2, 0, out);
    encodeVarint(frame.logId, out);
  }
  if (frame.service !== 0) {
    encodeTag(3, 0, out);
    encodeVarint(BigInt(frame.service), out);
  }
  if (frame.method !== 0) {
    encodeTag(4, 0, out);
    encodeVarint(BigInt(frame.method), out);
  }
  for (const header of frame.headers) {
    const encoded = encodeHeader(header);
    encodeTag(5, 2, out);
    encodeVarint(BigInt(encoded.byteLength), out);
    for (let i = 0; i < encoded.byteLength; i++) {
      out.push(encoded[i]!);
    }
  }
  encodeStringField(6, frame.payloadEncoding, out);
  encodeStringField(7, frame.payloadType, out);
  encodeBytesField(8, frame.payload, out);
  if (frame.logIdNew) {
    encodeStringField(9, frame.logIdNew, out);
  }
  return new Uint8Array(out);
}

export function decodeFeishuFrame(bytes: Uint8Array): FeishuProtoFrame {
  let seqId = 0n;
  let logId = 0n;
  let service = 0;
  let method = 0;
  const headers: Array<FeishuProtoHeader> = [];
  let payloadEncoding = "";
  let payloadType = "";
  let payload: Uint8Array = new Uint8Array();
  let logIdNew: string | undefined;

  let pos = 0;
  while (pos < bytes.length) {
    const tag = decodeVarint(bytes, pos);
    pos = tag.next;
    const field = Number(tag.value >> 3n);
    const wire = Number(tag.value & 7n);
    if (wire === 0) {
      const val = decodeVarint(bytes, pos);
      pos = val.next;
      if (field === 1) seqId = val.value;
      else if (field === 2) logId = val.value;
      else if (field === 3) service = Number(BigInt.asIntN(32, val.value));
      else if (field === 4) method = Number(BigInt.asIntN(32, val.value));
    } else if (wire === 2) {
      const len = decodeVarint(bytes, pos);
      const end = len.next + Number(len.value);
      const slice = bytes.slice(len.next, end);
      if (field === 5) headers.push(decodeHeader(slice));
      else if (field === 6) payloadEncoding = textDecoder.decode(slice);
      else if (field === 7) payloadType = textDecoder.decode(slice);
      else if (field === 8) payload = slice;
      else if (field === 9) logIdNew = textDecoder.decode(slice);
      pos = end;
    } else if (wire === 1) {
      pos += 8;
    } else if (wire === 5) {
      pos += 4;
    } else {
      throw new Error(`Unsupported wire type ${wire} in Feishu frame`);
    }
  }

  return {
    seqId,
    logId,
    service,
    method,
    headers,
    payloadEncoding,
    payloadType,
    payload,
    ...(logIdNew !== undefined ? { logIdNew } : {}),
  };
}

export function getFeishuHeader(frame: FeishuProtoFrame, key: string): string | undefined {
  return frame.headers.find((h) => h.key === key)?.value;
}

/** Reassemble multi-part Feishu pbbp2 data frames keyed by message_id. */
export class FeishuFrameAssembler {
  private readonly chunks = new Map<
    string,
    { readonly parts: Array<Uint8Array | undefined>; readonly expiresAtMs: number }
  >();

  push(frame: FeishuProtoFrame, nowMs: number): Uint8Array | null {
    const sumRaw = getFeishuHeader(frame, "sum");
    const seqRaw = getFeishuHeader(frame, "seq");
    const msgId = getFeishuHeader(frame, "message_id");
    const sum = sumRaw ? Number.parseInt(sumRaw, 10) : 1;
    const seq = seqRaw ? Number.parseInt(seqRaw, 10) : 0;
    if (!Number.isFinite(sum) || sum <= 1 || !msgId) {
      return frame.payload;
    }
    this.sweep(nowMs);
    let entry = this.chunks.get(msgId);
    if (!entry) {
      entry = { parts: Array.from({ length: sum }), expiresAtMs: nowMs + 30_000 };
      this.chunks.set(msgId, entry);
    }
    if (seq >= 0 && seq < entry.parts.length) {
      entry.parts[seq] = frame.payload;
    }
    if (entry.parts.some((p) => p === undefined)) {
      return null;
    }
    this.chunks.delete(msgId);
    const totalLength = entry.parts.reduce((acc, part) => acc + (part?.byteLength ?? 0), 0);
    const merged = new Uint8Array(totalLength);
    let offset = 0;
    for (const part of entry.parts) {
      if (!part) continue;
      merged.set(part, offset);
      offset += part.byteLength;
    }
    return merged;
  }

  private sweep(nowMs: number): void {
    for (const [key, value] of this.chunks) {
      if (value.expiresAtMs <= nowMs) {
        this.chunks.delete(key);
      }
    }
  }
}
