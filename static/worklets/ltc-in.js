// LTC (SMPTE linear timecode) reader. Finds the level changes in the input, sorts the gaps between them into whole
// bits (a 0) and half bits (two make a 1), and looks for the sync word that ends every 80-bit frame. Posts
// { h, m, s, f, drop, fps } for every frame read. Plain JS: it runs in the audio thread.
const SYNC = [0, 0, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 0, 1];

class LtcIn extends AudioWorkletProcessor {
  constructor() {
    super();
    this.high = false;
    this.since = 0; // samples since the last change
    this.period = 0; // estimated samples per bit
    this.halfPending = false;
    this.bits = [];
    this.lastFrameAt = 0;
    this.count = 0;
  }

  bit(v) {
    this.bits.push(v);
    if (this.bits.length > 80) this.bits.shift();
    if (this.bits.length < 80) return;
    for (let i = 0; i < 16; i++) if (this.bits[64 + i] !== SYNC[i]) return;
    const b = this.bits;
    const val = (at, n) => { let x = 0; for (let i = 0; i < n; i++) x |= b[at + i] << i; return x; };
    const f = val(0, 4) + 10 * val(8, 2);
    const s = val(16, 4) + 10 * val(24, 3);
    const m = val(32, 4) + 10 * val(40, 3);
    const h = val(48, 4) + 10 * val(56, 2);
    if (f > 29 || s > 59 || m > 59 || h > 23) return;
    // Frame rate from the bit length.
    const raw = sampleRate / this.period / 80;
    const fps = [24, 25, 29.97, 30].reduce((a, c) => (Math.abs(c - raw) < Math.abs(a - raw) ? c : a), 25);
    this.port.postMessage({ h, m, s, f, drop: !!b[10], fps });
  }

  process(inputs) {
    const ch = inputs[0] && inputs[0][0];
    if (!ch) return true;
    for (let i = 0; i < ch.length; i++) {
      this.since++;
      const x = ch[i];
      // A change of level, with a little hysteresis against noise.
      const flip = this.high ? x < -0.02 : x > 0.02;
      if (!flip) continue;
      this.high = !this.high;
      const gap = this.since;
      this.since = 0;
      if (!this.period) { this.period = gap; continue; }
      if (gap > this.period * 0.75) {
        // A whole bit: a 0 (and a lone half before it was noise).
        if (gap < this.period * 1.6) {
          this.period = this.period * 0.9 + gap * 0.1;
          this.halfPending = false;
          this.bit(0);
        } else {
          // Far too long: lost the signal; start learning again.
          this.period = gap > 0 && gap < sampleRate / 400 ? gap : 0;
          this.halfPending = false;
          this.bits = [];
        }
      } else if (gap > this.period * 0.25) {
        // Half a bit: two of them make a 1.
        this.period = this.period * 0.9 + gap * 2 * 0.1;
        if (this.halfPending) { this.halfPending = false; this.bit(1); } else this.halfPending = true;
      }
    }
    return true;
  }
}
registerProcessor('ltc-in', LtcIn);
