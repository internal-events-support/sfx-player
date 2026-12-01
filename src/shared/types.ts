// The show model: lists of cues, output patches and settings. Saved as show.json in the show folder.

/** A level in dB; null is silent (-inf). */
export type Db = number | null;

export type CueType = 'audio' | 'fade' | 'group' | 'start' | 'stop' | 'pause' | 'load' | 'reset' | 'goto' | 'devamp' | 'wait' | 'memo' | 'timecode';
/** What starting a cue again while it plays does. */
export type SecondTrigger = 'none' | 'panic' | 'stop' | 'restart' | 'devamp' | 'next' | 'previous';
export interface MidiTrigger { kind: 'note' | 'cc' | 'pc'; /** 0 = any channel */ channel: number; num: number; /** null = any value */ value: number | null }
export type ContinueMode = 'none' | 'continue' | 'follow';
export type GroupMode = 'timeline' | 'startFirst' | 'enter' | 'playlist';
export type CurveShape = 's' | 'linear' | 'power' | 'custom';
/** A point on a drawn fade curve: how far through the fade (t) and how far through the change (v), both 0 to 1. */
export interface CurvePoint { t: number; v: number }

/** A cue's mixer: main, one level per input (file channel), one per cue output, and crosspoints keyed "in,out" (absent = -inf). */
export interface Levels {
  main: Db;
  inputs: Db[];
  outputs: Db[];
  cross: Record<string, Db>;
}

export interface Fade {
  /** Final values of the levels being faded; which ones fade is in `active` (keys: main, in:i, out:o, x:i,o). */
  levels: Levels;
  active: Record<string, boolean>;
  stopWhenDone: boolean;
  relative: boolean;
  shape: CurveShape;
  /** The drawn curve, for shape 'custom' (points between the fixed ends at 0,0 and 1,1). */
  custom?: CurvePoint[];
  /** Fade the target's playback rate (and pitch) to this, or leave it alone. */
  rate?: number | null;
}

export interface Playlist {
  loop: boolean;
  shuffle: boolean;
  crossfade: boolean;
  crossfadeTime: number;
}

export interface Cue {
  id: string;
  type: CueType;
  number: string;
  name: string;
  notes: string;
  color: string;
  preWait: number;
  postWait: number;
  /** Fade and wait cues only; other durations come from what the cue does. */
  duration: number;
  continueMode: ContinueMode;
  armed: boolean;
  flagged: boolean;
  /** Cue id this cue acts on (fade, start, stop, pause, load, reset, goto, devamp). */
  target: string;
  // triggers (any cue)
  hotkey?: string;
  midi?: MidiTrigger | null;
  fadeOthers?: { scope: 'peers' | 'list' | 'all'; time: number } | null;
  duck?: { db: number; time: number } | null;
  second?: SecondTrigger;
  /** Letting go of the hotkey, MIDI note or cart button counts as a second trigger. */
  secondOnRelease?: boolean;
  /** Cart cell (row * columns + column). */
  cell?: number;
  /** Start at a time of day ("HH:MM:SS"), on these days (0 = Sunday; empty = every day). */
  wallClock?: { time: string; days: number[] } | null;
  /** Start when incoming timecode reaches this ("HH:MM:SS:FF"), if its list follows timecode. */
  timecode?: string;
  // audio
  file?: string;
  patch?: string;
  start?: number;
  end?: number | null;
  playCount?: number;
  loop?: boolean;
  rate?: number;
  levels?: Levels;
  trim?: { main: number; outputs: number[] };
  inputNames?: string[];
  /** Slice markers (seconds in the file) and how often each slice plays: one more count than markers; 0 skips, -1 loops until devamped. */
  slices?: number[];
  sliceCounts?: number[];
  /** Built-in fade in and out, in seconds. */
  fadeIn?: number;
  fadeOut?: number;
  // fade
  fade?: Fade;
  // devamp
  devamp?: { mode: 'slice' | 'cue'; startNext: boolean; stopTarget: boolean };
  // load
  loadTime?: number;
  /** Timecode cue: sends LTC from this frame, at this rate, on one cue output of its patch. */
  ltc?: { start: string; fps: number; output: number; level: number };
  // group
  mode?: GroupMode;
  children?: Cue[];
  collapsed?: boolean;
  playlist?: Playlist;
}

export interface CueList {
  id: string;
  name: string;
  cues: Cue[];
  /** A cart is a grid of buttons instead of a list. */
  kind?: 'list' | 'cart';
  rows?: number;
  cols?: number;
  /** Follow incoming MIDI timecode: cues with a timecode trigger start when it reaches them. */
  timecode?: { enabled: boolean; fps: number; onStop: 'continue' | 'pause' | 'stop'; source?: 'mtc' | 'ltc'; ltcDevice?: string; ltcChannel?: number };
}

/** What a MIDI message can do to the whole show. */
export type MidiAction = 'go' | 'stop' | 'pause' | 'resume' | 'panic' | 'next' | 'previous' | 'audition';
export interface MidiControl {
  map: Partial<Record<MidiAction, MidiTrigger | null>>;
  /** Listen for MIDI Show Control with this device ID (127 always works too). */
  msc: { enabled: boolean; deviceId: number };
}

export interface Patch {
  id: string;
  name: string;
  /** Output device id; '' follows the system default output. */
  device: string;
  deviceLabel: string;
  /** Number of cue outputs (1–64). */
  outputs: number;
  names: string[];
  /** Cue output → device output levels, keyed "cueOut,devOut" (absent = -inf). */
  routing: Record<string, Db>;
  main: Db;
}

export interface Settings {
  minGoTime: number;
  panicTime: number;
  /** Stopping a cue fades it out over this many seconds (a second stop during it is immediate). */
  stopFade: number;
  lockPlayhead: boolean;
  autoNumber: number;
  rowSize: 'small' | 'medium' | 'large';
  maxDb: number;
  minDb: number;
  defaultFade: number;
  autosave: boolean;
  backups: boolean;
  /** Patch auditioned cues play through ('' = no sound). */
  audition: string;
  /** Files longer than this many minutes play from disk instead of being loaded into memory (0 = never). */
  streamMinutes: number;
  /** Defaults for new cues of each type. */
  templates: Partial<Record<CueType, Partial<Cue>>>;
  midiControl: MidiControl;
}

export interface Show {
  app: 'audio-player';
  version: 1;
  lists: CueList[];
  patches: Patch[];
  settings: Settings;
}

// ---------------------------------------------------------------------------------------------------------

export const COLORS: { value: string; label: string; css: string }[] = [
  { value: '', label: 'None', css: 'transparent' },
  { value: 'red', label: 'Red', css: '#e5484d' },
  { value: 'orange', label: 'Orange', css: '#f0882a' },
  { value: 'yellow', label: 'Yellow', css: '#e7c32a' },
  { value: 'green', label: 'Green', css: '#30a46c' },
  { value: 'teal', label: 'Teal', css: '#12a594' },
  { value: 'blue', label: 'Blue', css: '#4793f1' },
  { value: 'purple', label: 'Purple', css: '#8e4ec6' },
  { value: 'pink', label: 'Pink', css: '#d6409f' },
  { value: 'grey', label: 'Grey', css: '#8b8d98' },
];

export const TYPE_LABEL: Record<CueType, string> = {
  audio: 'Audio', fade: 'Fade', group: 'Group', start: 'Start', stop: 'Stop', pause: 'Pause', load: 'Load', reset: 'Reset', goto: 'Go to', devamp: 'Devamp', wait: 'Wait', memo: 'Memo', timecode: 'Timecode',
};
/** Cue types that act on another cue. */
export const TARGETED: CueType[] = ['fade', 'start', 'stop', 'pause', 'load', 'reset', 'goto', 'devamp'];

export const uid = (): string => crypto.randomUUID();

export function defaultSettings(): Settings {
  return { minGoTime: 0, panicTime: 1, stopFade: 2, lockPlayhead: true, autoNumber: 1, rowSize: 'medium', maxDb: 12, minDb: -60, defaultFade: 5, autosave: true, backups: true, audition: '', streamMinutes: 10, templates: {}, midiControl: { map: {}, msc: { enabled: false, deviceId: 1 } } };
}

export function defaultPatch(name = 'Main', device = '', deviceLabel = 'System default', outputs = 2): Patch {
  const routing: Record<string, Db> = {};
  for (let i = 0; i < outputs; i++) routing[`${i},${i}`] = 0;
  return { id: uid(), name, device, deviceLabel, outputs, names: Array.from({ length: outputs }, (_, i) => String(i + 1)), routing, main: 0 };
}

export function newShow(): Show {
  return { app: 'audio-player', version: 1, lists: [{ id: uid(), name: 'Main cue list', cues: [] }], patches: [defaultPatch()], settings: defaultSettings() };
}

export function emptyLevels(inputs: number, outputs: number): Levels {
  return { main: 0, inputs: Array(inputs).fill(0), outputs: Array(outputs).fill(0), cross: {} };
}

/** Each file channel to the matching output; a mono file to the first two. */
export function defaultLevels(inputs: number, outputs: number): Levels {
  const l = emptyLevels(inputs, outputs);
  if (inputs === 1) for (let o = 0; o < Math.min(2, outputs); o++) l.cross[`0,${o}`] = 0;
  else for (let i = 0; i < Math.min(inputs, outputs); i++) l.cross[`${i},${i}`] = 0;
  return l;
}

export function newCue(type: CueType, s: Settings): Cue {
  const c: Cue = { id: uid(), type, number: '', name: '', notes: '', color: '', preWait: 0, postWait: 0, duration: 0, continueMode: 'none', armed: true, flagged: false, target: '' };
  if (type === 'audio') Object.assign(c, { file: '', patch: '', start: 0, end: null, playCount: 1, loop: false, rate: 1, levels: emptyLevels(0, 0), trim: { main: 0, outputs: [] } });
  // A new fade is a fade-out: the target's main level down to silence, then stop it. The Fade tab changes that.
  if (type === 'fade') Object.assign(c, { duration: s.defaultFade, fade: { levels: { ...emptyLevels(0, 0), main: null }, active: { main: true }, stopWhenDone: true, relative: false, shape: 's' } });
  if (type === 'wait') c.duration = 5;
  if (type === 'devamp') c.devamp = { mode: 'slice', startNext: false, stopTarget: false };
  if (type === 'load') c.loadTime = 0;
  if (type === 'timecode') c.ltc = { start: '01:00:00:00', fps: 25, output: 1, level: -12 };
  // The show's defaults for this type (Use as default for new cues).
  const t = s.templates?.[type];
  if (t) Object.assign(c, JSON.parse(JSON.stringify(t)));
  if (type === 'group') Object.assign(c, { mode: 'timeline', children: [], collapsed: false, playlist: { loop: false, shuffle: false, crossfade: false, crossfadeTime: 2 } });
  return c;
}

// ---- levels -------------------------------------------------------------------------------------------------
export const dbToGain = (d: Db, min: number): number => (d === null || d <= min ? 0 : Math.pow(10, d / 20));

export function fmtDb(d: Db): string {
  if (d === null) return '-inf';
  const r = Math.round(d * 10) / 10;
  return r > 0 ? `+${r}` : String(r);
}

/** Typed dB: no sign means negative, "+" boosts, blank or "inf" is silent; clamped to the show's limits. */
export function parseDb(text: string, s: Settings): Db | undefined {
  const t = text.trim().toLowerCase().replace(/\s*db$/, '');
  if (t === '' || /^-?inf/.test(t)) return null;
  const n = Number(t);
  if (!Number.isFinite(n)) return null;
  const v = t.startsWith('+') || t.startsWith('-') ? n : -Math.abs(n);
  if (v <= s.minDb) return null;
  return Math.min(s.maxDb, v);
}

// ---- time ---------------------------------------------------------------------------------------------------
export function fmtTime(sec: number, cents = true): string {
  if (!Number.isFinite(sec)) return '∞';
  const neg = sec < 0;
  let s = Math.abs(sec);
  const h = Math.floor(s / 3600);
  s -= h * 3600;
  const m = Math.floor(s / 60);
  s -= m * 60;
  const ss = cents ? (Math.floor(s * 100) / 100).toFixed(2).padStart(5, '0') : String(Math.floor(s)).padStart(2, '0');
  return (neg ? '-' : '') + (h ? `${h}:${String(m).padStart(2, '0')}:` : `${String(m).padStart(2, '0')}:`) + ss;
}

/** "5", "1:30", "1:02:03.5" → seconds; undefined if unreadable. */
export function parseTime(text: string): number | undefined {
  const t = text.trim();
  if (!t) return 0;
  const parts = t.split(':').map(Number);
  if (parts.some((p) => !Number.isFinite(p)) || parts.length > 3) return undefined;
  return parts.reduce((a, p) => a * 60 + p, 0);
}

// ---- tree helpers -------------------------------------------------------------------------------------------
export interface Where {
  list: CueList;
  parent: Cue | null;
  siblings: Cue[];
  index: number;
}

export function* walk(cues: Cue[]): Generator<Cue> {
  for (const c of cues) {
    yield c;
    if (c.children) yield* walk(c.children);
  }
}

export function locate(show: Show, id: string): Where | null {
  for (const list of show.lists) {
    const r = find(list.cues, null);
    if (r) return { list, ...r };
    function find(arr: Cue[], parent: Cue | null): { parent: Cue | null; siblings: Cue[]; index: number } | null {
      for (let i = 0; i < arr.length; i++) {
        if (arr[i].id === id) return { parent, siblings: arr, index: i };
        const k = arr[i].children;
        if (k) {
          const r2 = find(k, arr[i]);
          if (r2) return r2;
        }
      }
      return null;
    }
  }
  return null;
}

export function cueById(show: Show, id: string): Cue | null {
  for (const l of show.lists) for (const c of walk(l.cues)) if (c.id === id) return c;
  return null;
}

/** "12 • Storm" / "Storm" / "12". */
export function cueLabel(c: Cue | null | undefined, show?: Show): string {
  if (!c) return '';
  const name = displayName(c, show);
  return c.number ? `${c.number} • ${name}` : name;
}

export function displayName(c: Cue, show?: Show): string {
  if (c.name) return c.name;
  const t = show && c.target ? cueById(show, c.target) : null;
  const tn = t ? (t.number || t.name || displayName(t)) : '';
  switch (c.type) {
    case 'audio': return c.file ? c.file.split(/[\\/]/).pop()!.replace(/\.[^.]+$/, '') : 'Audio';
    case 'fade': return t ? `${c.fade?.stopWhenDone ? 'Fade and stop' : 'Fade'} ${tn}` : 'Fade';
    case 'wait': return `Wait ${fmtTime(c.duration)}`;
    case 'timecode': return `Timecode from ${c.ltc?.start ?? ''}`;
    case 'group': return 'Group';
    case 'memo': return 'Memo';
    default: return t ? `${TYPE_LABEL[c.type]} ${tn}` : TYPE_LABEL[c.type];
  }
}

// ---- updates ------------------------------------------------------------------------------------------------
export interface UpdateState {
  /** Installed, so it can update itself. */
  installed: boolean;
  version: string;
  activity: '' | 'checking' | 'downloading';
  percent: number;
  /** The version that is downloaded and can be installed. */
  ready: string;
  /** When it last looked. 0 = not yet. */
  checked: number;
  error: string;
}

/** What a cue passes on as the default for new cues of its type: its settings, not what makes it this cue. */
export function templateOf(c: Cue): Partial<Cue> {
  const t = JSON.parse(JSON.stringify(c)) as Partial<Cue>;
  for (const k of ['id', 'number', 'name', 'notes', 'target', 'file', 'children', 'hotkey', 'midi', 'cell', 'slices', 'sliceCounts', 'inputNames', 'start', 'end', 'wallClock', 'timecode'] as const) delete t[k];
  if (t.levels) t.levels = { main: t.levels.main, inputs: [], outputs: [], cross: {} };
  if (t.trim) t.trim = { main: t.trim.main, outputs: [] };
  // Channel levels belong to one target; the main level carries over.
  if (t.fade) t.fade = { ...t.fade, levels: { ...emptyLevels(0, 0), main: t.fade.levels.main }, active: t.fade.active.main ? { main: true } : {} };
  return t;
}

/** Normalise a show from an older version or another source. */
export function upgradeShow(s: Show): Show {
  s.settings = { ...defaultSettings(), ...s.settings };
  if (!s.settings.templates) s.settings.templates = {};
  if (!s.settings.midiControl) s.settings.midiControl = { map: {}, msc: { enabled: false, deviceId: 1 } };
  for (const l of s.lists) if (l.kind === 'cart') { l.rows ||= 4; l.cols ||= 4; }
  removeWaitCues(s);
  return s;
}

/**
 * Wait cues (from shows made before they were taken out) become a pre-wait on the cue after them, so the show
 * runs the same: whatever started the Wait now starts that cue, which waits as long first. A Wait that didn't
 * carry on to the next cue, or had nothing after it, did nothing and is dropped. Cues that targeted it target
 * the next cue instead.
 */
function removeWaitCues(s: Show): void {
  const moved = new Map<string, string | null>();
  const fix = (cues: Cue[]) => {
    for (let i = 0; i < cues.length; i++) {
      const w = cues[i];
      if (w.children) fix(w.children);
      if (w.type !== 'wait') continue;
      const next = cues[i + 1] ?? null;
      if (next && w.continueMode !== 'none') {
        next.preWait += w.preWait + (w.continueMode === 'follow' ? w.duration : w.postWait);
      }
      moved.set(w.id, next?.id ?? null);
      cues.splice(i, 1);
      i--;
    }
  };
  for (const l of s.lists) fix(l.cues);
  if (!moved.size) return;
  for (const l of s.lists) for (const c of walk(l.cues)) if (c.target && moved.has(c.target)) c.target = moved.get(c.target) ?? '';
}
