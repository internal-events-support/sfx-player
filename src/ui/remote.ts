// Remote control, in the window: carries out commands from HTTP, OSC, the phone remote and Companion, and publishes
// the show's state for them. Commands are paths like ['go'], ['cue', '5', 'start'] or ['playhead', 'next'].
import { cueById, cueLabel, displayName, fmtTime, TYPE_LABEL, walk, type Cue, type CueList, type CueType } from '../shared/types';
import * as P from './engine/player';
import { activeList, addCue, applyRemoteShow, flat, on, save, select, setCue, setList, setMode, store } from './store';
import { markEditFrom } from './mirror';
import type { Show } from '../shared/types';

const cueJson = (c: Cue) => ({ number: c.number, name: displayName(c, store.show), id: c.id, type: c.type });
/** A cue the way QLab's queries describe one. */
const brief = (c: Cue) => ({ uniqueID: c.id, number: c.number, name: displayName(c, store.show), listName: displayName(c, store.show), type: TYPE_LABEL[c.type], colorName: c.color || 'none', flagged: c.flagged, armed: c.armed });
const tree = (cs: Cue[]): unknown[] => cs.map((c) => ({ ...brief(c), ...(c.children ? { cues: tree(c.children) } : {}) }));

/** Cues a reference means: a number (or name), "selected", "playhead", "active" or "*". */
function findCues(ref: string, byId = false): Cue[] {
  const all: Cue[] = [];
  for (const l of store.show.lists) for (const c of walk(l.cues)) all.push(c);
  if (byId) return all.filter((c) => c.id === ref);
  const r = ref.toLowerCase();
  if (r === 'selected') return [...store.selection].map((id) => cueById(store.show, id)).filter((c): c is Cue => !!c);
  if (r === 'playhead' || r === 'playbackposition') { const c = cueById(store.show, P.playhead(activeList())); return c ? [c] : []; }
  if (r === 'active') return [...P.runs.values()].map((x) => x.cue);
  if (r === '*') return all;
  const byNumber = all.filter((c) => c.number === ref);
  if (byNumber.length) return byNumber;
  return all.filter((c) => (c.name || '').toLowerCase() === r);
}
function oneCue(ref: string): Cue {
  const c = findCues(ref)[0];
  if (!c) throw new Error(`There’s no cue ${ref}`);
  return c;
}
function listOf(c: Cue): CueList | undefined {
  return store.show.lists.find((l) => [...walk(l.cues)].some((k) => k.id === c.id));
}
function findList(ref: string): CueList {
  const r = ref.toLowerCase();
  const l = store.show.lists.find((x) => x.id === ref || x.name.toLowerCase() === r) ?? store.show.lists[Number(ref) - 1];
  if (!l) throw new Error(`There’s no cue list ${ref}`);
  return l;
}
const truthy = (v: unknown) => v === true || v === 1 || /^(1|true|on|yes|t|y)$/i.test(String(v));
const num = (v: unknown, what: string) => {
  // Nothing (or null, which is what a sender's NaN arrives as) isn't 0.
  if (v === null || v === undefined || (typeof v === 'string' && v.trim() === '')) throw new Error(`${what} needs a number`);
  const n = Number(v);
  if (!Number.isFinite(n)) throw new Error(`${what} needs a number`);
  return n;
};

function movePlayhead(dir: 1 | -1, sequence = false): void {
  const list = activeList();
  const order = flat(list).map((f) => f.cue);
  let i = order.findIndex((c) => c.id === P.playhead(list));
  if (i < 0) i = dir > 0 ? -1 : order.length;
  i += dir;
  // A sequence moves past every cue that continues into the next.
  if (sequence) while (i > 0 && i < order.length && order[i - 1].continueMode !== 'none') i += dir;
  const c = order[Math.max(0, Math.min(order.length - 1, i))];
  if (c) P.setPlayhead(list.id, c.id);
}

/** A level address: /level/{in}/{out}, where 0 is the main row or column. */
function levelKey(i: number, o: number): string {
  if (!i && !o) return 'main';
  if (!o) return `in:${i - 1}`;
  if (!i) return `out:${o - 1}`;
  return `x:${i - 1},${o - 1}`;
}

/**
 * QLab-style value arguments: a value, "toggle" or a /toggle suffix for true/false settings, and "+ 2" / "- 2"
 * (or /+/2) to step a number up or down.
 */
function stepped(rest: string[], args: unknown[]): { arg: unknown; delta: number | null; toggle: boolean } {
  const r = rest.filter((x) => x !== 'live');
  if (r[0] === '+' || r[0] === '-') {
    const n = Number(args[0] ?? r[1]);
    if (!Number.isFinite(n)) throw new Error('A step needs a number');
    return { arg: undefined, delta: r[0] === '+' ? n : -n, toggle: false };
  }
  const toggle = r[0] === 'toggle' || args[0] === 'toggle';
  return { arg: toggle ? undefined : (args[0] ?? r[0]), delta: null, toggle };
}

async function cueCommand(cs: Cue[], verb: string, rest: string[], args: unknown[]): Promise<unknown> {
  const v = verb.toLowerCase();
  const first = cs[0];
  const st = stepped(rest, args);
  const arg = st.arg;
  /** Set a number from a value or a step, within limits; returns the result. */
  const setNum = (cur: number, min: number, max: number, set: (c: Cue, n: number) => void): number | undefined => {
    if (arg === undefined && st.delta === null) return undefined;
    for (const c of cs) set(c, Math.max(min, Math.min(max, st.delta !== null ? cur + st.delta : num(arg, verb))));
    return st.delta !== null ? cur + st.delta : num(arg, verb);
  };
  /** Set a true/false from a value or a toggle. */
  const setBool = (cur: boolean, set: (c: Cue, b: boolean) => void): void => {
    if (st.toggle) cs.forEach((c) => set(c, !cur));
    else if (arg !== undefined) cs.forEach((c) => set(c, truthy(arg)));
  };
  switch (v) {
    case 'start': case 'go': cs.forEach((c) => P.start(c, { audition: P.alwaysAudition })); return;
    // Stream Deck's "toggle": start it, or stop it if it's playing.
    case 'toggle': cs.forEach((c) => (P.runs.get(c.id) ? P.stopCue(c) : P.start(c, { audition: P.alwaysAudition }))); return;
    case 'stop': cs.forEach((c) => P.stopCue(c)); return;
    case 'hardstop': cs.forEach((c) => P.stop(c)); return;
    case 'panic': cs.forEach((c) => P.stop(c, store.show.settings.panicTime)); return;
    case 'panicintime': cs.forEach((c) => P.stop(c, num(arg, 'panicInTime'))); return;
    case 'pause': case 'hardpause': cs.forEach(P.pauseCue); return;
    case 'resume': cs.forEach(P.resumeCue); return;
    case 'release': cs.forEach(P.release); return;
    case 'auditionstart': cs.forEach((c) => P.start(c, { audition: true })); return;
    case 'unload': cs.forEach(P.clearLoadTime); return;
    case 'togglepause': cs.forEach(P.togglePause); return;
    case 'load': cs.forEach((c) => (arg === undefined ? void P.load(c) : P.loadToTime(c, num(arg, 'load')))); return;
    case 'loadat': cs.forEach((c) => P.loadToTime(c, num(arg, 'loadAt'))); return;
    case 'preview': cs.forEach((c) => P.preview(c)); return;
    case 'audition': case 'auditionpreview': cs.forEach((c) => P.preview(c, { audition: true })); return;
    case 'reset': cs.forEach((c) => P.stop(c)); return;
    case 'devamp': cs.forEach((c) => P.devampCue(c)); return;
    case 'next': cs.forEach((c) => P.playlistSkip(c, 1)); return;
    case 'previous': case 'prev': cs.forEach((c) => P.playlistSkip(c, -1)); return;
    case 'playhead': case 'setplayhead': { const l = listOf(first); if (l) { if (l.id !== store.list) setList(l.id); P.setPlayhead(l.id, first.id); } return; }
    case 'level': case 'sliderlevel': {
      const live = rest.includes('live');
      const nums = rest.filter((x) => x !== 'live');
      // /sliderLevel/{out} is an output level; /level/{in}/{out} a crosspoint (0 = main).
      const two = v === 'level' || nums.length >= 2 && nums[1] !== '+' && nums[1] !== '-';
      const i = two ? Number(nums[0] ?? 0) : 0;
      const o = two ? Number(nums[1] ?? 0) : Number(nums[0] ?? 0);
      const after = nums.slice(two ? 2 : 1);
      const key = levelKey(i, o);
      const cur = P.levelAt(first.levels ?? { main: 0, inputs: [], outputs: [], cross: {} }, key);
      let raw = args[0] ?? after[0];
      if (after[0] === '+' || after[0] === '-') {
        const n = Number(args[0] ?? after[1]);
        if (!Number.isFinite(n)) throw new Error('A step needs a number');
        raw = (cur ?? store.show.settings.minDb) + (after[0] === '+' ? n : -n);
      }
      if (raw === undefined) return cur;
      let db = String(raw).toLowerCase().includes('inf') ? null : num(raw, 'level');
      if (db !== null) db = db <= store.show.settings.minDb ? null : Math.min(store.show.settings.maxDb, db);
      for (const c of cs) {
        P.liveLevel(c, key, db);
        if (!live) setCue(c.id, (k) => {
          if (!k.levels) return;
          if (key === 'main') k.levels.main = db;
          else if (key.startsWith('in:')) k.levels.inputs[Number(key.slice(3))] = db;
          else if (key.startsWith('out:')) k.levels.outputs[Number(key.slice(4))] = db;
          else if (db === null) delete k.levels.cross[key.slice(2)]; else k.levels.cross[key.slice(2)] = db;
        });
      }
      return;
    }
    // Queries, and settings that take a value.
    case 'number': if (arg !== undefined) setCue(first.id, { number: String(arg) }); return first.number;
    case 'name': case 'displayname': if (arg !== undefined && v === 'name') setCue(first.id, { name: String(arg) }); return displayName(first, store.show);
    case 'notes': if (arg !== undefined) setCue(first.id, { notes: String(arg) }); return first.notes;
    case 'type': return first.type;
    case 'uniqueid': return first.id;
    case 'armed': setBool(first.armed, (c, b) => setCue(c.id, { armed: b })); return cueById(store.show, first.id)?.armed;
    case 'flagged': setBool(first.flagged, (c, b) => setCue(c.id, { flagged: b })); return cueById(store.show, first.id)?.flagged;
    case 'autoload': return true; // every cue is loaded ahead here
    case 'rate': {
      const cur = first.rate ?? 1;
      const live = rest.includes('live');
      const n = setNum(cur, 0.03, 33, (c, r) => { if (!live) setCue(c.id, { rate: r }); P.liveRate(c, r); });
      return n ?? cur;
    }
    case 'colorname': if (arg !== undefined) cs.forEach((c) => setCue(c.id, { color: String(arg).toLowerCase() === 'none' ? '' : String(arg).toLowerCase() })); return first.color || 'none';
    case 'prewait': return setNum(first.preWait, 0, 86400, (c, n) => setCue(c.id, { preWait: n })) ?? first.preWait;
    case 'postwait': return setNum(first.postWait, 0, 86400, (c, n) => setCue(c.id, { postWait: n })) ?? first.postWait;
    case 'duration': {
      if (first.type !== 'fade' && first.type !== 'wait') return P.cueLength(first);
      return setNum(first.duration, 0, 86400, (c, n) => setCue(c.id, { duration: n })) ?? first.duration;
    }
    case 'continuemode': {
      const modes = ['none', 'continue', 'follow'] as const;
      const cur = modes.indexOf(first.continueMode);
      if (st.delta !== null) cs.forEach((c) => setCue(c.id, { continueMode: modes[(((modes.indexOf(c.continueMode) + st.delta!) % 3) + 3) % 3] }));
      else if (arg !== undefined) cs.forEach((c) => setCue(c.id, { continueMode: modes[num(arg, 'continueMode')] ?? 'none' }));
      return modes.indexOf(cueById(store.show, first.id)?.continueMode ?? 'none') ?? cur;
    }
    case 'isrunning': return !!P.runs.get(first.id) && !P.runs.get(first.id)!.paused;
    case 'ispaused': return !!P.runs.get(first.id)?.paused;
    case 'isbroken': return store.warnings.has(first.id);
    case 'actionelapsed': { const r = P.runs.get(first.id); return r ? P.actionElapsed(r) : 0; }
    case 'percentactionelapsed': { const r = P.runs.get(first.id); const d = r ? (r.voice?.duration ?? r.duration) : 0; return r && d && Number.isFinite(d) ? Math.min(1, P.actionElapsed(r) / d) : 0; }
  }
  throw new Error(`Unknown cue command: ${verb}`);
}

/** Carry out one remote command. */
export async function command(path: string[], args: unknown[]): Promise<unknown> {
  const [head = '', ...rest] = path;
  switch (head.toLowerCase()) {
    case 'state': return snapshot();
    // QLab-style questions about the show.
    case 'cuelists': return store.show.lists.map((l) => ({ uniqueID: l.id, number: '', name: l.name, type: l.kind === 'cart' ? 'Cue Cart' : 'Cue List', cues: tree(l.cues) }));
    case 'selectedcues': return [...store.selection].map((id) => cueById(store.show, id)).filter((c): c is Cue => !!c).map(brief);
    case 'runningcues': case 'runningorpausedcues': return [...P.runs.values()].filter((r) => head.toLowerCase() === 'runningorpausedcues' || !r.paused).map((r) => brief(r.cue));
    case 'showmode': {
      const w = String(rest[0] ?? args[0] ?? '');
      if (w) setMode(w === 'toggle' ? (store.mode === 'show' ? 'edit' : 'show') : truthy(w) ? 'show' : 'edit');
      return store.mode === 'show';
    }
    case 'new': {
      const type = String(rest[0] ?? args[0] ?? '').toLowerCase() as CueType;
      if (!(type in TYPE_LABEL) || type === 'wait') throw new Error(type === 'wait' ? 'There are no Wait cues: use a pre-wait or post-wait instead' : `Can’t make a cue of type ${type || '(none)'}`);
      const made = addCue(type);
      return made[0]?.id ?? null;
    }
    case 'go': {
      if (rest[0]) {
        const c = oneCue(rest[0]);
        const l = listOf(c);
        if (!l) return;
        if (l.id !== store.list) setList(l.id);
        P.setPlayhead(l.id, c.id);
        P.go(l);
      } else P.go();
      return;
    }
    case 'audition-go': case 'auditiongo': P.go(undefined, { audition: true }); return;
    // From the browser copies of the app.
    case 'golist': { const l = store.show.lists.find((x) => x.id === args[0]); if (l) P.go(l, { audition: !!args[1] }); return; }
    case 'playheadend': if (rest[0]) P.setPlayhead(rest[0], ''); return;
    case 'edit': {
      const m = args[0] as { show: Show; from: string } | undefined;
      if (!m?.show?.lists) throw new Error('No show in the edit');
      markEditFrom(m.from);
      applyRemoteShow(m.show);
      // Trims and levels changed elsewhere take effect on what's playing.
      for (const r of P.runs.values()) { const c = store.show.lists.flatMap((l) => [...walk(l.cues)]).find((k) => k.id === r.cue.id); if (c) { r.cue = c; P.liveTrim(c); } }
      return;
    }
    case 'stop': case 'hardstop': P.stopAll(); return;
    case 'panic': if (args[0] !== undefined && args[0] !== null) P.panicIn(num(args[0], 'panic')); else P.panic(); return;
    case 'pause': P.pauseAll(); return;
    case 'resume': P.resumeAll(); return;
    case 'reset': P.resetAll(); return;
    case 'save': await save(); return;
    case 'alwaysaudition': {
      const w = (rest[0] ?? String(args[0] ?? 'toggle')).toLowerCase();
      P.setAlwaysAudition(w === 'toggle' ? !P.alwaysAudition : truthy(w));
      return P.alwaysAudition;
    }
    case 'list': case 'cuelist': {
      if (!rest[0]) return store.show.lists.map((l) => ({ id: l.id, name: l.name, kind: l.kind ?? 'list' }));
      setList(findList(rest[0]).id);
      return;
    }
    case 'playhead': {
      const w = (rest[0] ?? '').toLowerCase();
      if (w === 'next') movePlayhead(1);
      else if (w === 'previous' || w === 'prev') movePlayhead(-1);
      else if (w === 'nextsequence') movePlayhead(1, true);
      else if (w === 'previoussequence') movePlayhead(-1, true);
      else if (w) return cueCommand([oneCue(rest[0])], 'playhead', [], []);
      return P.playhead(activeList());
    }
    case 'select': {
      const w = (rest[0] ?? '').toLowerCase();
      const order = flat(activeList()).map((f) => f.cue.id);
      const i = order.indexOf(store.focus);
      if (w === 'next' || w === 'previous') { const n = order[Math.max(0, Math.min(order.length - 1, i + (w === 'next' ? 1 : -1)))]; if (n) select([n]); return; }
      const c = oneCue(rest[0]);
      const l = listOf(c);
      if (l && l.id !== store.list) setList(l.id);
      select([c.id]);
      return;
    }
    case 'cue': case 'cueid': {
      const [ref, verb, ...more] = rest;
      if (!ref || !verb) throw new Error('Give a cue and what to do, e.g. cue/5/start');
      const cs = findCues(ref, head.toLowerCase() === 'cueid');
      if (!cs.length) throw new Error(`There’s no cue ${ref}`);
      return cueCommand(cs, verb, more, args);
    }
  }
  throw new Error(`Unknown command: ${path.join('/')}`);
}

// ---- state ------------------------------------------------------------------------------------------------
function runInfo(c: Cue) {
  const r = P.runs.get(c.id);
  if (!r) return null;
  const d = r.voice ? r.voice.duration : r.duration || P.cueLength(c);
  const el = r.state === 'prewait' ? 0 : P.actionElapsed(r);
  return {
    state: r.paused ? 'paused' : r.state === 'prewait' ? 'waiting' : 'playing',
    elapsed: Math.round(el * 10) / 10,
    duration: Number.isFinite(d) ? Math.round(d * 10) / 10 : null,
    remaining: Number.isFinite(d) ? Math.max(0, Math.round((d - el) * 10) / 10) : null,
    audition: r.audition,
    fade: (() => { const f = P.fadeOf(r); return f ? { kind: f.kind, left: Math.round(f.left * 10) / 10 } : null; })(),
  };
}

/** Everything a remote needs to show the show. Times are seconds; null = loops forever or unknown. */
export function snapshot() {
  const list = activeList();
  const ph = cueById(store.show, P.playhead(list));
  const running = [...P.runs.values()].filter((r) => r.state !== 'done' && !(r.cue.type === 'group' && r.cue.mode !== 'playlist'));
  return {
    app: 'audio-player',
    show: store.name,
    saved: !store.dirty,
    mode: store.mode,
    alwaysAudition: P.alwaysAudition,
    paused: P.anyPaused(),
    playing: running.some((r) => !r.paused),
    problems: store.warnings.size,
    list: { id: list.id, name: list.name, kind: list.kind ?? 'list' },
    lists: store.show.lists.map((l) => ({ id: l.id, name: l.name, kind: l.kind ?? 'list', cues: [...walk(l.cues)].length })),
    playhead: ph ? { ...cueJson(ph), label: cueLabel(ph, store.show), notes: ph.notes, loadedAt: P.loadedTime(ph) ?? null } : null,
    cues: flat(list, true).map(({ cue, depth }) => ({
      ...cueJson(cue), depth, color: cue.color, armed: cue.armed, flagged: cue.flagged, hotkey: cue.hotkey || null, cell: cue.cell ?? null,
      length: Number.isFinite(P.cueLength(cue)) ? Math.round(P.cueLength(cue) * 10) / 10 : null,
      run: runInfo(cue), broken: store.warnings.get(cue.id) ?? null,
    })),
    running: running.map((r) => ({ ...cueJson(r.cue), label: cueLabel(r.cue, store.show), ...runInfo(r.cue)!, timeLeft: (() => { const i = runInfo(r.cue)!; return i.remaining === null ? null : fmtTime(i.remaining, false); })() })),
  };
}

let pending = 0;
let last = '';
function publish(): void {
  if (pending) return;
  pending = window.setTimeout(() => {
    pending = 0;
    const json = JSON.stringify(snapshot());
    if (json !== last) { last = json; window.ap.remoteState(json, store.name); }
  }, 40);
}

export function startRemote(): void {
  window.ap.onRemote(async (id, path, args) => {
    try {
      const v = await command(path, args);
      window.ap.remoteReply(id, v === undefined ? null : v, null);
    } catch (e) {
      window.ap.remoteReply(id, null, (e as Error).message);
    }
  });
  for (const ev of ['show', 'runs', 'list', 'mode', 'select', 'saved', 'warnings'] as const) on(ev, publish);
  // Times move while cues play.
  setInterval(() => { if (P.runs.size) publish(); }, 250);
  P.setEventHook((name, c) => window.ap.remoteEvent(name, c ? cueJson(c) : undefined));
  publish();
}
