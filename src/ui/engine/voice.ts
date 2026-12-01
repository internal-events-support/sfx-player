// One playing audio cue. Its plan is the cue's slices (each with a play count) repeated by its play count.
//   source → built-in fade → file channels → input gains → crosspoints → cue outputs → main → trim → patch bus
//
// Positions inside the voice are in seconds of the file's content, so the rate can change while it plays (rate
// fades, live rate changes): the clock advances content at the current rate.
//
// Two kinds of source:
// - a decoded buffer: each stretch gets its own buffer source, scheduled on the audio clock just before the
//   previous one ends, so it's gapless and sample-accurate;
// - a streamed file (long files, so they aren't held in memory): one media element that follows the same plan,
//   seeking at loop points.
import { dbToGain, defaultLevels, type CurveShape, type Cue, type Db, type Levels, type Settings } from '../../shared/types';
import { fadeCurve, ramp, type PatchOut } from './audio';

/** A stretch of the file and how many times it plays in a row (Infinity = until devamped). */
interface Seg { a: number; b: number; count: number }

/** A long file played from disk instead of from memory. */
export interface Streamed { media: HTMLAudioElement; duration: number; channels: number }

function sCurve(from: number, to: number, n = 64): Float32Array {
  const out = new Float32Array(n);
  for (let i = 0; i < n; i++) out[i] = from + ((to - from) * (1 - Math.cos((Math.PI * i) / (n - 1)))) / 2;
  return out;
}

export class Voice {
  private segs: Seg[] = [];
  private outer = 1;
  private rate: number;
  private readonly fileLen: number;
  private readonly buffer: AudioBuffer | null;
  private readonly stream: Streamed | null;
  private mediaNode: MediaElementAudioSourceNode | null = null;
  private srcs: AudioBufferSourceNode[] = [];
  /** The buffer source playing now, where its stretch ends (content seconds) and what comes after it. */
  private cur: { src: AudioBufferSourceNode; endContent: number; looping: boolean; next: [number, number] } | null = null;
  private nextTimer = 0;
  private watchTimer = 0;
  private rateTimer = 0;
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
  private posAtStart = 0; // content position at that moment
  private pausedAt = 0; // content position while paused
  state: 'playing' | 'paused' | 'done' = 'playing';
  onEnd: () => void = () => undefined;
  private stopTimer = 0;
  /** The level fade in progress (from a Fade cue or a stop), for showing it: audio clock start, length, direction. */
  private levelFade: { t0: number; dur: number; out: boolean; stopping: boolean } | null = null;
  private readonly mute: boolean;

  constructor(readonly cue: Cue, source: AudioBuffer | Streamed, readonly out: PatchOut, private settings: () => Settings, opts: { mute?: boolean } = {}) {
    const ctx = out.ctx;
    this.mute = !!opts.mute;
    this.buffer = source instanceof AudioBuffer ? source : null;
    this.stream = source instanceof AudioBuffer ? null : source;
    this.fileLen = this.buffer ? this.buffer.duration : this.stream!.duration;
    const nIn = this.buffer ? this.buffer.numberOfChannels : this.stream!.channels;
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
    if (this.stream) {
      this.stream.media.preservesPitch = false;
      this.mediaNode = ctx.createMediaElementSource(this.stream.media);
      this.mediaNode.connect(this.env);
    }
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

  /** Streamed from disk rather than decoded into memory. */
  get streamed(): boolean {
    return !!this.stream;
  }

  // ---- the plan (in content seconds) ----------------------------------------------------------------------
  private plan(): void {
    const c = this.cue;
    const a0 = Math.min(Math.max(0, c.start ?? 0), this.fileLen);
    const b0 = Math.max(a0 + 0.001, Math.min(c.end ?? this.fileLen, this.fileLen));
    const marks = [...new Set(c.slices ?? [])].sort((p, q) => p - q);
    const bounds = [a0, ...marks.filter((t) => t > a0 + 0.04 && t < b0 - 0.04), b0];
    // Counts belong to slices of the whole file, so markers outside the trim still decide which count is whose.
    const countAt = (t: number) => c.sliceCounts?.[marks.filter((m) => m <= t + 1e-6).length] ?? 1;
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
  private segContent(s: Seg): number {
    return s.count * (s.b - s.a);
  }
  private get passContent(): number {
    return this.segs.reduce((t, s) => t + this.segContent(s), 0);
  }
  private get totalContent(): number {
    const p = this.passContent;
    if (!this.segs.length) return 0;
    if (!Number.isFinite(p) || !Number.isFinite(this.outer)) return Infinity;
    return p * this.outer;
  }
  /** Seconds the whole action lasts at the current rate (Infinity while something loops forever). */
  get duration(): number {
    return this.totalContent / this.rate;
  }
  /** Which pass, stretch and how far into it a content position is. */
  private locate(pos: number): { pass: number; k: number; p: number } | null {
    if (!this.segs.length) return null;
    const pd = this.passContent;
    const fin = Number.isFinite(pd) && pd > 0;
    const pass = fin ? Math.floor(pos / pd) : 0;
    let p = fin ? pos - pass * pd : pos;
    for (let k = 0; k < this.segs.length; k++) {
      const d = this.segContent(this.segs[k]);
      if (p < d) return { pass, k, p };
      p -= d;
    }
    const k = this.segs.length - 1;
    return { pass, k, p: this.segContent(this.segs[k]) };
  }
  private fileAt(content: number): number {
    const loc = this.locate(content);
    if (!loc) return this.cue.start ?? 0;
    const s = this.segs[loc.k];
    return s.a + (loc.p % (s.b - s.a));
  }
  /** Content position now. */
  private contentNow(): number {
    if (this.state === 'paused') return this.pausedAt;
    const t = this.totalContent;
    if (this.state === 'done') return Number.isFinite(t) ? t : 0;
    return Math.max(0, Math.min(t, this.posAtStart + (this.out.ctx.currentTime - this.startedAt) * this.rate));
  }

  // ---- scheduling -----------------------------------------------------------------------------------------
  private clearSources(at: number): void {
    clearTimeout(this.nextTimer);
    clearInterval(this.watchTimer);
    for (const s of this.srcs) {
      s.onended = null;
      try { s.stop(at); } catch { /* not started */ }
    }
    this.srcs = [];
    this.cur = null;
    if (this.stream) this.stream.media.pause();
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
    const offset = s.a + (p % len);
    src.connect(this.env);
    const looping = s.count > 1;
    if (looping) {
      src.loop = true;
      src.loopStart = s.a;
      src.loopEnd = s.b;
      src.start(when, offset);
    } else src.start(when, offset, s.b - offset);
    const contentAtWhen = this.posAtStart + (when - this.startedAt) * this.rate;
    const endContent = contentAtWhen + (this.segContent(s) - p);
    let nk = k + 1;
    let np = pass;
    if (nk >= this.segs.length) { nk = 0; np++; }
    this.srcs.push(src);
    this.cur = { src, endContent, looping, next: [np, nk] };
    src.onended = () => { this.srcs = this.srcs.filter((x) => x !== src); };
    this.armNext(when);
  }

  /** Schedule what follows the current stretch, just before it ends, at the current rate. */
  private armNext(from: number): void {
    clearTimeout(this.nextTimer);
    const c = this.cur;
    if (!c || !Number.isFinite(c.endContent)) return; // loops until devamped
    const ctx = this.out.ctx;
    const endAt = this.startedAt + (c.endContent - this.posAtStart) / this.rate;
    if (c.looping) c.src.stop(endAt);
    const lead = Math.max(0, (endAt - ctx.currentTime - 0.3) * 1000);
    void from;
    this.nextTimer = window.setTimeout(() => {
      if (this.state !== 'playing' || this.cur !== c) return;
      const t = this.startedAt + (c.endContent - this.posAtStart) / this.rate;
      this.scheduleSeg(c.next[0], c.next[1], 0, t);
    }, lead);
  }

  /** Streams follow the clock: the element plays, and is moved whenever the plan says it should be elsewhere. */
  private playStream(when: number): void {
    const m = this.stream!.media;
    const ctx = this.out.ctx;
    m.playbackRate = this.rate;
    m.currentTime = this.fileAt(this.posAtStart);
    const go = () => { if (this.state === 'playing') void m.play().catch(() => undefined); };
    const wait = Math.max(0, (when - ctx.currentTime) * 1000);
    if (wait > 1) setTimeout(go, wait); else go();
    clearInterval(this.watchTimer);
    this.watchTimer = window.setInterval(() => {
      if (this.state !== 'playing') return;
      const c = this.contentNow();
      if (c >= this.totalContent) { this.clearSources(ctx.currentTime); this.finish(); return; }
      const want = this.fileAt(c);
      // A loop or the next slice: jump there. Small drift is left alone.
      if (Math.abs(m.currentTime - want) > 0.2) m.currentTime = want;
      if (m.paused && ctx.currentTime >= when) void m.play().catch(() => undefined);
    }, 10);
  }

  /** Built-in fade in and out, on the envelope gain (in real seconds at the current rate). */
  private envelope(content: number, when: number): void {
    const g = this.env.gain;
    g.cancelScheduledValues(0);
    const pos = content / this.rate;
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

  /** Start at `pos` seconds into the action (at the current rate; 0 = the cue's start). */
  play(pos = 0, when = this.out.startTime()): void {
    this.playContent(pos * this.rate, when);
  }

  private playContent(content: number, when: number): void {
    this.clearSources(when);
    this.startedAt = when;
    this.posAtStart = content;
    this.state = 'playing';
    const loc = this.locate(content);
    if (!loc || content >= this.totalContent) { this.scheduleSeg(Infinity, 0, 0, when); return; }
    this.envelope(content, when);
    if (this.stream) this.playStream(when);
    else this.scheduleSeg(loc.pass, loc.k, loc.p, when);
  }

  /** Seconds into the action, at the current rate. */
  elapsed(): number {
    return this.contentNow() / this.rate;
  }

  /** Where in the file it's playing now (seconds), for the waveform. */
  filePosition(): number {
    return this.fileAt(this.contentNow());
  }

  pause(): void {
    if (this.state !== 'playing') return;
    this.pausedAt = this.contentNow();
    this.state = 'paused';
    clearInterval(this.rateTimer);
    this.clearSources(this.out.ctx.currentTime);
    this.env.gain.cancelScheduledValues(0);
  }

  resume(): void {
    if (this.state !== 'paused') return;
    this.playContent(this.pausedAt, this.out.startTime());
  }

  /** Change the rate (and pitch) now, carrying on from where it is. */
  setRate(r: number, glide = 0.02): void {
    r = Math.max(0.03, Math.min(33, r));
    if (this.state !== 'playing') { if (this.state === 'paused') this.rate = r; return; }
    const ctx = this.out.ctx;
    const T = ctx.currentTime + glide;
    const content = this.posAtStart + (T - this.startedAt) * this.rate;
    for (const s of this.srcs) {
      s.playbackRate.cancelScheduledValues(ctx.currentTime);
      s.playbackRate.setValueAtTime(s.playbackRate.value, ctx.currentTime);
      s.playbackRate.linearRampToValueAtTime(r, T);
    }
    this.rate = r;
    this.posAtStart = content;
    this.startedAt = T;
    if (this.stream) this.stream.media.playbackRate = r;
    if (this.cur) this.armNext(T);
    this.envelope(content, T);
  }

  /** Fade the rate to `to` over `dur` seconds. */
  fadeRate(to: number, dur: number, shape: CurveShape): void {
    clearInterval(this.rateTimer);
    const from = this.rate;
    if (dur <= 0.05) return this.setRate(to);
    const t0 = performance.now();
    this.rateTimer = window.setInterval(() => {
      if (this.state !== 'playing') return;
      const t = Math.min(1, (performance.now() - t0) / 1000 / dur);
      const p = shape === 'linear' ? t : (1 - Math.cos(Math.PI * t)) / 2;
      this.setRate(from + (to - from) * p, 0.05);
      if (t >= 1) clearInterval(this.rateTimer);
    }, 50);
  }

  /**
   * Leave the loop at the end of its current time round. 'slice': the slice that's looping now; 'cue': the whole
   * cue (slices that loop forever then play once). With `stopAfter` the cue ends there. Returns the audio-clock time
   * it leaves the loop, or null if nothing was looping.
   */
  devamp(mode: 'slice' | 'cue', stopAfter = false): number | null {
    if (this.state !== 'playing') return null;
    const T = this.out.ctx.currentTime + 0.05;
    const posT = this.posAtStart + (T - this.startedAt) * this.rate;
    const loc = this.locate(posT);
    if (!loc) return null;
    let exit: number;
    if (mode === 'slice') {
      const s = this.segs[loc.k];
      if (s.count <= 1) return null;
      const len = s.b - s.a;
      const done = Math.floor(loc.p / len) + 1;
      s.count = done;
      exit = posT - loc.p + done * len;
      if (stopAfter) { this.segs = this.segs.slice(0, loc.k + 1); this.outer = loc.pass + 1; }
    } else {
      if (!(this.outer > 1 || this.segs.some((s) => !Number.isFinite(s.count)))) return null;
      this.segs.forEach((s, k) => {
        if (Number.isFinite(s.count)) return;
        s.count = k === loc.k ? Math.floor(loc.p / (s.b - s.a)) + 1 : 1;
      });
      this.outer = loc.pass + 1;
      exit = this.totalContent;
    }
    this.playContent(posT, T); // the same sound with a new plan, so it carries on seamlessly
    return this.startedAt + (exit - this.posAtStart) / this.rate;
  }

  /** Stop now, or fade the main level out over `fade` seconds first. */
  stop(fade = 0): void {
    if (this.state === 'done') return;
    if (fade > 0 && this.state === 'playing') {
      // Already fading out to stop: let that fade finish rather than start another from silence.
      const f = this.levelFade;
      if (f?.stopping && this.out.ctx.currentTime < f.t0 + f.dur) return;
      this.fadeParam('main', null, fade, 's');
      this.markStopping();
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
    clearInterval(this.watchTimer);
    clearInterval(this.rateTimer);
    setTimeout(() => {
      try { this.env.disconnect(); } catch { /* gone */ }
      for (const g of this.trimG) { try { g.disconnect(); } catch { /* gone */ } }
      if (this.stream) {
        // Let go of the file.
        try { this.mediaNode?.disconnect(); } catch { /* gone */ }
        this.stream.media.removeAttribute('src');
        this.stream.media.load();
      }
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
  fadeParam(key: string, to: Db, dur: number, shape: CurveShape, custom?: { t: number; v: number }[]): void {
    const from = this.getLive(key);
    const curve = fadeCurve(from, to, shape, this.settings().minDb, 128, custom);
    for (const p of this.params(key)) ramp(p, this.out.ctx, curve, this.out.ctx.currentTime, dur);
    this.setLiveValue(key, to);
    // The main level says which way the fade goes; other levels only count when main isn't fading.
    const out = to === null || (from !== null && to < from);
    if (dur > 0 && (key === 'main' || !this.levelFade || this.out.ctx.currentTime >= this.levelFade.t0 + this.levelFade.dur)) {
      this.levelFade = { t0: this.out.ctx.currentTime, dur, out, stopping: false };
    }
  }

  /** The fade in progress will stop this cue when it ends. */
  markStopping(): void {
    if (this.levelFade) { this.levelFade.stopping = true; this.levelFade.out = true; }
  }

  /**
   * The fade this voice is in now, if any: a Fade cue or a stop fading it, or its own fade in or out. `left` is
   * seconds to go and `progress` 0 to 1.
   */
  fadeStatus(): { kind: 'in' | 'out' | 'stop'; left: number; progress: number } | null {
    if (this.state !== 'playing') return null;
    const now = this.out.ctx.currentTime;
    const f = this.levelFade;
    if (f && now < f.t0 + f.dur) return { kind: f.stopping ? 'stop' : f.out ? 'out' : 'in', left: f.t0 + f.dur - now, progress: Math.max(0, (now - f.t0) / f.dur) };
    return builtInFade(this.cue, this.elapsed(), this.duration);
  }

  /** Set a level at once (live editing while it plays). */
  setLevel(key: string, v: Db): void {
    const g = dbToGain(v, this.settings().minDb);
    if (key === 'main') this.levelFade = null;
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

/** An audio cue's own fade in or out at `t` seconds into its action of `T`, if it's in one. */
export function builtInFade(cue: Cue, t: number, T: number): { kind: 'in' | 'out'; left: number; progress: number } | null {
  const fi = Math.max(0, cue.fadeIn ?? 0);
  const fo = Number.isFinite(T) ? Math.min(Math.max(0, cue.fadeOut ?? 0), T) : 0;
  if (fi > 0 && t >= 0 && t < fi) return { kind: 'in', left: fi - t, progress: t / fi };
  if (fo > 0 && t > T - fo && t < T) return { kind: 'out', left: T - t, progress: (t - (T - fo)) / fo };
  return null;
}
