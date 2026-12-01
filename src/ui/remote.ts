// Remote control, in the window: carries out commands from HTTP, OSC, the phone remote and Companion, and publishes
// the show's state for them. Commands are paths like ['go'], ['cue', '5', 'start'] or ['playhead', 'next'].
import { cueById, cueLabel, displayName, fmtTime, walk, type Cue, type CueList } from '../shared/types';
import * as P from './engine/player';
import { activeList, applyRemoteShow, flat, on, save, select, setCue, setList, store } from './store';
import { markEditFrom } from './mirror';
import type { Show } from '../shared/types';

const cueJson = (c: Cue) => ({ number: c.number, name: displayName(c, store.show), id: c.id, type: c.type });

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

async function cueCommand(cs: Cue[], verb: string, rest: string[], args: unknown[]): Promise<unknown> {
  const v = verb.toLowerCase();
  const first = cs[0];
  const arg = args[0] ?? rest[0];
  switch (v) {
    case 'start': case 'go': cs.forEach((c) => P.start(c, { audition: P.alwaysAudition })); return;
    case 'stop': case 'hardstop': cs.forEach((c) => P.stop(c)); return;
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
      const i = Number(nums[0] ?? 0);
      const o = Number(nums[1] ?? 0);
      const raw = args[0] ?? nums[2];
      const key = levelKey(i, o);
      if (raw === undefined) return P.levelAt(first.levels ?? { main: 0, inputs: [], outputs: [], cross: {} }, key);
      const db = String(raw).toLowerCase().includes('inf') ? null : num(raw, 'level');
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
    case 'armed': if (arg !== undefined) cs.forEach((c) => setCue(c.id, { armed: truthy(arg) })); return first.armed;
    case 'flagged': if (arg !== undefined) cs.forEach((c) => setCue(c.id, { flagged: truthy(arg) })); return first.flagged;
    case 'colorname': if (arg !== undefined) cs.forEach((c) => setCue(c.id, { color: String(arg).toLowerCase() === 'none' ? '' : String(arg).toLowerCase() })); return first.color || 'none';
    case 'prewait': if (arg !== undefined) setCue(first.id, { preWait: num(arg, 'preWait') }); return first.preWait;
    case 'postwait': if (arg !== undefined) setCue(first.id, { postWait: num(arg, 'postWait') }); return first.postWait;
    case 'duration': if (arg !== undefined && (first.type === 'fade' || first.type === 'wait')) setCue(first.id, { duration: num(arg, 'duration') }); return P.cueLength(first);
    case 'continuemode': if (arg !== undefined) setCue(first.id, { continueMode: (['none', 'continue', 'follow'] as const)[num(arg, 'continueMode')] ?? 'none' }); return ['none', 'continue', 'follow'].indexOf(first.continueMode);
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
    case 'panic': if (args[0] !== undefined) P.panicIn(num(args[0], 'panic')); else P.panic(); return;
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
