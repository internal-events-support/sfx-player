// Playback: GO and the playhead, cue sequences (pre-wait, post-wait, auto-continue, auto-follow), group modes,
// fades, transport cues, pause/resume, stop and panic.
import { cueById, cueLabel, locate, walk, type Cue, type CueList, type Patch } from '../../shared/types';
import { absPath, audioDuration, emit, log, setDeviceCheck, setMediaLoader, store, type MediaInfo } from '../store';
import { decode, forget, isDecoded, PatchOut, peaks, Voice } from './audio';
import { builtInFade, type Streamed } from './voice';
import { onMirror, send, WEB } from '../web';

// ---- output patches ---------------------------------------------------------------------------------------
const outs = new Map<string, PatchOut>();
const settings = () => store.show.settings;

/** The live output for a patch, (re)opened when its device or size changes. */
export function patchOut(p: Patch): PatchOut | null {
  if (WEB) return null;
  let o = outs.get(p.id);
  if (o && o.device !== p.device) {
    o.close();
    outs.delete(p.id);
    o = undefined;
  }
  if (!o) {
    try {
      o = new PatchOut(p, settings);
    } catch (e) {
      log(`${p.name}: couldn't open its output device (${String(e)})`, true);
      return null;
    }
    outs.set(p.id, o);
  } else {
    o.patch = p;
  }
  return o;
}
/** Apply patch edits (routing, levels, outputs) to the open outputs. */
export function syncPatches(): void {
  if (WEB) return;
  for (const p of store.show.patches) {
    const o = patchOut(p);
    if (o) { o.patch = p; o.build(); }
  }
  for (const [id, o] of outs) if (!store.show.patches.some((p) => p.id === id)) { o.close(); outs.delete(id); }
}
export function deviceChannels(p: Patch): number {
  if (WEB) return webChannels[p.id] ?? 2;
  return patchOut(p)?.channels ?? 2;
}
let webChannels: Record<string, number> = {};

let devices: MediaDeviceInfo[] = [];
export async function refreshDevices(): Promise<MediaDeviceInfo[]> {
  if (WEB) return devices;
  try {
    devices = (await navigator.mediaDevices.enumerateDevices()).filter((d) => d.kind === 'audiooutput' && d.deviceId !== 'default' && d.deviceId !== 'communications');
  } catch { devices = []; }
  emit('show');
  return devices;
}
export const outputDevices = (): MediaDeviceInfo[] => devices;
if (!WEB) navigator.mediaDevices?.addEventListener('devicechange', () => void refreshDevices().then(() => { syncPatches(); emit('warnings'); }));
if (!WEB) setDeviceCheck((id) => {
  const p = store.show.patches.find((x) => x.id === id);
  return !p || !p.device || devices.length === 0 || devices.some((d) => d.deviceId === p.device);
});

if (!WEB) setMediaLoader(async (c: Cue): Promise<MediaInfo | null> => {
  const p = store.show.patches.find((x) => x.id === c.patch) ?? store.show.patches[0];
  const o = p ? patchOut(p) : null;
  if (!o || !c.file) return null;
  try {
    const path = absPath(c.file);
    const buf = await decode(path, o.ctx);
    const info = { channels: buf.numberOfChannels, duration: buf.duration, sampleRate: buf.sampleRate, peaks: peaks(buf) };
    // Long files are played from disk: once the waveform is drawn, the decoded audio isn't kept.
    if (streams(info.duration)) forget(path);
    return info;
  } catch (e) {
    log(`${cueLabel(c, store.show)}: couldn't read ${c.file} (${String(e)})`, true);
    return null;
  }
});

// ---- timers that can pause --------------------------------------------------------------------------------
class Timer {
  private h = 0;
  private due: number;
  private left = 0;
  done = false;
  constructor(ms: number, private fn: () => void) {
    this.due = performance.now() + ms;
    this.arm(ms);
  }
  private arm(ms: number): void {
    this.h = window.setTimeout(() => { this.done = true; this.fn(); }, Math.max(0, ms));
  }
  pause(): void {
    if (this.done || this.left) return;
    clearTimeout(this.h);
    this.left = Math.max(1, this.due - performance.now());
  }
  resume(): void {
    if (this.done || !this.left) return;
    this.due = performance.now() + this.left;
    this.arm(this.left);
    this.left = 0;
  }
  cancel(): void {
    clearTimeout(this.h);
    this.done = true;
  }
}

// ---- runs: one per started cue ----------------------------------------------------------------------------
export type RunState = 'prewait' | 'running' | 'paused' | 'done';
export interface Run {
  /** In a browser copy: the app's figures for this cue, and when they arrived. */
  web?: { elapsed: number; runElapsed: number; at: number; fade?: FadeStatus | null };
  cue: Cue;
  state: RunState;
  paused: boolean;
  /** Seconds into the pre-wait and action, for display. */
  t0: number;
  pausedFor: number;
  pauseStart: number;
  actionAt: number;
  duration: number;
  timers: Timer[];
  voice?: Voice;
  parent?: Run;
  children: Set<Run>;
  /** Waiting for an auto-continue or auto-follow to fire. */
  pendingNext: boolean;
  actionDone: boolean;
  /** Playlist: order and position. */
  order?: Cue[];
  index?: number;
  /** A playlist: the cue to begin with, instead of the first. */
  from?: string;
  noContinue: boolean;
  fadeTargets?: Run[];
  /** Set while a group starts its children, so an instant child doesn't end the group early. */
  starting?: boolean;
  /** Stopped by hand: don't run its auto-follow. */
  stopped?: boolean;
  onDone?: () => void;
  /** Playing through the audition output. */
  audition: boolean;
  /** Load to time: seconds into this cue's pre-wait and action it started at, and the pre-wait used. */
  offset: number;
  pre: number;
  /** Other cues this one ducked, and their main levels before. */
  ducked?: { run: Run; main: number | null }[];
  /** A Timecode cue's generator. */
  ltc?: { node: AudioWorkletNode; gain: GainNode };
}

export const runs = new Map<string, Run>();

/** Tells remote listeners what happened (go, cue/start, cue/stop, playhead, panicAll...). */
let eventHook: (name: string, c?: Cue) => void = () => undefined;
export function setEventHook(fn: typeof eventHook): void {
  eventHook = fn;
}
let tick = 0;
function changed(): void {
  if (!tick) tick = requestAnimationFrame(() => { tick = 0; emit('runs'); });
}

const now = () => performance.now();
export function runElapsed(r: Run): number {
  if (r.web) return r.web.runElapsed + (r.paused ? 0 : (now() - r.web.at) / 1000);
  const t = (r.paused ? r.pauseStart : now()) - r.t0 - r.pausedFor;
  return Math.max(0, t / 1000);
}
/** Seconds into the action (after the pre-wait). */
export function actionElapsed(r: Run): number {
  if (r.web) {
    const t = r.web.elapsed + (r.paused || r.state === 'prewait' ? 0 : (now() - r.web.at) / 1000);
    return Number.isFinite(r.duration) && r.duration > 0 ? Math.min(t, r.duration) : t;
  }
  if (r.voice) return r.voice.elapsed();
  return Math.max(0, runElapsed(r) - r.cue.preWait);
}

export function playheads(): Map<string, string> {
  return heads;
}
const heads = new Map<string, string>();
export function playhead(list: CueList): string {
  const id = heads.get(list.id);
  if (id && cueById(store.show, id)) return id;
  // '' after the last cue means the end of the list; only a list never played starts on its first cue.
  if (id === '' && list.cues.length) return '';
  const first = list.cues[0]?.id ?? '';
  if (first) heads.set(list.id, first);
  return first;
}
export function setPlayhead(listId: string, id: string): void {
  if (WEB) send(id ? ['cueid', id, 'playhead'] : ['playheadend', listId]);
  heads.set(listId, id);
  emit('show');
  const c = id ? cueById(store.show, id) : null;
  eventHook('playhead', c ?? undefined);
}

/** The cue after `c` in its container, skipping cues set to skip when disarmed. */
function nextSibling(c: Cue): Cue | null {
  const w = locate(store.show, c.id);
  if (!w) return null;
  return w.siblings[w.index + 1] ?? null;
}

/** Last cue in the chain starting at `c` (following auto-continue / auto-follow). */
function chainEnd(c: Cue): Cue {
  let cur = c;
  const seen = new Set<string>();
  while (cur.continueMode !== 'none' && !seen.has(cur.id)) {
    seen.add(cur.id);
    const n = nextSibling(cur);
    if (!n) break;
    cur = n;
  }
  return cur;
}

/** Where the playhead goes after GO on `c`. */
function afterGo(c: Cue): string {
  if (c.type === 'group' && c.mode === 'enter' && c.children?.length) {
    const end = chainEnd(c.children[0]);
    const n = nextSibling(end);
    if (n) return n.id;
  }
  let end = chainEnd(c);
  for (;;) {
    const n = nextSibling(end);
    if (n) return n.id;
    const w = locate(store.show, end.id);
    if (w?.parent && w.parent.mode === 'enter') { end = w.parent; continue; }
    return '';
  }
}

// ---- GO ---------------------------------------------------------------------------------------------------
let lastGo = 0;
// ---- audition and load to time ----------------------------------------------------------------------------
/** GO and Preview play through the audition output instead of the show outputs. */
export let alwaysAudition = false;
export function setAlwaysAudition(v: boolean): void {
  if (WEB) send(['alwaysaudition', v ? 'on' : 'off']);
  alwaysAudition = v;
  log(v ? 'Always audition is on' : 'Always audition is off');
  emit('mode');
}
/** A cue loaded to a time starts there when it's next started (Load to time, or a Load cue with a time). */
const loadedAt = new Map<string, number>();
export function loadToTime(c: Cue, t: number): void {
  if (WEB) send(['cueid', c.id, 'loadat'], [t]);
  loadedAt.set(c.id, Math.max(0, t));
  void load(c);
  emit('runs');
}
export const loadedTime = (c: Cue): number | undefined => loadedAt.get(c.id);
export function clearLoadTime(c: Cue): void {
  if (WEB) send(['cueid', c.id, 'unload']);
  loadedAt.delete(c.id);
  emit('runs');
}

/** How long a cue's own action takes (an estimate before it plays). */
export function cueLength(c: Cue): number {
  switch (c.type) {
    case 'audio': return audioDuration(c);
    case 'fade': case 'wait': return c.duration;
    case 'timecode': return c.duration > 0 ? c.duration : Infinity;
    case 'group': {
      const kids = c.children ?? [];
      if (!kids.length) return 0;
      if (c.mode === 'timeline') return Math.max(...kids.map((k) => k.preWait + cueLength(k)));
      if (c.mode === 'playlist') return c.playlist?.loop ? Infinity : kids.reduce((t, k) => t + k.preWait + cueLength(k), 0);
      return sequenceLength(kids[0]);
    }
    default: return 0;
  }
}
/** How long the cue sequence starting at `c` takes, from its start to the end of its last cue. */
export function sequenceLength(c: Cue): number {
  let t = 0;
  let end = 0;
  let cur: Cue | null = c;
  const seen = new Set<string>();
  while (cur && !seen.has(cur.id)) {
    seen.add(cur.id);
    const stop = t + cur.preWait + cueLength(cur);
    end = Math.max(end, stop);
    if (cur.continueMode === 'continue') t += cur.preWait + cur.postWait;
    else if (cur.continueMode === 'follow') t = stop;
    else break;
    cur = nextSibling(cur);
  }
  return end;
}

export function go(list: CueList = activeListOf(), opts: { audition?: boolean } = {}): void {
  if (WEB) { lastGo = now(); send(['golist'], [list.id, !!opts.audition || alwaysAudition]); return; }
  const minGo = settings().minGoTime * 1000;
  if (minGo && now() - lastGo < minGo) {
    log('GO ignored: too soon after the last one');
    emit('mode');
    return;
  }
  const id = playhead(list);
  const c = id ? cueById(store.show, id) : null;
  if (!c) return;
  lastGo = now();
  setPlayhead(list.id, afterGo(c));
  if (settings().lockPlayhead) {
    const n = heads.get(list.id);
    if (n) { store.selection = new Set([n]); store.focus = n; emit('select'); }
  }
  const audition = !!opts.audition || alwaysAudition;
  log(`${audition ? 'Audition GO' : 'GO'} ${cueLabel(c, store.show)}`);
  eventHook(audition ? 'auditionGo' : 'go', c);
  start(c, { audition });
}
export const goLockedUntil = (): number => lastGo + settings().minGoTime * 1000;
function activeListOf(): CueList {
  return store.show.lists.find((l) => l.id === store.list) ?? store.show.lists[0];
}

/** Play a cue on its own: no pre-wait, no auto-continue, the playhead stays put. */
export function preview(c: Cue, opts: { audition?: boolean } = {}): void {
  if (WEB) return send(['cueid', c.id, opts.audition || alwaysAudition ? 'audition' : 'preview']);
  start(c, { noContinue: true, skipPreWait: true, audition: !!opts.audition || alwaysAudition });
}

// ---- starting cues ----------------------------------------------------------------------------------------
interface StartOpts {
  noContinue?: boolean;
  skipPreWait?: boolean;
  parent?: Run;
  fadeIn?: number;
  audition?: boolean;
  /** Start this many seconds into the cue's pre-wait and action (load to time). */
  offset?: number;
  /** A playlist: begin with this cue in it, instead of the first. */
  from?: string;
}

export function start(c: Cue, opts: StartOpts = {}): Run | null {
  if (WEB) { send(['cueid', c.id, opts.audition ? 'auditionstart' : 'start']); return null; }
  // A cue in a playlist plays as part of it: the playlist moves on to it, or starts from it.
  if (!opts.parent) {
    const g = locate(store.show, c.id)?.parent;
    if (g?.type === 'group' && g.mode === 'playlist') return startInPlaylist(g, c, opts);
  }
  const existing = runs.get(c.id);
  if (existing && existing.state !== 'done') {
    if (opts.parent) return existing;
    // Started through the other outputs (GO while auditioning, or the other way round): start again there.
    if (existing.audition !== !!opts.audition) stopRun(existing);
    else if (existing.paused) { resumeRun(existing); return existing; }
    else { secondTrigger(existing); return existing; }
  }
  const loaded = !opts.parent ? loadedAt.get(c.id) : undefined;
  if (loaded !== undefined) loadedAt.delete(c.id);
  const offset = Math.max(0, opts.offset ?? loaded ?? 0);
  const pre = opts.skipPreWait ? 0 : c.preWait;
  const r: Run = {
    cue: c, state: 'prewait', paused: false, t0: now() - offset * 1000, pausedFor: 0, pauseStart: 0, actionAt: 0, duration: 0,
    timers: [], children: new Set(), pendingNext: false, actionDone: false, noContinue: !!opts.noContinue, parent: opts.parent,
    audition: !!opts.audition, offset, pre, from: opts.from,
  };
  if (opts.skipPreWait) r.t0 -= c.preWait * 1000;
  runs.set(c.id, r);
  opts.parent?.children.add(r);
  eventHook('cue/start', c);
  if (c.fadeOthers && c.armed) fadeOthers(r);
  // Auto-continue: the next cue starts after this cue's pre-wait and post-wait.
  if (!r.noContinue && c.continueMode === 'continue') {
    const n = nextSibling(c);
    if (n) {
      r.pendingNext = true;
      const at = pre + c.postWait;
      r.timers.push(new Timer((at - offset) * 1000, () => {
        r.pendingNext = false;
        start(n, { parent: r.parent, audition: r.audition, offset: Math.max(0, offset - at) });
        settle(r);
      }));
    }
  }
  if (offset < pre) r.timers.push(new Timer((pre - offset) * 1000, () => action(r, opts, 0)));
  else action(r, opts, offset - pre);
  changed();
  return r;
}

/** Whatever a cue's second trigger is set to do, when it's started again while it plays. */
function secondTrigger(r: Run): void {
  const c = r.cue;
  switch (c.second ?? 'none') {
    case 'panic': stopRun(r, settings().panicTime); break;
    case 'stop': stopRun(r, stopFadeTime()); break;
    case 'restart': { const a = r.audition; stopRun(r); start(c, { audition: a }); break; }
    case 'devamp': if (devampRun(r, 'slice') === null) devampRun(r, 'cue'); break;
    case 'next': if (c.type === 'group') playlistSkip(c, 1); break;
    case 'previous': if (c.type === 'group') playlistSkip(c, -1); break;
  }
}

/** Let go of a hotkey, MIDI note or cart button: a second trigger, for cues set to use it. */
export function release(c: Cue): void {
  if (WEB) return send(['cueid', c.id, 'release']);
  const r = runs.get(c.id);
  if (c.secondOnRelease && r && r.state !== 'done') secondTrigger(r);
}

/** Leave the loop a cue is in; returns when that happens (performance.now time), or null. */
function devampRun(r: Run, mode: 'slice' | 'cue', stopAfter = false): number | null {
  let at: number | null = null;
  for (const k of walk([r.cue])) {
    const v = runs.get(k.id)?.voice;
    const t = v?.devamp(mode, stopAfter) ?? null;
    if (t !== null && v) at = Math.max(at ?? 0, (t - v.out.ctx.currentTime) * 1000 + now());
  }
  if (at !== null) log(`Devamp ${cueLabel(r.cue, store.show)}`);
  return at;
}

/** Fade and stop other cues when this one starts: its peers, its list, or everything. */
function fadeOthers(r: Run): void {
  const c = r.cue;
  const f = c.fadeOthers!;
  const w = locate(store.show, c.id);
  const mine = new Set([...walk([c])].map((k) => k.id));
  for (let p = r.parent; p; p = p.parent) mine.add(p.cue.id);
  const inScope = (k: Cue) => {
    if (f.scope === 'all') return true;
    const kw = locate(store.show, k.id);
    if (!kw || !w) return false;
    if (f.scope === 'list') return kw.list.id === w.list.id;
    return kw.siblings === w.siblings;
  };
  for (const o of [...runs.values()]) {
    if (o === r || mine.has(o.cue.id) || o.parent || o.state === 'done') continue;
    if (inScope(o.cue)) stopRun(o, f.time);
  }
}

/** Duck (or boost) the other audio in this cue's list while it plays. */
function duck(r: Run): void {
  const d = r.cue.duck!;
  const w = locate(store.show, r.cue.id);
  const mine = new Set([...walk([r.cue])].map((k) => k.id));
  r.ducked = [];
  for (const o of runs.values()) {
    if (!o.voice || mine.has(o.cue.id) || o.state === 'done') continue;
    if (locate(store.show, o.cue.id)?.list.id !== w?.list.id) continue;
    const cur = o.voice.getLive('main');
    r.ducked.push({ run: o, main: cur });
    const to = cur === null ? null : Math.min(settings().maxDb, cur + d.db);
    o.voice.fadeParam('main', to !== null && to <= settings().minDb ? null : to, d.time, 's');
  }
}
function unduck(r: Run): void {
  const time = r.cue.duck?.time ?? 1;
  for (const { run, main } of r.ducked ?? []) if (run.voice && run.state !== 'done') run.voice.fadeParam('main', main, time, 's');
  r.ducked = undefined;
}

function action(r: Run, opts: StartOpts, offset: number): void {
  if (r.state === 'done') return;
  r.state = 'running';
  r.actionAt = now() - offset * 1000;
  const c = r.cue;
  if (!c.armed) return complete(r);
  if (c.duck && c.duck.db) duck(r);
  const target = c.target ? cueById(store.show, c.target) : null;
  const sub = { audition: r.audition };
  try {
    switch (c.type) {
      case 'audio': return playAudio(r, opts, offset);
      case 'fade': return runFade(r, target, offset);
      case 'group': return runGroup(r, offset);
      case 'wait':
        r.duration = c.duration;
        r.timers.push(new Timer((c.duration - offset) * 1000, () => complete(r)));
        return;
      case 'devamp': return runDevamp(r, target);
      case 'timecode': return runTimecode(r, offset);
      case 'start': if (target) start(target, sub); break;
      case 'stop': if (target) stop(target); break;
      case 'pause': if (target) pauseCue(target); break;
      case 'load': if (target) { if (c.loadTime) loadToTime(target, c.loadTime); else void load(target); } break;
      case 'reset': if (target) stop(target); break;
      case 'goto': if (target) { const w = locate(store.show, target.id); if (w) setPlayhead(w.list.id, target.id); } break;
      case 'memo': break;
    }
  } catch (e) {
    log(`${cueLabel(c, store.show)}: ${String(e)}`, true);
  }
  complete(r);
}

/** Frames since midnight from "HH:MM:SS:FF". */
function tcFrames(text: string, fps: number): number {
  const p = text.split(/[:;.]/).map(Number);
  const base = Math.round(fps);
  const [h, m, s, f] = [p[0] || 0, p[1] || 0, p[2] || 0, p[3] || 0];
  let n = ((h * 60 + m) * 60 + s) * base + f;
  if (fps === 29.97) { const mins = h * 60 + m; n -= 2 * (mins - Math.floor(mins / 10)); }
  return n;
}

const ltcLoaded = new WeakSet<BaseAudioContext>();
/** A Timecode cue: LTC from its start frame on one output of its patch, until its duration or until stopped. */
function runTimecode(r: Run, offset: number): void {
  const c = r.cue;
  const t = c.ltc;
  const p = store.show.patches.find((x) => x.id === c.patch);
  const o = p ? patchOut(p) : null;
  if (!t || !o) { log(`${cueLabel(c, store.show)}: no output patch`, true); return complete(r); }
  r.duration = c.duration > 0 ? c.duration : Infinity;
  const ctx = o.ctx;
  const ready = ltcLoaded.has(ctx) ? Promise.resolve() : ctx.audioWorklet.addModule('worklets/ltc-out.js').then(() => { ltcLoaded.add(ctx); });
  void ready.then(() => {
    if (r.state === 'done') return;
    const node = new AudioWorkletNode(ctx, 'ltc-out', { numberOfInputs: 0, numberOfOutputs: 1, outputChannelCount: [1] });
    const gain = ctx.createGain();
    gain.gain.value = r.audition && !settings().audition ? 0 : Math.pow(10, (t.level ?? -12) / 20);
    const bus = o.bus[Math.max(0, (t.output || 1) - 1)];
    node.connect(gain).connect(bus ?? o.bus[0]);
    node.port.postMessage({ start: tcFrames(t.start, t.fps) + Math.round(offset * t.fps), fps: t.fps, drop: t.fps === 29.97 });
    r.ltc = { node, gain };
    if (r.paused) node.port.postMessage('pause');
    if (Number.isFinite(r.duration)) r.timers.push(new Timer((r.duration - offset) * 1000, () => complete(r)));
    changed();
  }, (e) => { log(`${cueLabel(c, store.show)}: timecode couldn’t start (${String(e)})`, true); complete(r); });
}

function runDevamp(r: Run, target: Cue | null): void {
  const c = r.cue;
  const d = c.devamp ?? { mode: 'slice', startNext: false, stopTarget: false };
  const tr = target ? runs.get(target.id) : undefined;
  const at = tr ? devampRun(tr, d.mode, d.stopTarget) : null;
  if (at === null) {
    log(`${cueLabel(c, store.show)}: nothing was looping`);
    return complete(r);
  }
  const ms = Math.max(0, at - now());
  r.duration = ms / 1000;
  // Start the next cue at the moment the target leaves its loop.
  const n = d.startNext ? nextSibling(c) : null;
  if (n) r.pendingNext = true;
  r.timers.push(new Timer(ms, () => {
    if (n) { r.pendingNext = false; start(n, { parent: r.parent, audition: r.audition }); }
    complete(r);
  }));
}

/** Whether a file this long plays from disk rather than from memory. */
function streams(duration: number): boolean {
  const m = settings().streamMinutes ?? 10;
  return m > 0 && duration > m * 60;
}

/** The URL the window's audio elements use for a file on disk (served by the main process). */
function mediaUrl(path: string): string {
  return 'apmedia://file/' + encodeURIComponent(path.replace(/\\/g, '/'));
}

/** Open a long file for streaming, once it's ready to play. */
function openStream(path: string, channels: number, duration: number): Promise<Streamed> {
  return new Promise((ok, fail) => {
    const media = new Audio();
    media.crossOrigin = 'anonymous';
    media.preload = 'auto';
    const done = () => { media.removeEventListener('canplay', done); ok({ media, channels, duration }); };
    media.addEventListener('canplay', done);
    media.addEventListener('error', () => fail(new Error(media.error?.message || 'the file couldn’t be opened')), { once: true });
    media.src = mediaUrl(path);
    media.load();
  });
}

function playAudio(r: Run, opts: StartOpts, offset = 0): void {
  const c = r.cue;
  // Auditioning plays through the audition patch, or silently if there isn't one.
  const aud = r.audition ? store.show.patches.find((x) => x.id === settings().audition) : undefined;
  const p = aud ?? store.show.patches.find((x) => x.id === c.patch);
  const mute = r.audition && !aud;
  const o = p ? patchOut(p) : null;
  if (!o || !c.file) { log(`${cueLabel(c, store.show)}: not played (${!o ? 'no output patch' : 'no file'})`, true); return complete(r); }
  const path = absPath(c.file);
  const info = store.media.get(path);
  const stream = !!info && streams(info.duration);
  const late = !stream && !isDecoded(path, o.ctx);
  const source: Promise<AudioBuffer | Streamed> = stream ? openStream(path, info!.channels, info!.duration) : decode(path, o.ctx);
  source.then((src) => {
    if (r.state === 'done') return;
    if (late) log(`${cueLabel(c, store.show)} started late: its file wasn't loaded yet`);
    const v = new Voice(c, src, o, settings, { mute });
    r.voice = v;
    r.duration = v.duration;
    v.onEnd = () => complete(r);
    // A late decode doesn't lose time: start as far in as it should be by now.
    const pos = late ? Math.max(offset, (now() - r.actionAt) / 1000) : offset;
    if (opts.fadeIn) {
      const to = v.live.main;
      v.setLevel('main', null);
      v.play(pos);
      v.fadeParam('main', to, opts.fadeIn, 'power');
    } else v.play(pos);
    if (r.paused) v.pause();
    changed();
  }, (e) => {
    log(`${cueLabel(c, store.show)}: couldn't play ${c.file} (${String(e)})`, true);
    complete(r);
  });
}

/** Load a cue (and the audio in it) so it starts without delay. */
export async function load(c: Cue): Promise<void> {
  if (WEB) return send(['cueid', c.id, 'load']);
  for (const k of walk([c])) {
    if (k.type !== 'audio' || !k.file) continue;
    const p = store.show.patches.find((x) => x.id === k.patch);
    const o = p ? patchOut(p) : null;
    if (o) await decode(absPath(k.file), o.ctx).catch(() => undefined);
  }
}

// ---- fades ------------------------------------------------------------------------------------------------
function voicesOf(target: Cue): Run[] {
  const out: Run[] = [];
  for (const k of walk([target])) {
    const r = runs.get(k.id);
    if (r && r.state !== 'done' && k.type === 'audio') out.push(r);
  }
  return out;
}

function runFade(r: Run, target: Cue | null, offset = 0): void {
  const c = r.cue;
  const f = c.fade;
  r.duration = c.duration;
  if (!target || !f) return complete(r);
  const dur = Math.max(0, c.duration - offset);
  const targets = voicesOf(target);
  r.fadeTargets = targets;
  for (const t of targets) {
    const v = t.voice;
    if (!v) continue;
    for (const [key, on] of Object.entries(f.active)) {
      if (!on) continue;
      let to = levelAt(f.levels, key);
      if (f.relative) {
        const cur = v.getLive(key);
        to = cur === null || to === null ? (to === null ? null : cur) : Math.min(settings().maxDb, cur + to);
        if (to !== null && to <= settings().minDb) to = null;
      }
      v.fadeParam(key, to, dur, f.shape, f.custom);
    }
    if (f.rate !== undefined && f.rate !== null) v.fadeRate(f.rate, dur, f.shape === 'linear' ? 'linear' : 's');
    if (f.stopWhenDone) v.markStopping();
  }
  r.timers.push(new Timer(dur * 1000, () => {
    if (f.stopWhenDone) for (const t of targets) stopRun(t);
    if (f.stopWhenDone && target.type === 'group') stop(target);
    complete(r);
  }));
}

export function levelAt(l: { main: number | null; inputs: (number | null)[]; outputs: (number | null)[]; cross: Record<string, number | null> }, key: string): number | null {
  if (key === 'main') return l.main;
  const [kind, rest] = key.split(':');
  if (kind === 'in') return l.inputs[Number(rest)] ?? 0;
  if (kind === 'out') return l.outputs[Number(rest)] ?? 0;
  return l.cross[rest] ?? null;
}

// ---- groups -----------------------------------------------------------------------------------------------
function runGroup(r: Run, offset = 0): void {
  const g = r.cue;
  const kids = g.children ?? [];
  if (!kids.length) return complete(r);
  r.starting = true;
  const a = r.audition;
  switch (g.mode) {
    case 'timeline':
      for (const k of kids) start(k, { noContinue: true, parent: r, audition: a, offset });
      break;
    case 'playlist': {
      const order = [...kids];
      if (g.playlist?.shuffle) for (let i = order.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [order[i], order[j]] = [order[j], order[i]]; }
      r.order = order;
      // Begin with the cue asked for, or (load to time) skip the cues that would have finished by then.
      let i = r.from ? Math.max(0, order.findIndex((k) => k.id === r.from)) : 0;
      let left = offset;
      while (i < order.length - 1) {
        const len = order[i].preWait + cueLength(order[i]);
        if (!Number.isFinite(len) || left < len) break;
        left -= len;
        i++;
      }
      playlistStep(r, i, 0, left);
      break;
    }
    default: // startFirst, enter
      start(kids[0], { parent: r, audition: a, offset });
  }
  r.starting = false;
  if (![...r.children].some((k) => k.state !== 'done')) complete(r);
}

function playlistStep(r: Run, i: number, fadeIn: number, offset = 0): void {
  const order = r.order!;
  const pl = r.cue.playlist!;
  if (i >= order.length) {
    if (!pl.loop) return;
    i = 0;
  }
  r.index = i;
  const k = order[i];
  const kr = start(k, { noContinue: true, parent: r, fadeIn: fadeIn || undefined, audition: r.audition, offset });
  if (!kr) return;
  const xf = pl.crossfade ? pl.crossfadeTime : 0;
  const next = () => {
    if (r.state === 'done' || r.index !== i) return;
    playlistStep(r, i + 1, xf);
  };
  // Move on when the child ends, or crossfade before its end.
  const wait = () => {
    const d = k.type === 'audio' ? (kr.voice?.duration ?? audioDuration(k)) : kr.duration;
    if (!Number.isFinite(d)) return; // an endless child needs a second GO to move on
    if (xf > 0 && d > xf) {
      const at = (k.preWait + d - xf) * 1000 - (now() - kr.t0 - kr.pausedFor);
      kr.timers.push(new Timer(at, () => { if (kr.voice) kr.voice.stop(xf); next(); }));
    } else {
      kr.onDone = next;
    }
  };
  if (k.type === 'audio' && !kr.voice) setTimeout(function poll() { if (kr.voice || kr.state === 'done') wait(); else setTimeout(poll, 10); }, 0);
  else wait();
}

/** Move a playlist on to its next (or previous) child. */
export function playlistSkip(g: Cue, dir: 1 | -1): void {
  if (WEB) return send(['cueid', g.id, dir > 0 ? 'next' : 'previous']);
  const r = runs.get(g.id);
  if (!r || r.index === undefined || !r.order) return;
  const n = r.index + dir;
  playlistGoTo(r, n < 0 ? 0 : n);
}

/** Move a playing playlist on to its cue at `n` in play order, crossfading if it's set to. */
function playlistGoTo(r: Run, n: number): void {
  const cur = r.index !== undefined ? runs.get(r.order![r.index].id) : undefined;
  const xf = r.cue.playlist?.crossfade ? r.cue.playlist.crossfadeTime : 0;
  // The cue playing now mustn't move the playlist on when it ends.
  if (cur) cur.onDone = undefined;
  // Start the next one first, so the playlist never looks finished in between.
  playlistStep(r, n, xf);
  if (cur && cur.cue.id !== r.order![r.index ?? 0]?.id) stopRun(cur, xf);
}

/** Start a cue that's in a playlist, as part of the playlist. */
function startInPlaylist(g: Cue, c: Cue, opts: StartOpts): Run | null {
  const gr = runs.get(g.id);
  if (gr && gr.state !== 'done' && !gr.stopped && gr.order) {
    const mine = runs.get(c.id);
    // The cue playing now: the same as starting it again (resume it, or its second trigger).
    if (mine && mine.state !== 'done' && mine.parent === gr && r0IsCurrent(gr, c)) {
      if (mine.paused) resumeRun(mine);
      else secondTrigger(mine);
      return mine;
    }
    if (gr.paused) resumeRun(gr);
    const n = gr.order.findIndex((k) => k.id === c.id);
    if (n >= 0) playlistGoTo(gr, n);
    return runs.get(c.id) ?? null;
  }
  // Not playing, or fading out after a stop: start the playlist again from this cue.
  if (gr && gr.state !== 'done') stopRun(gr);
  return start(g, { ...opts, from: c.id });
}
const r0IsCurrent = (gr: Run, c: Cue) => gr.index !== undefined && gr.order![gr.index]?.id === c.id;

// ---- completion -------------------------------------------------------------------------------------------
function complete(r: Run): void {
  if (r.actionDone) return;
  r.actionDone = true;
  // Auto-follow: the next cue starts when this one finishes.
  if (!r.noContinue && !r.stopped && r.cue.continueMode === 'follow' && r.state !== 'done') {
    const n = nextSibling(r.cue);
    const len = r.voice ? r.voice.duration : r.duration;
    if (n) start(n, { parent: r.parent, audition: r.audition, offset: Math.max(0, r.offset - r.pre - (Number.isFinite(len) ? len : 0)) });
  }
  const done = r.onDone;
  r.onDone = undefined;
  if (!r.stopped) done?.();
  settle(r);
}

/** A run ends once its action is done, nothing it started is still going, and its auto-continue has fired. */
function settle(r: Run): void {
  if (r.state === 'done') return;
  if (!r.actionDone || r.pendingNext || [...r.children].some((k) => k.state !== 'done')) { changed(); return; }
  finish(r);
}

function finish(r: Run): void {
  if (r.state === 'done') return;
  r.state = 'done';
  if (r.ltc) { try { r.ltc.node.disconnect(); r.ltc.gain.disconnect(); } catch { /* gone */ } r.ltc = undefined; }
  if (r.ducked) unduck(r);
  for (const t of r.timers) t.cancel();
  if (runs.get(r.cue.id) === r) runs.delete(r.cue.id);
  eventHook('cue/stop', r.cue);
  const p = r.parent;
  if (p) {
    p.children.delete(r);
    // A group's action ends when the last cue it started ends.
    if (!p.stopped && p.cue.type === 'group' && !p.starting && p.state === 'running' && ![...p.children].some((k) => k.state !== 'done')) complete(p);
    else settle(p);
  }
  changed();
}

// ---- stop, pause, panic -----------------------------------------------------------------------------------
function stopRun(r: Run, fade = 0): void {
  if (r.state === 'done') return;
  // Already fading out to stop: another fade mustn't start it again (only stopping at once cuts it short).
  if (r.stopped && fade > 0) return;
  r.stopped = true;
  for (const t of r.timers) t.cancel();
  r.pendingNext = false;
  for (const k of [...r.children]) stopRun(k, fade);
  if (r.voice && fade > 0) {
    r.actionDone = true;
    r.voice.onEnd = () => finish(r);
    r.voice.stop(fade);
    changed();
    return;
  }
  r.voice?.stop(0);
  r.actionDone = true;
  // A group fading out stays until the last cue in it has faded.
  if (fade > 0 && [...r.children].some((k) => k.state !== 'done')) { changed(); return; }
  finish(r);
}

export type FadeStatus = { kind: 'in' | 'out' | 'stop' | 'cross'; left: number; progress: number };

/**
 * The fade a playing cue is in, for showing it. A group sums up the cues in it: all stopping is a stop, some fading
 * in while others fade out (a playlist crossfading) is a crossfade.
 */
export function fadeOf(r: Run): FadeStatus | null {
  if (r.paused || r.state === 'done') return null;
  if (WEB) {
    // The app's figure, carried on from when it arrived; or an audio cue's own fade, worked out here.
    const f = r.web?.fade;
    if (f) {
      const total = f.progress < 1 ? f.left / (1 - f.progress) : f.left;
      const left = f.left - (now() - r.web!.at) / 1000;
      if (left > 0) return { kind: f.kind, left, progress: total > 0 ? 1 - left / total : 1 };
    }
    return r.cue.type === 'audio' ? builtInFade(r.cue, actionElapsed(r), r.duration) : null;
  }
  if (r.voice) return r.voice.fadeStatus();
  const voiced: Run[] = [];
  const walkRuns = (x: Run) => { for (const k of x.children) { if (k.voice) voiced.push(k); else walkRuns(k); } };
  walkRuns(r);
  const fs = voiced.map((k) => k.voice!.fadeStatus());
  const on = fs.filter((f): f is NonNullable<typeof f> => !!f);
  if (!on.length) return null;
  const left = Math.max(...on.map((f) => f.left));
  const progress = Math.min(...on.map((f) => f.progress));
  if (on.length === fs.length && on.every((f) => f.kind === 'stop')) return { kind: 'stop', left, progress };
  const ins = on.some((f) => f.kind === 'in');
  const outs = on.some((f) => f.kind !== 'in');
  if (ins && outs) return { kind: 'cross', left, progress };
  // Only some of the group fading out: the group as a whole carries on.
  if (outs && on.length < fs.length) return null;
  return { kind: ins ? 'in' : on.every((f) => f.kind === 'stop') ? 'stop' : 'out', left, progress };
}

/** How long a stop fades out for. */
function stopFadeTime(): number {
  return Math.max(0, settings().stopFade ?? 2);
}

/**
 * Stop a cue the normal way: it fades out over the stop fade time (a group fades everything in it). Stopping it
 * again while it fades stops it at once.
 */
export function stopCue(c: Cue): void {
  if (WEB) return send(['cueid', c.id, 'stop']);
  const fading = [...walk([c])].some((k) => { const r = runs.get(k.id); return !!r && r.stopped && r.state !== 'done'; });
  stop(c, fading ? 0 : stopFadeTime());
}

/** Stop a cue (a group stops everything in it), fading out over `fade` seconds. */
export function stop(c: Cue, fade = 0): void {
  if (WEB) return fade > 0 ? send(['cueid', c.id, 'panicintime'], [fade]) : send(['cueid', c.id, 'stop']);
  for (const k of walk([c])) {
    const r = runs.get(k.id);
    if (r) stopRun(r, fade);
  }
}

function pauseRun(r: Run): void {
  if (r.paused || r.state === 'done') return;
  r.paused = true;
  r.pauseStart = now();
  for (const t of r.timers) t.pause();
  r.voice?.pause();
  r.ltc?.node.port.postMessage('pause');
  for (const k of r.children) pauseRun(k);
  changed();
}
function resumeRun(r: Run): void {
  if (!r.paused || r.state === 'done') return;
  r.paused = false;
  r.pausedFor += now() - r.pauseStart;
  for (const t of r.timers) t.resume();
  r.voice?.resume();
  r.ltc?.node.port.postMessage('resume');
  for (const k of r.children) resumeRun(k);
  changed();
}
export function pauseCue(c: Cue): void {
  if (WEB) return send(['cueid', c.id, 'pause']);
  for (const k of walk([c])) { const r = runs.get(k.id); if (r) pauseRun(r); }
}
export function resumeCue(c: Cue): void {
  if (WEB) return send(['cueid', c.id, 'resume']);
  for (const k of walk([c])) { const r = runs.get(k.id); if (r) resumeRun(r); }
}
export function togglePause(c: Cue): void {
  if (WEB) return send(['cueid', c.id, 'togglepause']);
  const r = runs.get(c.id);
  if (r?.paused) resumeCue(c);
  else pauseCue(c);
}
export function pauseAll(): void {
  if (WEB) return send(['pause']);
  for (const r of runs.values()) pauseRun(r);
  log('Pause all');
  eventHook('pauseAll');
}
export function resumeAll(): void {
  if (WEB) return send(['resume']);
  for (const r of runs.values()) resumeRun(r);
  log('Resume all');
  eventHook('resumeAll');
}
export const anyPaused = (): boolean => [...runs.values()].some((r) => r.paused);
export const anyRunning = (): boolean => runs.size > 0;

let panicUntil = 0;
/** Fade everything out over the panic time; a second panic during it stops at once. */
export function panic(): void {
  if (WEB) return send(['panic']);
  const t = settings().panicTime;
  const hard = now() < panicUntil || t <= 0;
  panicUntil = hard ? 0 : now() + t * 1000;
  for (const r of [...runs.values()]) if (!r.parent) stopRun(r, hard ? 0 : t);
  log(hard ? 'Stopped everything' : 'Panic');
  eventHook(hard ? 'hardStopAll' : 'panicAll');
  changed();
}
/** Fade everything out over `t` seconds (a remote's panic with its own time). */
export function panicIn(t: number): void {
  if (WEB) return send(['panic'], [t]);
  for (const r of [...runs.values()]) if (!r.parent) stopRun(r, Math.max(0, t));
  log(`Panic over ${t} s`);
  eventHook('panicAll');
  changed();
}
/** Leave the loop a playing cue is in (the slice, or the whole cue if no slice loops). */
export function devampCue(c: Cue): void {
  if (WEB) return send(['cueid', c.id, 'devamp']);
  const r = runs.get(c.id);
  if (r && devampRun(r, 'slice') === null) devampRun(r, 'cue');
}
export function stopAll(): void {
  if (WEB) return send(['stop']);
  for (const r of [...runs.values()]) stopRun(r, 0);
  changed();
}
/** Panic just these cues. */
export function panicCues(cs: Cue[]): void {
  if (WEB) { cs.forEach((c) => send(['cueid', c.id, 'panic'])); return; }
  for (const c of cs) stop(c, settings().panicTime);
}

/** Stop everything and put every list's playhead back on its first cue. */
export function resetAll(): void {
  if (WEB) return send(['reset']);
  stopAll();
  heads.clear();
  for (const l of store.show.lists) playhead(l);
  log('Reset');
  eventHook('resetAll');
  emit('show');
}

/** Live level change on playing voices of a cue (when the inspector changes a level). */
export function liveLevel(c: Cue, key: string, v: number | null): void {
  if (WEB) {
    const [kind, rest] = key.split(':');
    const [i, o] = kind === 'main' ? [0, 0] : kind === 'in' ? [Number(rest) + 1, 0] : kind === 'out' ? [0, Number(rest) + 1] : rest.split(',').map((x) => Number(x) + 1);
    return send(['cueid', c.id, 'level', i, o, 'live'], [v === null ? '-inf' : v]);
  }
  const r = runs.get(c.id);
  r?.voice?.setLevel(key, v);
}
/** Change a playing cue's rate (and pitch) at once. */
export function liveRate(c: Cue, rate: number): void {
  if (WEB) return send(['cueid', c.id, 'rate', 'live'], [rate]);
  runs.get(c.id)?.voice?.setRate(rate);
}
export function liveTrim(c: Cue): void {
  if (WEB) return; // the app applies trims when the edit arrives
  const r = runs.get(c.id);
  if (r?.voice && c.trim) r.voice.setTrim(c.trim.main, c.trim.outputs);
}

// ---- browser copies: what's playing, from the app ----------------------------------------------------------
interface LiveRun { id: string; state: RunState; paused: boolean; audition: boolean; elapsed: number; runElapsed: number; duration: number | null; filePos: number | null; index: number | null; fade?: FadeStatus | null }
interface Live {
  runs: LiveRun[];
  heads: Record<string, string>;
  loaded: Record<string, number>;
  alwaysAudition: boolean;
  devices: { deviceId: string; label: string }[];
  channels: Record<string, number>;
}
if (WEB) {
  onMirror('live', (d) => {
    const m = d as Live;
    const at = now();
    const keep = new Set<string>();
    for (const x of m.runs) {
      const cue = cueById(store.show, x.id);
      if (!cue) continue;
      keep.add(x.id);
      const dur = x.duration ?? Infinity;
      const r: Run = runs.get(x.id) ?? {
        cue, state: x.state, paused: x.paused, t0: 0, pausedFor: 0, pauseStart: 0, actionAt: 0, duration: dur,
        timers: [], children: new Set(), pendingNext: false, actionDone: false, noContinue: false, audition: x.audition, offset: 0, pre: 0,
      };
      Object.assign(r, { cue, state: x.state, paused: x.paused, audition: x.audition, duration: dur, index: x.index ?? undefined, web: { elapsed: x.elapsed, runElapsed: x.runElapsed, at, fade: x.fade ?? null } });
      // Enough of a voice for the waveform's playing position and the time left.
      if (cue.type === 'audio') {
        const pos0 = x.filePos ?? 0;
        const rate = cue.rate || 1;
        r.voice = { duration: dur, filePosition: () => pos0 + (r.paused ? 0 : ((now() - at) / 1000) * rate), elapsed: () => actionElapsed(r) } as unknown as Voice;
      }
      runs.set(x.id, r);
    }
    for (const id of [...runs.keys()]) if (!keep.has(id)) runs.delete(id);
    heads.clear();
    for (const [l, id] of Object.entries(m.heads)) heads.set(l, id);
    loadedAt.clear();
    for (const [id, t] of Object.entries(m.loaded)) loadedAt.set(id, t);
    alwaysAudition = m.alwaysAudition;
    devices = m.devices as unknown as MediaDeviceInfo[];
    webChannels = m.channels;
    emit('runs');
    emit('mode');
  });
}
