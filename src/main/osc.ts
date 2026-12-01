// Minimal OSC 1.0 encoding and decoding (int, float, string, true/false/nil), and SLIP framing for TCP.

export type OscArg = number | string | boolean | null;
export interface OscMessage { address: string; args: OscArg[] }

function readString(buf: Buffer, at: number): [string, number] {
  let end = at;
  while (end < buf.length && buf[end] !== 0) end++;
  const s = buf.toString('utf8', at, end);
  return [s, (end + 4) & ~3];
}

/** Decode a message or bundle into messages. */
export function decode(buf: Buffer): OscMessage[] {
  if (buf.length >= 16 && buf.toString('ascii', 0, 7) === '#bundle') {
    const out: OscMessage[] = [];
    let at = 16;
    while (at + 4 <= buf.length) {
      const size = buf.readInt32BE(at);
      at += 4;
      out.push(...decode(buf.subarray(at, at + size)));
      at += size;
    }
    return out;
  }
  const [address, a1] = readString(buf, 0);
  if (!address.startsWith('/')) return [];
  const args: OscArg[] = [];
  if (a1 >= buf.length || buf[a1] !== 0x2c) return [{ address, args }];
  const [tags, a2] = readString(buf, a1);
  let at = a2;
  for (const t of tags.slice(1)) {
    if (t === 'i') { args.push(buf.readInt32BE(at)); at += 4; }
    else if (t === 'f') { args.push(buf.readFloatBE(at)); at += 4; }
    else if (t === 'd') { args.push(buf.readDoubleBE(at)); at += 8; }
    else if (t === 'h') { args.push(Number(buf.readBigInt64BE(at))); at += 8; }
    else if (t === 's' || t === 'S') { const [s, n] = readString(buf, at); args.push(s); at = n; }
    else if (t === 'T') args.push(true);
    else if (t === 'F') args.push(false);
    else if (t === 'N' || t === 'I') args.push(null);
    else if (t === 'b') { const n = buf.readInt32BE(at); at += 4 + ((n + 3) & ~3); args.push(null); }
    else break;
  }
  return [{ address, args }];
}

function padString(s: string): Buffer {
  const b = Buffer.from(s + '\0', 'utf8');
  return Buffer.concat([b, Buffer.alloc((4 - (b.length % 4)) % 4)]);
}

export function encode(address: string, args: OscArg[] = []): Buffer {
  let tags = ',';
  const parts: Buffer[] = [];
  for (const a of args) {
    if (typeof a === 'number' && Number.isInteger(a)) { tags += 'i'; const b = Buffer.alloc(4); b.writeInt32BE(a); parts.push(b); }
    else if (typeof a === 'number') { tags += 'f'; const b = Buffer.alloc(4); b.writeFloatBE(a); parts.push(b); }
    else if (typeof a === 'string') { tags += 's'; parts.push(padString(a)); }
    else if (a === true) tags += 'T';
    else if (a === false) tags += 'F';
    else tags += 'N';
  }
  return Buffer.concat([padString(address), padString(tags), ...parts]);
}

// ---- SLIP (OSC 1.1 over TCP) --------------------------------------------------------------------------------
const END = 0xc0, ESC = 0xdb, ESC_END = 0xdc, ESC_ESC = 0xdd;
export function slipEncode(b: Buffer): Buffer {
  const out: number[] = [END];
  for (const x of b) {
    if (x === END) out.push(ESC, ESC_END);
    else if (x === ESC) out.push(ESC, ESC_ESC);
    else out.push(x);
  }
  out.push(END);
  return Buffer.from(out);
}
/** Feed TCP data in; get whole packets out. */
export class SlipDecoder {
  private cur: number[] = [];
  private esc = false;
  push(data: Buffer): Buffer[] {
    const out: Buffer[] = [];
    for (const x of data) {
      if (this.esc) { this.cur.push(x === ESC_END ? END : x === ESC_ESC ? ESC : x); this.esc = false; }
      else if (x === ESC) this.esc = true;
      else if (x === END) { if (this.cur.length) out.push(Buffer.from(this.cur)); this.cur = []; }
      else this.cur.push(x);
    }
    return out;
  }
}
