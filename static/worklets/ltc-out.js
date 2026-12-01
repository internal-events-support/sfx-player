// LTC (SMPTE linear timecode) generator: 80 bits per frame, biphase mark coded. Every bit starts with a change of
// level; a 1 has another change half way through. Messages: { start: frames since midnight, fps, drop } to (re)start,
// 'pause', 'resume'. Plain JS: it runs in the audio thread, outside the app's bundle.
class LtcOut extends AudioWorkletProcessor {
  constructor() {
    super();
    this.running = false;
    this.paused = false;
    this.level = 1;
    this.frame = 0;
    this.fps = 25;
    this.drop = false;
    this.bits = [];
    this.bit = 0;
    this.phase = 0; // samples into the current bit
    this.mid = false; // the half-way change of a 1 is done
    this.port.onmessage = (e) => {
      const m = e.data;
      if (m === 'pause') this.paused = true;
      else if (m === 'resume') this.paused = false;
      else if (m && typeof m.start === 'number') {
        this.frame = m.start;
        this.fps = m.fps;
        this.drop = !!m.drop;
        this.bits = this.encode(this.frame);
        this.bit = 0;
        this.phase = 0;
        this.running = true;
        this.paused = false;
      }
    };
  }

  /** Frame count to hours, minutes, seconds, frames (with drop-frame numbering at 29.97). */
  parts(n) {
    const base = Math.round(this.fps);
    if (this.drop) {
      // Skip frame numbers 0 and 1 at the start of every minute except every tenth.
      const perTen = 17982;
      const perMin = 1798;
      const d = Math.floor(n / perTen);
      const m = n % perTen;
      n += 18 * d + (m > 1 ? 2 * Math.floor((m - 2) / perMin) : 0);
    }
    const f = n % base;
    const s = Math.floor(n / base) % 60;
    const mi = Math.floor(n / (base * 60)) % 60;
    const h = Math.floor(n / (base * 3600)) % 24;
    return { h, m: mi, s, f };
  }

  encode(n) {
    const { h, m, s, f } = this.parts(n);
    const b = new Array(80).fill(0);
    const put = (at, value, count) => { for (let i = 0; i < count; i++) b[at + i] = (value >> i) & 1; };
    put(0, f % 10, 4);
    put(8, Math.floor(f / 10), 2);
    b[10] = this.drop ? 1 : 0;
    put(16, s % 10, 4);
    put(24, Math.floor(s / 10), 3);
    put(32, m % 10, 4);
    put(40, Math.floor(m / 10), 3);
    put(48, h % 10, 4);
    put(56, Math.floor(h / 10), 2);
    // Sync word.
    [0, 0, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 0, 1].forEach((v, i) => (b[64 + i] = v));
    // Polarity correction: an even number of zeros, so every frame starts at the same level.
    const zeros = b.reduce((t, v) => t + (v ? 0 : 1), 0);
    const pb = Math.round(this.fps) === 25 ? 59 : 27;
    if (zeros % 2) b[pb] = 1;
    return b;
  }

  process(_inputs, outputs) {
    const out = outputs[0][0];
    if (!out) return true;
    if (!this.running || this.paused) { out.fill(0); return true; }
    const perBit = sampleRate / (this.fps * 80);
    for (let i = 0; i < out.length; i++) {
      if (this.phase >= perBit) {
        this.phase -= perBit;
        this.bit++;
        if (this.bit >= 80) {
          this.bit = 0;
          this.frame++;
          this.bits = this.encode(this.frame);
        }
        this.level = -this.level; // every bit starts with a change
        this.mid = false;
      }
      // A 1 changes again half way through the bit.
      if (this.bits[this.bit] && !this.mid && this.phase >= perBit / 2) {
        this.level = -this.level;
        this.mid = true;
      }
      out[i] = 0.5 * this.level;
      this.phase++;
    }
    return true;
  }
}
registerProcessor('ltc-out', LtcOut);
