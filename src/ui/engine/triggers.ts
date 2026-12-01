// Cue triggers from outside the playhead: hotkeys and MIDI messages start cues directly, and letting go of the
// key or note can be a second trigger (hold to play).
import { walk, type Cue, type CueList, type MidiAction, type MidiTrigger } from '../../shared/types';
import { emit, log, store } from '../store';
import { command } from '../remote';
import { alwaysAudition, release, runs, start, stopCue, pauseCue, type Run } from './player';
import { onMirror, WEB } from '../web';

function allCues(): Cue[] {
  const out: Cue[] = [];
  for (const l of store.show.lists) for (const c of walk(l.cues)) out.push(c);
  return out;
}

// ---- hotkeys ----------------------------------------------------------------------------------------------
/** Keys that can't be a cue's hotkey: they run the show. */
export const RESERVED_KEYS = new Set(['Space', 'Escape', 'ArrowUp', 'ArrowDown', 'Tab', 'Enter']);

/** "Ctrl+Shift+K", from the physical key, so Shift doesn't change the name. */
export function keyCombo(e: KeyboardEvent): string {
  const code = e.code;
  let key = code;
  if (/^Key[A-Z]$/.test(code)) key = code.slice(3);
  else if (/^Digit\d$/.test(code)) key = code.slice(5);
  else if (/^Numpad\d$/.test(code)) key = 'Num ' + code.slice(6);
  if (['ControlLeft', 'ControlRight', 'ShiftLeft', 'ShiftRight', 'AltLeft', 'AltRight', 'MetaLeft', 'MetaRight'].includes(code)) return '';
  return `${e.ctrlKey || e.metaKey ? 'Ctrl+' : ''}${e.altKey ? 'Alt+' : ''}${e.shiftKey ? 'Shift+' : ''}${key}`;
}

const held = new Map<string, Cue[]>();
/** A key went down: start every cue with it as its hotkey. True if any did (the key is then used up). */
export function hotkeyDown(e: KeyboardEvent): boolean {
  const combo = keyCombo(e);
  if (!combo) return false;
  const cues = allCues().filter((c) => c.hotkey === combo);
  if (!cues.length) return false;
  if (e.repeat) return true;
  held.set(e.code, cues);
  for (const c of cues) start(c, { audition: alwaysAudition });
  return true;
}
export function hotkeyUp(e: KeyboardEvent): void {
  const cues = held.get(e.code);
  if (!cues) return;
  held.delete(e.code);
  for (const c of cues) release(c);
}

// ---- MIDI -------------------------------------------------------------------------------------------------
export interface MidiMsg { kind: 'note' | 'noteoff' | 'cc' | 'pc'; channel: number; num: number; value: number }
let capture: ((m: MidiTrigger) => void) | null = null;
export let midiInputs: string[] = [];
let midiError = '';
export const midiProblem = (): string => midiError;

function parse(d: Uint8Array): MidiMsg | null {
  const st = d[0] & 0xf0;
  const channel = (d[0] & 0x0f) + 1;
  if (st === 0x90) return { kind: d[2] ? 'note' : 'noteoff', channel, num: d[1], value: d[2] };
  if (st === 0x80) return { kind: 'noteoff', channel, num: d[1], value: 0 };
  if (st === 0xb0) return { kind: 'cc', channel, num: d[1], value: d[2] };
  if (st === 0xc0) return { kind: 'pc', channel, num: d[1], value: 0 };
  return null;
}

function matches(t: MidiTrigger, m: MidiMsg): boolean {
  if (t.channel && t.channel !== m.channel) return false;
  if (t.num !== m.num) return false;
  if (t.kind === 'pc') return m.kind === 'pc';
  if (t.kind !== m.kind) return false;
  return t.value === null || t.value === m.value;
}

function onMessage(data: Uint8Array): void {
  if (data[0] === 0xf0) return sysex(data);
  if (data[0] === 0xf1) return quarterFrame(data[1]);
  const m = parse(data);
  if (!m) return;
  // Show-wide controls (GO, stop, pause...).
  if (!capture && m.kind !== 'noteoff') {
    const map = store.show.settings.midiControl?.map ?? {};
    for (const [action, t] of Object.entries(map) as [MidiAction, MidiTrigger | null][]) if (t && matches(t, m)) void showAction(action);
  }
  if (capture && m.kind !== 'noteoff') {
    const cb = capture;
    capture = null;
    cb({ kind: m.kind === 'pc' ? 'pc' : m.kind === 'cc' ? 'cc' : 'note', channel: m.channel, num: m.num, value: m.kind === 'pc' ? null : m.kind === 'note' ? null : m.value });
    return;
  }
  for (const c of allCues()) {
    const t = c.midi;
    if (!t) continue;
    if (m.kind === 'noteoff') {
      if (t.kind === 'note' && t.num === m.num && (!t.channel || t.channel === m.channel)) release(c);
    } else if (matches(t, m)) start(c, { audition: alwaysAudition });
  }
}

/** What a show-wide MIDI control does. */
export const MIDI_ACTIONS: { id: MidiAction; label: string }[] = [
  { id: 'go', label: 'GO' },
  { id: 'audition', label: 'Audition GO' },
  { id: 'stop', label: 'Stop everything' },
  { id: 'panic', label: 'Panic (fade out and stop)' },
  { id: 'pause', label: 'Pause all' },
  { id: 'resume', label: 'Resume all' },
  { id: 'next', label: 'Playhead down' },
  { id: 'previous', label: 'Playhead up' },
];
async function showAction(a: MidiAction): Promise<void> {
  const path: Record<MidiAction, string[]> = { go: ['go'], audition: ['audition-go'], stop: ['stop'], panic: ['panic'], pause: ['pause'], resume: ['resume'], next: ['playhead', 'next'], previous: ['playhead', 'previous'] };
  try { await command(path[a], []); } catch (e) { log(`MIDI ${a}: ${(e as Error).message}`, true); }
}

// ---- MIDI Show Control ------------------------------------------------------------------------------------
/** F0 7F <device> 02 <format> <command> [cue number] [00 list] F7 */
function sysex(d: Uint8Array): void {
  // MIDI timecode full frame: F0 7F 7F 01 01 hh mm ss ff F7
  if (d[1] === 0x7f && d[3] === 0x01 && d[4] === 0x01 && d.length >= 10) {
    setTimecode(d[5] & 0x1f, d[6], d[7], d[8], [24, 25, 29.97, 30][(d[5] >> 5) & 3], true);
    return;
  }
  const msc = store.show.settings.midiControl?.msc;
  if (!msc?.enabled || d[1] !== 0x7f || d[3] !== 0x02 || d.length < 7) return;
  if (d[2] !== 0x7f && d[2] !== msc.deviceId) return;
  const cmd = d[5];
  let q = '';
  for (let i = 6; i < d.length && d[i] !== 0x00 && d[i] !== 0xf7; i++) q += String.fromCharCode(d[i]);
  const cue = q ? ['cue', q] : null;
  const run = (path: string[]) => void command(path, []).catch((e: Error) => log(`MSC: ${e.message}`, true));
  switch (cmd) {
    case 0x01: run(cue ? [...cue, 'start'] : ['go']); break; // GO (GO n starts cue n; the playhead stays)
    case 0x02: run(cue ? [...cue, 'pause'] : ['pause']); break; // STOP
    case 0x03: run(cue ? [...cue, 'resume'] : ['resume']); break; // RESUME
    case 0x05: run(cue ? [...cue, 'load'] : ['cue', 'playhead', 'load']); break; // LOAD
    case 0x08: run(['panic']); break; // ALL_OFF
    case 0x0a: run(['reset']); break; // RESET
    case 0x11: run(['playhead', 'next']); break; // STANDBY_+
    case 0x12: run(['playhead', 'previous']); break; // STANDBY_-
    case 0x13: run(['playhead', 'nextsequence']); break; // SEQUENCE_+
    case 0x14: run(['playhead', 'previoussequence']); break; // SEQUENCE_-
    default: return;
  }
  log(`MSC ${({ 1: 'GO', 2: 'STOP', 3: 'RESUME', 5: 'LOAD', 8: 'ALL_OFF', 10: 'RESET', 17: 'STANDBY+', 18: 'STANDBY-', 19: 'SEQUENCE+', 20: 'SEQUENCE-' } as Record<number, string>)[cmd]}${q ? ` ${q}` : ''}`);
}

// ---- MIDI timecode ----------------------------------------------------------------------------------------
const qf = new Array<number>(8).fill(0);
function quarterFrame(b: number): void {
  const piece = b >> 4;
  qf[piece] = b & 0x0f;
  if (piece !== 7) return;
  const fps = [24, 25, 29.97, 30][(qf[7] >> 1) & 3];
  // The eight pieces describe the time two frames ago.
  setTimecode(((qf[7] & 1) << 4) | qf[6], (qf[5] << 4) | qf[4], (qf[3] << 4) | qf[2], ((qf[1] << 4) | qf[0]) + 2, fps, false);
}

export interface TcState { running: boolean; text: string; seconds: number; fps: number }
export const tc: TcState = { running: false, text: '', seconds: 0, fps: 25 };
let lastTcAt = 0;
let lastTc = -1;
/** Cues started by timecode, per list (for what happens when it stops). */
const byTc = new Map<string, Set<string>>();

export function setTimecode(h: number, m: number, s: number, f: number, fps: number, jump: boolean): void {
  const rate = fps === 29.97 ? 30 : fps;
  const secs = h * 3600 + m * 60 + s + f / rate;
  tc.fps = fps;
  tc.seconds = secs;
  tc.text = `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}:${String(Math.min(f, rate - 1)).padStart(2, '0')}`;
  const wasRunning = tc.running;
  tc.running = true;
  lastTcAt = performance.now();
  // Cues whose trigger was crossed since the last frame start; a jump (or a fresh start) starts nothing earlier.
  const from = !wasRunning || jump || secs < lastTc || secs - lastTc > 1 ? secs - 0.001 : lastTc;
  lastTc = secs;
  for (const l of store.show.lists) {
    if (!l.timecode?.enabled) continue;
    for (const c of walk(l.cues)) {
      const t = c.timecode ? parseTc(c.timecode, rate) : null;
      if (t === null || !(t > from && t <= secs)) continue;
      start(c, { audition: alwaysAudition });
      if (!byTc.has(l.id)) byTc.set(l.id, new Set());
      byTc.get(l.id)!.add(c.id);
    }
  }
  if (!wasRunning) { log(`Timecode started at ${tc.text}`); emit('runs'); }
}

/** "HH:MM:SS:FF" to seconds. */
export function parseTc(text: string, rate = 25): number | null {
  const p = text.trim().split(/[:;.]/).map(Number);
  if (p.length !== 4 || p.some((x) => !Number.isFinite(x))) return null;
  return p[0] * 3600 + p[1] * 60 + p[2] + p[3] / rate;
}

// Timecode that stops (no frame for a second) does what each list says.
if (!WEB) setInterval(() => {
  if (!tc.running || performance.now() - lastTcAt < 1000) return;
  tc.running = false;
  log(`Timecode stopped at ${tc.text}`);
  for (const l of store.show.lists) {
    const ids = byTc.get(l.id);
    const how = l.timecode?.onStop ?? 'continue';
    if (!ids || how === 'continue') continue;
    for (const id of ids) {
      const r: Run | undefined = runs.get(id);
      if (!r) continue;
      if (how === 'pause') pauseCue(r.cue); else stopCue(r.cue);
    }
    ids.clear();
  }
  emit('runs');
}, 250);

export function listFollowsTimecode(l: CueList | undefined): boolean {
  return !!l?.timecode?.enabled;
}

// ---- wall clock -------------------------------------------------------------------------------------------
let lastClock = Date.now();
if (!WEB) setInterval(() => {
  const now = Date.now();
  const from = lastClock;
  lastClock = now;
  if (now - from > 5000) return; // the computer slept: don't fire everything missed
  for (const l of store.show.lists) {
    for (const c of walk(l.cues)) {
      const w = c.wallClock;
      if (!w?.time) continue;
      const [hh, mm, ss] = w.time.split(':').map(Number);
      if (![hh, mm, ss].every(Number.isFinite)) continue;
      const d = new Date(now);
      d.setHours(hh, mm, ss, 0);
      const t = d.getTime();
      if (t <= from || t > now) continue;
      if (w.days.length && !w.days.includes(d.getDay())) continue;
      log(`${w.time}: starting ${c.number || c.name || 'a cue'} (clock trigger)`);
      start(c, { audition: alwaysAudition });
    }
  }
}, 200);

/** Listen to every MIDI input (including ones plugged in later). */
export async function initMidi(): Promise<void> {
  if (WEB) return; // MIDI is the show PC's
  if (!navigator.requestMIDIAccess) { midiError = 'MIDI isn’t available'; return; }
  try {
    const access = await navigator.requestMIDIAccess({ sysex: true });
    const hook = () => {
      midiInputs = [];
      access.inputs.forEach((inp) => {
        midiInputs.push(inp.name ?? 'MIDI input');
        inp.onmidimessage = (ev) => { if (ev.data) onMessage(ev.data); };
      });
    };
    hook();
    access.onstatechange = hook;
  } catch (e) {
    midiError = `MIDI isn’t available: ${String(e)}`;
    log(midiError, true);
  }
}

/** Feed a MIDI message in as if a device sent it (for testing). */
export function injectMidi(bytes: number[]): void {
  onMessage(new Uint8Array(bytes));
}

/** The next MIDI message received is handed to `cb` instead of triggering anything. */
export function captureMidi(cb: ((m: MidiTrigger) => void) | null): void {
  capture = cb;
}

export function describeMidi(t: MidiTrigger | null | undefined): string {
  if (!t) return '';
  const ch = t.channel ? `ch ${t.channel}` : 'any channel';
  if (t.kind === 'pc') return `Program ${t.num}, ${ch}`;
  if (t.kind === 'cc') return `CC ${t.num}${t.value === null ? '' : ` = ${t.value}`}, ${ch}`;
  return `Note ${t.num}${t.value === null ? '' : ` velocity ${t.value}`}, ${ch}`;
}

if (WEB) {
  onMirror('live', (d) => {
    const m = d as { midiInputs: string[]; midiProblem: string; tc: TcState };
    midiInputs = m.midiInputs;
    midiError = m.midiProblem;
    Object.assign(tc, m.tc);
  });
}

// ---- LTC: timecode as audio, from an input ---------------------------------------------------------------------
let ltcReader: { key: string; ctx: AudioContext; stream: MediaStream } | null = null;
let ltcError = '';
export const ltcProblem = (): string => ltcError;

/** Listen for LTC on the input and channel the first list following LTC asks for (or stop, if none does). */
export async function syncLtc(): Promise<void> {
  if (WEB) return;
  const l = store.show.lists.find((x) => x.timecode?.enabled && x.timecode.source === 'ltc');
  const key = l ? `${l.timecode!.ltcDevice ?? ''}|${l.timecode!.ltcChannel ?? 1}` : '';
  if (ltcReader?.key === key) return;
  if (ltcReader) {
    ltcReader.stream.getTracks().forEach((t) => t.stop());
    void ltcReader.ctx.close().catch(() => undefined);
    ltcReader = null;
  }
  ltcError = '';
  if (!l) return;
  const tc0 = l.timecode!;
  try {
    const stream = await navigator.mediaDevices.getUserMedia({
      audio: { deviceId: tc0.ltcDevice ? { exact: tc0.ltcDevice } : undefined, echoCancellation: false, noiseSuppression: false, autoGainControl: false, channelCount: { ideal: 32 } },
    });
    // No output device: this context only listens.
    const ctx = new AudioContext({ latencyHint: 'interactive', sinkId: { type: 'none' } } as unknown as AudioContextOptions);
    await ctx.audioWorklet.addModule('worklets/ltc-in.js');
    const src = ctx.createMediaStreamSource(stream);
    const n = src.channelCount || 1;
    const split = ctx.createChannelSplitter(Math.max(1, n));
    const node = new AudioWorkletNode(ctx, 'ltc-in', { numberOfInputs: 1, numberOfOutputs: 1, outputChannelCount: [1] });
    src.connect(split);
    split.connect(node, Math.min(n - 1, Math.max(0, (tc0.ltcChannel ?? 1) - 1)));
    const mute = ctx.createGain();
    mute.gain.value = 0;
    node.connect(mute).connect(ctx.destination);
    node.port.onmessage = (e) => {
      const d = e.data as { h: number; m: number; s: number; f: number; fps: number };
      setTimecode(d.h, d.m, d.s, d.f, d.fps, false);
    };
    ltcReader = { key, ctx, stream };
    log('Listening for LTC timecode');
  } catch (e) {
    ltcError = `Can’t listen for LTC: ${String(e)}`;
    log(ltcError, true);
  }
}
if (!WEB) {
  // The lists' timecode settings decide what to listen to.
  let last = '';
  setInterval(() => {
    const k = JSON.stringify(store.show.lists.map((l) => l.timecode ?? null));
    if (k !== last) { last = k; void syncLtc(); }
  }, 500);
}

/** Audio inputs on this PC, for choosing where LTC comes in. */
export async function audioInputs(): Promise<{ id: string; label: string }[]> {
  try {
    return (await navigator.mediaDevices.enumerateDevices()).filter((d) => d.kind === 'audioinput' && d.deviceId !== 'communications').map((d) => ({ id: d.deviceId === 'default' ? '' : d.deviceId, label: d.deviceId === 'default' ? 'System default input' : d.label || 'Audio input' }));
  } catch {
    return [];
  }
}
