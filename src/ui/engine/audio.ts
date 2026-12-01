// Audio output: one AudioContext per output patch (on that patch's device), and a Voice per playing audio cue.
//   file channels → input gains → crosspoints → cue output gains → main → trim → patch bus → routing → device
import { dbToGain, type CurveShape, type Db, type Patch, type Settings } from '../../shared/types';
export { Voice } from './voice';

const LEAD = 0.03; // seconds between asking to start and the first sample

// ---- patches ----------------------------------------------------------------------------------------------
export class PatchOut {
  ctx: AudioContext;
  bus: GainNode[] = [];
  private route = new Map<string, GainNode>();
  private merger!: ChannelMergerNode;
  private main!: GainNode;
  channels = 2;
  ok = true;
  error = '';
  readonly device: string;

  constructor(public patch: Patch, private settings: () => Settings) {
    this.device = patch.device;
    this.ctx = new AudioContext({ latencyHint: 'interactive', ...(patch.device ? { sinkId: patch.device } : {}) });
    this.ctx.onstatechange = () => { if (this.ctx.state === 'suspended') void this.ctx.resume().catch(() => undefined); };
    void this.ctx.resume().catch(() => undefined);
    this.build();
  }

  /** Rebuild the routing (after the patch changes). Cues keep their connections to the bus. */
  build(): void {
    const ctx = this.ctx;
    const dest = ctx.destination;
    this.channels = Math.max(1, Math.min(32, dest.maxChannelCount || 2));
    dest.channelCount = this.channels;
    dest.channelCountMode = 'explicit';
    dest.channelInterpretation = 'discrete';
    this.main?.disconnect();
    for (const g of this.route.values()) g.disconnect();
    this.route.clear();
    this.merger = ctx.createChannelMerger(this.channels);
    this.main = ctx.createGain();
    this.merger.connect(this.main).connect(dest);
    const p = this.patch;
    while (this.bus.length < p.outputs) {
      const g = ctx.createGain();
      g.channelCount = 1;
      g.channelCountMode = 'explicit';
      this.bus.push(g);
    }
    for (const b of this.bus) b.disconnect();
    for (let c = 0; c < p.outputs; c++) {
      for (let d = 0; d < this.channels; d++) {
        const lv = p.routing[`${c},${d}`];
        if (lv === undefined || lv === null) continue;
        const g = ctx.createGain();
        g.gain.value = dbToGain(lv, this.settings().minDb);
        this.bus[c].connect(g).connect(this.merger, 0, d);
        this.route.set(`${c},${d}`, g);
      }
    }
    this.main.gain.value = dbToGain(p.main, this.settings().minDb);
  }

  /** When cues started in the same moment should start (all on the same sample). */
  private when = 0;
  startTime(): number {
    if (!this.when) {
      this.when = this.ctx.currentTime + LEAD;
      setTimeout(() => (this.when = 0), 0);
    }
    return this.when;
  }

  close(): void {
    void this.ctx.close().catch(() => undefined);
  }
}

// ---- decoding ---------------------------------------------------------------------------------------------
const decoded = new Map<string, Promise<AudioBuffer>>();
/** Decode a file for a context's sample rate (cached). */
export function decode(path: string, ctx: BaseAudioContext): Promise<AudioBuffer> {
  const key = `${ctx.sampleRate}|${path}`;
  let p = decoded.get(key);
  if (!p) {
    p = window.ap.readFile(path).then((bytes) => {
      const buf = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
      return ctx.decodeAudioData(buf);
    });
    p.catch(() => decoded.delete(key));
    decoded.set(key, p);
  }
  return p;
}
export function isDecoded(path: string, ctx: BaseAudioContext): boolean {
  return decoded.has(`${ctx.sampleRate}|${path}`);
}
export function forget(path: string): void {
  for (const k of [...decoded.keys()]) if (k.endsWith('|' + path)) decoded.delete(k);
}

/** Peak envelope for drawing a waveform (all channels). */
export function peaks(buf: AudioBuffer, n = 2000): Float32Array {
  const out = new Float32Array(n);
  const len = buf.length;
  const step = Math.max(1, Math.floor(len / n));
  for (let ch = 0; ch < buf.numberOfChannels; ch++) {
    const d = buf.getChannelData(ch);
    for (let i = 0; i < n; i++) {
      let m = 0;
      const s = Math.floor((i * len) / n);
      for (let k = s; k < s + step && k < len; k += 4) {
        const v = Math.abs(d[k]);
        if (v > m) m = v;
      }
      if (m > out[i]) out[i] = m;
    }
  }
  return out;
}

// ---- fades ------------------------------------------------------------------------------------------------
/** Gain values along a fade from one level to another. */
export function fadeCurve(from: Db, to: Db, shape: CurveShape, min: number, points = 128): Float32Array {
  const g0 = dbToGain(from, min);
  const g1 = dbToGain(to, min);
  const d0 = from === null || from <= min ? min : from;
  const d1 = to === null || to <= min ? min : to;
  const out = new Float32Array(points);
  for (let i = 0; i < points; i++) {
    const t = i / (points - 1);
    let g: number;
    if (shape === 'power') g = Math.sqrt((1 - t) * g0 * g0 + t * g1 * g1);
    else {
      const p = shape === 's' ? (1 - Math.cos(Math.PI * t)) / 2 : t;
      g = Math.pow(10, (d0 + (d1 - d0) * p) / 20);
    }
    out[i] = g;
  }
  out[0] = g0;
  out[points - 1] = g1;
  return out;
}

export function ramp(param: AudioParam, ctx: BaseAudioContext, curve: Float32Array, at: number, dur: number): void {
  const now = Math.max(at, ctx.currentTime);
  param.cancelScheduledValues(now);
  param.setValueAtTime(param.value, now);
  if (dur <= 0.005) param.setValueAtTime(curve[curve.length - 1], now);
  else param.setValueCurveAtTime(curve, now, dur);
}
