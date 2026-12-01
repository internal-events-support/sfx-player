// One playing audio cue. Its plan is the cue's slices (each with a play count) repeated by its play count; each
// stretch gets its own source, scheduled on the audio clock just before the previous one ends, so it's gapless.
//   source → built-in fade → file channels → input gains → crosspoints → cue outputs → main → trim → patch bus
import { dbToGain, defaultLevels, type CurveShape, type Cue, type Db, type Levels, type Settings } from '../../shared/types';
import { fadeCurve, ramp, type PatchOut } from './audio';

/** A stretch of the file and how many times it plays in a row (Infinity = until devamped). */
interface Seg { a: number; b: number; count: number }

function sCurve(from: number, to: number, n = 64): Float32Array {
  const out = new Float32Array(n);
  for (let i = 0; i < n; i++) out[i] = from + ((to - from) * (1 - Math.cos((Math.PI * i) / (n - 1)))) / 2;
  return out;
}

export class Voice {
  private segs: Seg[] = [];
  private outer = 1;
  private rate: number;
  private srcs: AudioBufferSourceNode[] = [];
  private nextTimer = 0;
  private env: GainNode;
  private splitter: ChannelSplitterNode;
  private inG: GainNode[] = [];
  private x = new Map<string, GainNode>();
  private outG: GainNode[] = [];
  private mainG: GainNode[] = [];
  private trimG: GainNode[] = [];
  /** Current levels, changed by fades (the cue's saved levels aren't). */
  live: Levels;
  private startedAt = 0; // ctx time the current schedule started
  private posAtStart = 0; // action time (seconds) at that moment
  private pausedAt = 0;
  state: 'playing' | 'paused' | 'done' = 'playing';
  onEnd: () => void = () => undefined;
  private stopTimer = 0;
  private readonly mute: boolean;

  constructor(readonly cue: Cue, readonly buffer: AudioBuffer, readonly out: PatchOut, private settings: () => Settings, opts: { mute?: boolean } = {}) {
    const ctx = out.ctx;
    this.mute = !!opts.mute;
    const nIn = buffer.numberOfChannels;
    this.live = JSON.parse(JSON.stringify(cue.levels && cue.levels.inputs.length === nIn ? cue.levels : defaultLevels(nIn, out.patch.outputs))) as Levels;
    const nOut = this.live.outputs.length;
    this.rate = Math.max(0.03, Math.min(33, cue.rate || 1));
    this.plan();
    const min = settings().minDb;
    this.env = ctx.createGain();
    this.env.channelCount = nIn;
    this.env.channelCountMode = 'explicit';
    this.env.channelInterpretation = 'discrete';
    this.splitter = ctx.createChannelSplitter(nIn);
    this.env.connect(this.splitter);
    const mono = (g: GainNode) => { g.channelCount = 1; g.channelCountMode = 'explicit'; g.channelInterpretation = 'discrete'; return g; };
    for (let o = 0; o < nOut; o++) {
      const og = mono(ctx.createGain());
      const mg = mono(ctx.createGain());
      const tg = mono(ctx.createGain());
      og.gain.value = dbToGain(this.live.outputs[o] ?? 0, min);
      mg.gain.value = dbToGain(this.live.main, min);
      tg.gain.value = this.mute ? 0 : Math.pow(10, ((cue.trim?.main ?? 0) + (cue.trim?.outputs[o] ?? 0)) / 20);
      og.connect(mg).connect(tg);
      // Auditioning through a patch with fewer outputs drops the extra ones.
      if (o < out.patch.outputs && out.bus[o]) tg.connect(out.bus[o]);
      this.outG.push(og);
      this.mainG.push(mg);
      this.trimG.push(tg);
    }
    for (let i = 0; i < nIn; i++) {
      const ig = mono(ctx.createGain());
      ig.gain.value = dbToGain(this.live.inputs[i] ?? 0, min);
      this.splitter.connect(ig, i);
      this.inG.push(ig);
      for (let o = 0; o < nOut; o++) {
        const g = mono(ctx.createGain());
        g.gain.value = dbToGain(this.live.cross[`${i},${o}`] ?? null, min);
        ig.connect(g).connect(this.outG[o]);
        this.x.set(`${i},${o}`, g);
      }
    }
  }

  // ---- the plan -------------------------------------------------------------------------------------------
  private plan(): void {
    const c = this.cue;
    const fileEnd = this.buffer.duration;
    const a0 = Math.min(Math.max(0, c.start ?? 0), fileEnd);
    const b0 = Math.max(a0 + 0.001, Math.min(c.end ?? fileEnd, fileEnd));
    const marks = [...new Set(c.slices ?? [])].sort((p, q) => p - q);
    const bounds = [a0, ...marks.filter((t) => t > a0 + 0.04 && t < b0 - 0.04), b0];
    // Counts belong to slices of the whole file, so markers outside the trim still decide which count is whose.
    const countAt = (t: number) => {
      const i = marks.filter((m) => m <= t + 1e-6).length;
      return c.sliceCounts?.[i] ?? 1;
    };
    const segs: Seg[] = [];
    for (let i = 0; i < bounds.length - 1; i++) {
      const n = countAt(bounds[i]);
      if (n === 0) continue;
      const count = n < 0 ? Infinity : Math.max(1, Math.round(n));
      const last = segs[segs.length - 1];
      // Neighbouring stretches that play once are one stretch of the file.
      if (count === 1 && last && last.count === 1 && Math.abs(last.b - bounds[i]) < 1e-6) last.b = bounds[i + 1];
      else segs.push({ a: bounds[i], b: bounds[i + 1], count });
    }
    this.segs = segs;
    this.outer = c.loop ? Infinity : Math.max(1, Math.round(c.playCount ?? 1));
  }
  private segDur(s: Seg): number {
    return (s.count * (s.b - s.a)) / this.rate;
  }
  private get passDur(): number {
    return this.segs.reduce((t, s) => t + this.segDur(s), 0);
  }
  /** Length of the whole action in seconds (Infinity while something loops forever). */
  get duration(): number {
    const p = this.passDur;
    if (!this.segs.length) return 0;
    if (!Number.isFinite(p) || !Number.isFinite(this.outer)) return Infinity;
    return p * this.outer;
  }
  /** Which pass, stretch and how far into it a position is. */
  private locate(pos: number): { pass: number; k: number; p: number } | null {
    if (!this.segs.length) return null;
    const pd = this.passDur;
    const fin = Number.isFinite(pd) && pd > 0;
    const pass = fin ? Math.floor(pos / pd) : 0;
    let p = fin ? pos - pass * pd : pos;
    for (let k = 0; k < this.segs.length; k++) {
      const d = this.segDur(this.segs[k]);
      if (p < d) return { pass, k, p };
      p -= d;
    }
    const k = this.segs.length - 1;
    return { pass, k, p: this.segDur(this.segs[k]) };
  }

  // ---- scheduling -----------------------------------------------------------------------------------------
  private clearSources(at: number): void {
    clearTimeout(this.nextTimer);
    for (const s of this.srcs) {
      s.onended = null;
      try { s.stop(at); } catch { /* not started */ }
    }
    this.srcs = [];
  }

  private scheduleSeg(pass: number, k: number, p: number, when: number): void {
    const ctx = this.out.ctx;
    if (pass >= this.outer || k >= this.segs.length) {
      this.nextTimer = window.setTimeout(() => { if (this.state === 'playing') this.finish(); }, Math.max(0, (when - ctx.currentTime) * 1000));
      return;
    }
    const s = this.segs[k];
    const len = s.b - s.a;
    const src = ctx.createBufferSource();
    src.buffer = this.buffer;
    src.playbackRate.value = this.rate;
    const offset = s.a + ((p * this.rate) % len);
    src.connect(this.env);
    if (s.count > 1) {
      src.loop = true;
      src.loopStart = s.a;
      src.loopEnd = s.b;
      src.start(when, offset);
    } else src.start(when, offset, s.b - offset);
    const segEnd = when + (this.segDur(s) - p);
    if (s.count > 1 && Number.isFinite(segEnd)) src.stop(segEnd);
    this.srcs.push(src);
    src.onended = () => { this.srcs = this.srcs.filter((x) => x !== src); };
    if (!Number.isFinite(segEnd)) return; // loops until devamped
    let nk = k + 1;
    let np = pass;
    if (nk >= this.segs.length) { nk = 0; np++; }
    const lead = Math.max(0, (segEnd - ctx.currentTime - 0.3) * 1000);
    this.nextTimer = window.setTimeout(() => { if (this.state === 'playing') this.scheduleSeg(np, nk, 0, segEnd); }, lead);
  }

  /** Built-in fade in and out, on the envelope gain. */
  private envelope(pos: number, when: number): void {
    const g = this.env.gain;
    g.cancelScheduledValues(0);
    const T = this.duration;
    const fi = Math.max(0, this.cue.fadeIn ?? 0);
    const fo = Number.isFinite(T) ? Math.min(Math.max(0, this.cue.fadeOut ?? 0), T) : 0;
    const outStart = Number.isFinite(T) ? T - fo : Infinity;
    const inEnd = Math.min(fi, outStart);
    const at = (t: number) => {
      let v = 1;
      if (fi > 0 && t < fi) v *= (1 - Math.cos((Math.PI * Math.max(0, t)) / fi)) / 2;
      if (fo > 0 && t > outStart) v *= (1 + Math.cos((Math.PI * Math.min(fo, t - outStart)) / fo)) / 2;
      return v;
    };
    g.setValueAtTime(at(pos), when);
    if (pos < inEnd) g.setValueCurveAtTime(sCurve(at(pos), at(inEnd)), when, Math.max(0.005, inEnd - pos));
    if (fo > 0 && pos < T) {
      const from = Math.max(pos, outStart, pos < inEnd ? inEnd + 0.001 : 0);
      if (T - from > 0.005) g.setValueCurveAtTime(sCurve(at(from), 0), when + (from - pos), T - from);
    }
  }

  /** Start at `pos` seconds into the action (0 = the cue's start). */
  play(pos = 0, when = this.out.startTime()): void {
    this.clearSources(when);
    this.startedAt = when;
    this.posAtStart = pos;
    this.state = 'playing';
    const loc = this.locate(pos);
    if (!loc || pos >= this.duration) { this.scheduleSeg(Infinity, 0, 0, when); return; }
    this.envelope(pos, when);
    this.scheduleSeg(loc.pass, loc.k, loc.p, when);
  }

  /** Seconds into the action. */
  elapsed(): number {
    if (this.state === 'paused') return this.pausedAt;
    const d = this.duration;
    if (this.state === 'done') return Number.isFinite(d) ? d : 0;
    return Math.max(0, Math.min(d, this.posAtStart + (this.out.ctx.currentTime - this.startedAt)));
  }

  /** Where in the file it's playing now (seconds), for the waveform. */
  filePosition(): number {
    const loc = this.locate(this.elapsed());
    if (!loc) return this.cue.start ?? 0;
    const s = this.segs[loc.k];
    return s.a + ((loc.p * this.rate) % (s.b - s.a));
  }

  pause(): void {
    if (this.state !== 'playing') return;
    this.pausedAt = this.elapsed();
    this.state = 'paused';
    this.clearSources(this.out.ctx.currentTime);
    this.env.gain.cancelScheduledValues(0);
  }

  resume(): void {
    if (this.state !== 'paused') return;
    this.play(this.pausedAt);
  }

  /**
   * Leave the loop at the end of its current time round. 'slice': the slice that's looping now; 'cue': the whole
   * cue (slices that loop forever then play once). With `stopAfter` the cue ends there. Returns the audio-clock time
   * it leaves the loop, or null if nothing was looping.
   */
  devamp(mode: 'slice' | 'cue', stopAfter = false): number | null {
    if (this.state !== 'playing') return null;
    const T = this.out.ctx.currentTime + 0.05;
    const posT = this.posAtStart + (T - this.startedAt);
    const loc = this.locate(posT);
    if (!loc) return null;
    let exitPos: number;
    if (mode === 'slice') {
      const s = this.segs[loc.k];
      if (s.count <= 1) return null;
      const lenR = (s.b - s.a) / this.rate;
      const done = Math.floor(loc.p / lenR) + 1;
      s.count = done;
      exitPos = posT - loc.p + done * lenR;
      if (stopAfter) { this.segs = this.segs.slice(0, loc.k + 1); this.outer = loc.pass + 1; }
    } else {
      if (!(this.outer > 1 || this.segs.some((s) => !Number.isFinite(s.count)))) return null;
      this.segs.forEach((s, k) => {
        if (Number.isFinite(s.count)) return;
        s.count = k === loc.k ? Math.floor(loc.p / ((s.b - s.a) / this.rate)) + 1 : 1;
      });
      this.outer = loc.pass + 1;
      exitPos = this.duration;
    }
    this.play(posT, T); // the same sound with a new plan, so it carries on seamlessly
    return this.startedAt + (exitPos - this.posAtStart);
  }

  /** Stop now, or fade the main level out over `fade` seconds first. */
  stop(fade = 0): void {
    if (this.state === 'done') return;
    if (fade > 0 && this.state === 'playing') {
      this.fadeParam('main', null, fade, 's');
      clearTimeout(this.stopTimer);
      this.stopTimer = window.setTimeout(() => this.stop(0), fade * 1000 + 20);
      return;
    }
    this.clearSources(this.out.ctx.currentTime);
    this.finish();
  }

  private finish(): void {
    if (this.state === 'done') return;
    this.state = 'done';
    clearTimeout(this.stopTimer);
    clearTimeout(this.nextTimer);
    setTimeout(() => {
      try { this.env.disconnect(); } catch { /* gone */ }
      for (const g of this.trimG) { try { g.disconnect(); } catch { /* gone */ } }
    }, 50);
    this.onEnd();
  }

  private params(key: string): AudioParam[] {
    if (key === 'main') return this.mainG.map((g) => g.gain);
    const [kind, rest] = key.split(':');
    if (kind === 'in') return this.inG[Number(rest)] ? [this.inG[Number(rest)].gain] : [];
    if (kind === 'out') return this.outG[Number(rest)] ? [this.outG[Number(rest)].gain] : [];
    if (kind === 'x') { const g = this.x.get(rest); return g ? [g.gain] : []; }
    return [];
  }

  getLive(key: string): Db {
    if (key === 'main') return this.live.main;
    const [kind, rest] = key.split(':');
    if (kind === 'in') return this.live.inputs[Number(rest)] ?? 0;
    if (kind === 'out') return this.live.outputs[Number(rest)] ?? 0;
    return this.live.cross[rest] ?? null;
  }
  private setLiveValue(key: string, v: Db): void {
    if (key === 'main') this.live.main = v;
    else {
      const [kind, rest] = key.split(':');
      if (kind === 'in') this.live.inputs[Number(rest)] = v;
      else if (kind === 'out') this.live.outputs[Number(rest)] = v;
      else this.live.cross[rest] = v;
    }
  }

  /** Fade one level to `to` dB over `dur` seconds. */
  fadeParam(key: string, to: Db, dur: number, shape: CurveShape): void {
    const from = this.getLive(key);
    const curve = fadeCurve(from, to, shape, this.settings().minDb);
    for (const p of this.params(key)) ramp(p, this.out.ctx, curve, this.out.ctx.currentTime, dur);
    this.setLiveValue(key, to);
  }

  /** Set a level at once (live editing while it plays). */
  setLevel(key: string, v: Db): void {
    const g = dbToGain(v, this.settings().minDb);
    for (const p of this.params(key)) {
      p.cancelScheduledValues(this.out.ctx.currentTime);
      p.setTargetAtTime(g, this.out.ctx.currentTime, 0.01);
    }
    this.setLiveValue(key, v);
  }

  setTrim(main: number, outs: number[]): void {
    if (this.mute) return;
    this.trimG.forEach((g, o) => g.gain.setTargetAtTime(Math.pow(10, (main + (outs[o] ?? 0)) / 20), this.out.ctx.currentTime, 0.01));
  }
}
