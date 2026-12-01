// The open show: editing (with undo), selection, the active list, saving and warnings.
import { cueById, cueLabel, defaultLevels, locate, newCue, newShow, TARGETED, templateOf, uid, upgradeShow, walk, type Cue, type CueList, type CueType, type Show } from '../shared/types';
import { clientId, onMirror, send, WEB } from './web';

type Ev = 'show' | 'runs' | 'select' | 'list' | 'saved' | 'mode' | 'warnings' | 'log' | 'media';
const handlers = new Map<Ev, Set<() => void>>();
export function on(ev: Ev, fn: () => void): void {
  if (!handlers.has(ev)) handlers.set(ev, new Set());
  handlers.get(ev)!.add(fn);
}
export function emit(ev: Ev): void {
  handlers.get(ev)?.forEach((fn) => {
    try { fn(); } catch (e) { console.error(e); }
  });
}

export interface MediaInfo { channels: number; duration: number; sampleRate: number; peaks: Float32Array }

export const store = {
  show: newShow(),
  /** Show folder; null until saved. */
  dir: null as string | null,
  name: 'Untitled show',
  dirty: false,
  selection: new Set<string>(),
  /** The last cue clicked (the inspector shows it). */
  focus: '' as string,
  list: '' as string,
  mode: 'edit' as 'edit' | 'show' | 'activity',
  media: new Map<string, MediaInfo>(),
  missing: new Set<string>(),
  warnings: new Map<string, string>(),
  log: [] as { t: number; text: string; bad?: boolean }[],
  clip: [] as Cue[],
};
store.list = store.show.lists[0].id;

export function log(text: string, bad = false): void {
  store.log.push({ t: Date.now(), text, bad });
  if (store.log.length > 1000) store.log.splice(0, 200);
  emit('log');
}

export const activeList = (): CueList => store.show.lists.find((l) => l.id === store.list) ?? store.show.lists[0];
export const focused = (): Cue | null => (store.focus ? cueById(store.show, store.focus) : null);
export const selected = (): Cue[] => [...store.selection].map((id) => cueById(store.show, id)).filter((c): c is Cue => !!c);

// ---- undo -------------------------------------------------------------------------------------------------
const undoStack: string[] = [];
const redoStack: string[] = [];
let quiet = false;

/** Change the show; one undo step per call. */
export function edit(fn: (s: Show) => void, opts: { undo?: boolean } = {}): void {
  if (opts.undo !== false && !quiet) {
    undoStack.push(JSON.stringify(store.show));
    if (undoStack.length > 200) undoStack.shift();
    redoStack.length = 0;
  }
  fn(store.show);
  setDirty(true);
  check();
  emit('show');
  if (WEB) sendShow();
}

// ---- browser copies: the show comes from the app, and edits go back to it ----------------------------------
let sendTimer = 0;
function sendShow(): void {
  clearTimeout(sendTimer);
  sendTimer = window.setTimeout(() => send(['edit'], [{ show: store.show, from: clientId }]), 120);
}
if (WEB) {
  onMirror('show', (d) => {
    const m = d as { show: Show; name: string; dir: string | null; dirty: boolean; from: string };
    store.name = m.name;
    store.dir = m.dir;
    store.dirty = m.dirty;
    // Our own edit coming back: we already have it (and may have edited again since).
    if (m.from === clientId && store.show.lists.length) { emit('saved'); return; }
    store.show = upgradeShow(m.show);
    if (!store.show.lists.some((l) => l.id === store.list)) store.list = store.show.lists[0]?.id ?? '';
    for (const id of [...store.selection]) if (!cueById(store.show, id)) store.selection.delete(id);
    emit('show');
    emit('list');
    emit('saved');
  });
  onMirror('live', (d) => {
    const m = d as { warnings: [string, string][]; missing: string[]; dirty: boolean; name: string };
    const w = JSON.stringify(m.warnings);
    if (w !== JSON.stringify([...store.warnings.entries()])) { store.warnings = new Map(m.warnings); store.missing = new Set(m.missing); emit('warnings'); }
    if (store.dirty !== m.dirty) { store.dirty = m.dirty; emit('saved'); }
  });
  onMirror('media', (d) => {
    const m = d as { path: string; info: { channels: number; duration: number; sampleRate: number; peaks: number[] } };
    store.media.set(m.path, { ...m.info, peaks: Float32Array.from(m.info.peaks) });
    emit('media');
  });
}

/** In the app's window: a browser copy changed the show. One undo step, like any other edit. */
export function applyRemoteShow(show: Show): void {
  undoStack.push(JSON.stringify(store.show));
  redoStack.length = 0;
  store.show = upgradeShow(show);
  for (const id of [...store.selection]) if (!cueById(store.show, id)) store.selection.delete(id);
  if (!store.show.lists.some((l) => l.id === store.list)) store.list = store.show.lists[0].id;
  setDirty(true);
  check();
  emit('show');
  emit('list');
  for (const l of store.show.lists) for (const c of walk(l.cues)) if (c.type === 'audio' && c.file && !store.media.has(absPath(c.file))) void loadMedia(c);
}
/** Group several edit() calls into one undo step. */
export function batch(fn: () => void): void {
  undoStack.push(JSON.stringify(store.show));
  redoStack.length = 0;
  quiet = true;
  try { fn(); } finally { quiet = false; }
}
function restore(json: string): void {
  store.show = JSON.parse(json) as Show;
  if (!store.show.lists.some((l) => l.id === store.list)) store.list = store.show.lists[0].id;
  for (const id of [...store.selection]) if (!cueById(store.show, id)) store.selection.delete(id);
  setDirty(true);
  check();
  emit('show');
  emit('select');
  if (WEB) sendShow();
}
export function undo(): void {
  const s = undoStack.pop();
  if (!s) return;
  redoStack.push(JSON.stringify(store.show));
  restore(s);
}
export function redo(): void {
  const s = redoStack.pop();
  if (!s) return;
  undoStack.push(JSON.stringify(store.show));
  restore(s);
}

function setDirty(d: boolean): void {
  if (store.dirty === d) return;
  store.dirty = d;
  window.ap.setDirty(d);
  title();
  emit('saved');
}
function title(): void {
  window.ap.setTitle(`${store.name}${store.dirty ? ' (edited)' : ''} · SFX Player`);
}

// ---- selection --------------------------------------------------------------------------------------------
export function select(ids: string[], focus = ids[ids.length - 1] ?? ''): void {
  store.selection = new Set(ids);
  store.focus = focus;
  emit('select');
}
export function setList(id: string): void {
  store.list = id;
  store.selection.clear();
  store.focus = '';
  emit('list');
  emit('select');
}
export function setMode(m: typeof store.mode): void {
  store.mode = m;
  emit('mode');
}

// ---- cues -------------------------------------------------------------------------------------------------
/** Visible order of a list (groups expanded), for numbering and arrow keys. */
export function flat(list: CueList, all = false): { cue: Cue; depth: number }[] {
  const out: { cue: Cue; depth: number }[] = [];
  const go = (arr: Cue[], d: number) => {
    for (const c of arr) {
      out.push({ cue: c, depth: d });
      if (c.children && (all || !c.collapsed)) go(c.children, d + 1);
    }
  };
  go(list.cues, 0);
  return out;
}

function numberTaken(n: string): boolean {
  for (const l of store.show.lists) for (const c of walk(l.cues)) if (c.number === n) return true;
  return false;
}

/** Next free number for a cue going in after `after`, filling gaps (between 2 and 3 gives 2.5). */
function autoNumber(list: CueList, after: Cue | null): string {
  const inc = store.show.settings.autoNumber;
  if (!inc) return '';
  const order = flat(list, true).map((f) => f.cue);
  const i = after ? order.indexOf(after) : -1;
  let prev = 0;
  for (let k = i; k >= 0; k--) {
    const n = Number(order[k].number);
    if (order[k].number && Number.isFinite(n)) { prev = n; break; }
  }
  let next = Infinity;
  for (let k = i + 1; k < order.length; k++) {
    const n = Number(order[k].number);
    if (order[k].number && Number.isFinite(n)) { next = n; break; }
  }
  let cand = prev + inc;
  if (cand >= next) cand = (prev + next) / 2;
  for (let tries = 0; tries < 50; tries++) {
    const s = String(Math.round(cand * 1000) / 1000);
    if (!numberTaken(s)) return s;
    // Taken (by a cue in another list or cart): try the next whole step, or a smaller one inside a gap.
    cand += next === Infinity ? inc : inc / 10;
  }
  return '';
}

/** Where new cues go: after the focused cue, else at the end of the active list. */
function insertPoint(): { arr: Cue[]; index: number; after: Cue | null } {
  const list = activeList();
  const f = focused();
  const w = f ? locate(store.show, f.id) : null;
  // After a group, new cues are numbered after its last child.
  if (w && w.list.id === list.id) return { arr: w.siblings, index: w.index + 1, after: [...walk([f!])].pop() ?? f };
  const last = flat(list, true).pop()?.cue ?? null;
  return { arr: list.cues, index: list.cues.length, after: last };
}

/** Add cues of one type. Targeted cues target the selected cue(s), one new cue per selected cue. */
export function addCue(type: CueType, init: Partial<Cue>[] = [{}]): Cue[] {
  const made: Cue[] = [];
  const targets = TARGETED.includes(type) ? selected() : [];
  const inits = targets.length && init.length === 1 && !init[0].target ? targets.map((t) => ({ ...init[0], target: t.id })) : init;
  const list = activeList();
  if (list.kind === 'cart' && type === 'group') return [];
  edit((s) => {
    let { arr, index, after } = insertPoint();
    for (const extra of inits) {
      const c = Object.assign(newCue(type, s.settings), extra);
      if ((type === 'audio' || type === 'timecode') && !c.patch) c.patch = s.patches[0]?.id ?? '';
      if (type === 'fade' && c.target) initFade(c);
      c.number = autoNumber(activeList(), after);
      if (list.kind === 'cart') {
        // Carts have no sequences; each new cue takes the next free button.
        c.continueMode = 'none';
        if (c.cell === undefined) c.cell = freeCell(list, made);
        if (c.cell < 0) break;
        list.cues.push(c);
      } else arr.splice(index++, 0, c);
      after = c;
      made.push(c);
    }
  });
  if (made.length) select(made.map((c) => c.id));
  for (const c of made) if (c.file) void loadMedia(c);
  return made;
}

/** First empty button in a cart (-1 if it's full). */
export function freeCell(list: CueList, also: Cue[] = []): number {
  const used = new Set([...list.cues, ...also].map((c) => c.cell));
  const n = (list.rows ?? 4) * (list.cols ?? 4);
  for (let i = 0; i < n; i++) if (!used.has(i)) return i;
  return -1;
}

/**
 * A fade given a (new) target takes the target's channel levels to start from, as those belong to one target. Its
 * main level, and whether that fades, are kept: a fade-out stays a fade-out whichever cue it targets.
 */
export function initFade(c: Cue): void {
  const t = cueById(store.show, c.target);
  if (!t || !c.fade) return;
  const src = t.levels ?? defaultLevels(2, 2);
  const main = c.fade.levels.main;
  const mainFades = !!c.fade.active.main;
  c.fade.levels = { ...JSON.parse(JSON.stringify(src)), main };
  c.fade.active = mainFades ? { main: true } : {};
}

export function deleteSelected(): void {
  const ids = new Set(store.selection);
  if (!ids.size) return;
  edit(() => {
    for (const id of ids) {
      const w = locate(store.show, id);
      if (w) w.siblings.splice(w.index, 1);
    }
  });
  select([]);
}

/** Put the selected cues in a new group at the first one's place. */
export function groupSelected(): void {
  const cues = selected();
  edit((s) => {
    const g = newCue('group', s.settings);
    const first = cues[0] ? locate(s, cues[0].id) : null;
    const arr = first ? first.siblings : activeList().cues;
    const at = first ? first.index : arr.length;
    for (const c of cues) {
      const w = locate(s, c.id);
      if (w) w.siblings.splice(w.index, 1);
    }
    g.children = cues;
    arr.splice(Math.min(at, arr.length), 0, g);
    const order = flat(activeList(), true).map((f) => f.cue);
    g.number = autoNumber(activeList(), order[order.indexOf(g) - 1] ?? null);
    store.focus = g.id;
  });
  select([store.focus]);
}

export function moveSelected(dir: -1 | 1): void {
  const cues = selected();
  if (!cues.length) return;
  edit((s) => {
    const ordered = dir > 0 ? [...cues].reverse() : cues;
    for (const c of ordered) {
      const w = locate(s, c.id);
      if (!w) continue;
      const j = w.index + dir;
      if (j < 0 || j >= w.siblings.length) continue;
      [w.siblings[w.index], w.siblings[j]] = [w.siblings[j], w.siblings[w.index]];
    }
  });
}

/** Move cues by drag and drop: before `beforeId` (or into a group, or to the end of the list). */
export function moveCues(ids: string[], dest: { before?: string; into?: string }): void {
  edit((s) => {
    const moving: Cue[] = [];
    for (const id of ids) {
      const w = locate(s, id);
      if (w) moving.push(...w.siblings.splice(w.index, 1));
    }
    // Never drop a group into itself.
    const inside = (id: string) => moving.some((m) => [...walk(m.children ?? [])].some((k) => k.id === id) || m.id === id);
    if (dest.into && !inside(dest.into)) {
      const g = cueById(s, dest.into);
      if (g?.children) { g.children.push(...moving); return; }
    }
    if (dest.before && !inside(dest.before)) {
      const w = locate(s, dest.before);
      if (w) { w.siblings.splice(w.index, 0, ...moving); return; }
    }
    activeList().cues.push(...moving);
  });
}

function cloneWithNewIds(c: Cue): Cue {
  const n = JSON.parse(JSON.stringify(c)) as Cue;
  for (const k of walk([n])) { k.id = uid(); k.number = ''; }
  return n;
}
export function copySelected(): void {
  store.clip = selected().map((c) => JSON.parse(JSON.stringify(c)));
}
export function paste(): void {
  if (!store.clip.length) return;
  const made: Cue[] = [];
  edit(() => {
    let { arr, index, after } = insertPoint();
    for (const c of store.clip) {
      const n = cloneWithNewIds(c);
      n.number = autoNumber(activeList(), after);
      arr.splice(index++, 0, n);
      after = n;
      made.push(n);
    }
  });
  select(made.map((c) => c.id));
}

export function cueOf(id: string): Cue | null {
  return cueById(store.show, id);
}
/** Change one cue's fields. */
export function setCue(id: string, patch: Partial<Cue> | ((c: Cue) => void)): void {
  edit((s) => {
    const c = cueById(s, id);
    if (!c) return;
    if (typeof patch === 'function') patch(c);
    else Object.assign(c, patch);
  });
}
/** Change the same fields on every selected cue. */
export function setSelected(fn: (c: Cue) => void): void {
  const ids = [...store.selection];
  edit((s) => { for (const id of ids) { const c = cueById(s, id); if (c) fn(c); } });
}

export function findByNumber(n: string): Cue | null {
  for (const l of store.show.lists) for (const c of walk(l.cues)) if (c.number === n) return c;
  return null;
}
export function numberFree(n: string, except: string): boolean {
  for (const l of store.show.lists) for (const c of walk(l.cues)) if (c.number === n && c.id !== except) return false;
  return true;
}

// ---- media ------------------------------------------------------------------------------------------------
/** Absolute path of a cue's file (show files are stored relative to the show folder). */
export function absPath(file: string): string {
  if (!file) return '';
  if (/^[a-z]:[\\/]|^[\\/]{2}|^\//i.test(file)) return file;
  return store.dir ? `${store.dir}\\${file.replace(/\//g, '\\')}` : file;
}

/** Set by the engine: decodes a cue's file and reports its info. */
export let mediaLoader: (c: Cue) => Promise<MediaInfo | null> = async () => null;
export function setMediaLoader(fn: typeof mediaLoader): void {
  mediaLoader = fn;
}
export async function loadMedia(c: Cue): Promise<void> {
  if (!c.file || WEB) return; // a browser copy gets media info from the app
  const info = await mediaLoader(c);
  if (!info) return;
  store.media.set(absPath(c.file), info);
  // First load: route each file channel to the patch's outputs.
  const cur = cueById(store.show, c.id);
  if (cur?.levels && cur.levels.inputs.length !== info.channels) {
    const outs = store.show.patches.find((p) => p.id === cur.patch)?.outputs ?? 2;
    edit((s) => {
      const k = cueById(s, c.id)!;
      const keep = k.levels!;
      k.levels = defaultLevels(info.channels, outs);
      k.levels.main = keep.main;
      k.trim = { main: k.trim?.main ?? 0, outputs: Array(outs).fill(0) };
    }, { undo: false });
  }
  emit('media');
  check();
}
export const mediaOf = (c: Cue): MediaInfo | undefined => (c.file ? store.media.get(absPath(c.file)) : undefined);

/** Length of an audio cue's action in seconds (Infinity when looping forever). */
export function audioDuration(c: Cue): number {
  const m = mediaOf(c);
  if (!m) return 0;
  const end = c.end ?? m.duration;
  const seg = Math.max(0, end - (c.start ?? 0));
  if (c.loop) return Infinity;
  return (seg * (c.playCount ?? 1)) / (c.rate || 1);
}

// ---- warnings ---------------------------------------------------------------------------------------------
let deviceOk: (patchId: string) => boolean = () => true;
export function setDeviceCheck(fn: typeof deviceOk): void {
  deviceOk = fn;
}
export function check(): void {
  if (WEB) { emit('warnings'); return; } // a browser copy shows the app's problems
  const w = new Map<string, string>();
  const s = store.show;
  for (const l of s.lists) {
    for (const c of walk(l.cues)) {
      if (c.type === 'audio') {
        const p = s.patches.find((x) => x.id === c.patch);
        if (!c.file) w.set(c.id, 'No audio file');
        else if (store.missing.has(absPath(c.file))) w.set(c.id, 'Audio file is missing');
        else if (!p) w.set(c.id, 'No output patch');
        else if (!deviceOk(p.id)) w.set(c.id, `${p.name}: its output device isn't connected`);
      }
      if (TARGETED.includes(c.type)) {
        const t = c.target ? cueById(s, c.target) : null;
        if (!t) w.set(c.id, 'No target cue');
        else if (c.type === 'fade' && t.type !== 'audio' && t.type !== 'group') w.set(c.id, 'A fade can only target an audio or group cue');
        else if (c.type === 'fade' && !c.fade?.stopWhenDone && !Object.values(c.fade?.active ?? {}).some(Boolean) && (c.fade?.rate === undefined || c.fade?.rate === null)) w.set(c.id, 'Nothing set to fade: pick the levels in its Fade tab, or turn on Stop the target when done');
      }
      if (c.type === 'group' && c.mode === 'playlist' && c.playlist?.crossfade) {
        const short = (c.children ?? []).find((k) => k.type === 'audio' && audioDuration(k) > 0 && audioDuration(k) < c.playlist!.crossfadeTime);
        if (short) w.set(c.id, `${cueLabel(short, s)} is shorter than the crossfade`);
      }
    }
  }
  store.warnings = w;
  emit('warnings');
}

export async function checkFiles(): Promise<void> {
  if (WEB) return;
  const files = new Set<string>();
  for (const l of store.show.lists) for (const c of walk(l.cues)) if (c.file) files.add(absPath(c.file));
  const list = [...files];
  const ok = await window.ap.exists(list);
  store.missing = new Set(list.filter((_, i) => !ok[i]));
  check();
}

// ---- open / save ------------------------------------------------------------------------------------------
async function loadAll(): Promise<void> {
  await checkFiles();
  for (const l of store.show.lists) for (const c of walk(l.cues)) if (c.type === 'audio' && c.file && !store.missing.has(absPath(c.file))) void loadMedia(c);
}

export async function newShowFile(): Promise<void> {
  if (WEB) { log('New shows are made on the show PC', true); return; }
  if (!(await okToDiscard())) return;
  store.show = newShow();
  store.dir = null;
  store.name = 'Untitled show';
  store.media.clear();
  afterLoad();
}

export async function openShow(): Promise<void> {
  if (WEB) { log('Shows are opened on the show PC', true); return; }
  if (!(await okToDiscard())) return;
  const r = await window.ap.open();
  if (!r) return;
  let s: Show;
  try {
    s = JSON.parse(r.json) as Show;
    if (s.app !== 'audio-player' || !Array.isArray(s.lists)) throw new Error('not a show');
  } catch {
    await window.ap.confirm("That file isn't an SFX Player show", 'Choose the show.json inside a show folder.', ['OK']);
    return;
  }
  store.show = upgradeShow(s);
  store.dir = r.dir;
  store.name = r.dir.split(/[\\/]/).pop() || 'Show';
  store.media.clear();
  afterLoad();
}

/** Treat the show built so far as freshly opened, unsaved and with nothing to undo (for the demo show). */
export function showLoaded(name: string): void {
  store.name = name;
  store.dir = null;
  afterLoad();
}

function afterLoad(): void {
  undoStack.length = 0;
  redoStack.length = 0;
  store.list = store.show.lists[0].id;
  store.selection.clear();
  store.focus = '';
  store.dirty = true;
  setDirty(false);
  emit('show');
  emit('list');
  emit('select');
  void loadAll();
}

async function okToDiscard(): Promise<boolean> {
  if (!store.dirty) return true;
  const r = await window.ap.confirm('Save changes to this show first?', '', ['Save', "Don't save", 'Cancel']);
  if (r === 2) return false;
  if (r === 0) return save();
  return true;
}

let saving = false;
/** Save; the first save makes the show folder and copies the audio into it. */
export async function save(as = false): Promise<boolean> {
  if (WEB) { send(['save']); return true; }
  if (saving) return false;
  saving = true;
  try {
    let dir = store.dir;
    if (!dir || as) {
      dir = await window.ap.saveAs(store.name);
      if (!dir) return false;
    }
    // Copy any media from outside the show folder in, and store paths relative to it.
    const s = store.show;
    for (const l of s.lists) {
      for (const c of walk(l.cues)) {
        if (!c.file) continue;
        const abs = absPath(c.file);
        const inside = dir && abs.toLowerCase().startsWith(dir.toLowerCase() + '\\');
        if (inside && store.dir === dir) { c.file = abs.slice(dir.length + 1).replace(/\\/g, '/'); continue; }
        if (store.missing.has(abs)) continue;
        try {
          const rel = await window.ap.importMedia(dir, abs);
          const info = store.media.get(abs);
          c.file = rel;
          if (info) store.media.set(`${dir}\\${rel.replace(/\//g, '\\')}`, info);
        } catch (e) {
          log(`Couldn't copy ${abs} into the show folder: ${String(e)}`, true);
        }
      }
    }
    await window.ap.writeShow(dir, JSON.stringify(s, null, 1), s.settings.backups);
    store.dir = dir;
    store.name = dir.split(/[\\/]/).pop() || 'Show';
    setDirty(false);
    title();
    log('Saved');
    return true;
  } catch (e) {
    log(`Save failed: ${String(e)}`, true);
    await window.ap.confirm("The show couldn't be saved", String(e), ['OK']);
    return false;
  } finally {
    saving = false;
  }
}

/** Autosave every 30 s once the show has a folder. */
setInterval(() => {
  if (!WEB && store.dirty && store.dir && store.show.settings.autosave) void save();
}, 30_000);

window.ap.onSaveAndClose(async () => {
  if (await save()) window.ap.closeNow();
});

export function addList(kind: 'list' | 'cart' = 'list'): void {
  const id = uid();
  edit((s) => s.lists.push(kind === 'cart'
    ? { id, name: `Cart ${s.lists.filter((l) => l.kind === 'cart').length + 1}`, cues: [], kind: 'cart', rows: 4, cols: 4 }
    : { id, name: `Cue list ${s.lists.filter((l) => l.kind !== 'cart').length + 1}`, cues: [], kind: 'list' }));
  setList(id);
}

/** Resize a cart; refused if cues would fall off the grid. */
export function resizeCart(id: string, rows: number, cols: number): string {
  const l = store.show.lists.find((x) => x.id === id);
  if (!l) return '';
  rows = Math.max(1, Math.min(15, Math.round(rows)));
  cols = Math.max(1, Math.min(15, Math.round(cols)));
  const oldCols = l.cols ?? 4;
  const cells = l.cues.map((c) => ({ c, r: Math.floor((c.cell ?? 0) / oldCols), k: (c.cell ?? 0) % oldCols }));
  const out = cells.filter((x) => x.r >= rows || x.k >= cols);
  if (out.length) return `${out.length} cue${out.length === 1 ? ' is' : 's are'} outside a ${rows} × ${cols} grid. Move ${out.length === 1 ? 'it' : 'them'} first.`;
  edit((s) => {
    const x = s.lists.find((k) => k.id === id)!;
    x.rows = rows;
    x.cols = cols;
    for (const { c, r, k } of cells) { const cc = cueById(s, c.id); if (cc) cc.cell = r * cols + k; }
  });
  return '';
}

/** Move a cart cue to another button (swapping with what's there). */
export function moveToCell(id: string, cell: number): void {
  edit((s) => {
    const l = s.lists.find((x) => x.id === store.list);
    const c = l?.cues.find((x) => x.id === id);
    if (!l || !c) return;
    const other = l.cues.find((x) => x.cell === cell);
    if (other) other.cell = c.cell;
    c.cell = cell;
  });
}

// ---- tools ------------------------------------------------------------------------------------------------
/** Number the selected cues from `start`, counting up by `inc`, skipping numbers used by other cues. */
export function renumber(start: number, inc: number, prefix: string, suffix: string): void {
  const ids = new Set(store.selection);
  const order = flat(activeList(), true).map((f) => f.cue).filter((c) => ids.has(c.id));
  edit((s) => {
    const taken = new Set<string>();
    for (const l of s.lists) for (const c of walk(l.cues)) if (!ids.has(c.id) && c.number) taken.add(c.number);
    let n = start;
    for (const c of order) {
      let num = '';
      for (let i = 0; i < 1000; i++) {
        num = `${prefix}${Math.round(n * 1000) / 1000}${suffix}`;
        n += inc;
        if (!taken.has(num)) break;
      }
      const cc = cueById(s, c.id);
      if (cc) cc.number = num;
      taken.add(num);
    }
  });
}

/** Property groups that Paste cue properties can copy. */
export const PASTE_GROUPS: { id: string; label: string; types?: CueType[]; keys: (keyof Cue)[] }[] = [
  { id: 'levels', label: 'Audio levels', types: ['audio'], keys: ['levels'] },
  { id: 'trim', label: 'Trim', types: ['audio'], keys: ['trim'] },
  { id: 'time', label: 'Start, end, loops and rate', types: ['audio'], keys: ['start', 'end', 'playCount', 'loop', 'rate', 'slices', 'sliceCounts'] },
  { id: 'fades', label: 'Built-in fade in and out', types: ['audio'], keys: ['fadeIn', 'fadeOut'] },
  { id: 'patch', label: 'Output patch', types: ['audio'], keys: ['patch'] },
  { id: 'fade', label: 'Fade levels and curve', types: ['fade'], keys: ['fade', 'duration'] },
  { id: 'timing', label: 'Pre-wait, post-wait and continue', keys: ['preWait', 'postWait', 'continueMode'] },
  { id: 'triggers', label: 'Triggers (fade others, duck, second trigger)', keys: ['fadeOthers', 'duck', 'second', 'secondOnRelease'] },
  { id: 'color', label: 'Colour', keys: ['color'] },
  { id: 'armed', label: 'Armed', keys: ['armed'] },
  { id: 'notes', label: 'Notes', keys: ['notes'] },
];
/** Copy chosen property groups from the copied cue onto the selected cues. */
export function pasteProperties(groups: string[]): number {
  const src = store.clip[0];
  if (!src) return 0;
  let n = 0;
  setSelected((c) => {
    if (c.id === src.id) return;
    for (const g of PASTE_GROUPS) {
      if (!groups.includes(g.id)) continue;
      if (g.types && (!g.types.includes(c.type) || !g.types.includes(src.type))) continue;
      for (const k of g.keys) (c as unknown as Record<string, unknown>)[k] = JSON.parse(JSON.stringify(src[k] ?? null)) ?? undefined;
    }
    n++;
  });
  return n;
}

/** This cue's settings become the defaults for new cues of its type. */
export function setTemplate(c: Cue): void {
  edit((s) => { s.settings.templates = { ...s.settings.templates, [c.type]: templateOf(c) }; });
  log(`New ${c.type} cues now start with the settings of ${cueLabel(c, store.show)}`);
}
export function clearTemplate(type: CueType): void {
  edit((s) => { const t = { ...s.settings.templates }; delete t[type]; s.settings.templates = t; });
}

/** Cues in the active list matching a search (number, name, file, notes). */
export function search(q: string): Cue[] {
  const t = q.trim().toLowerCase();
  if (!t) return [];
  return flat(activeList(), true).map((f) => f.cue).filter((c) =>
    [c.number, c.name, c.file ?? '', c.notes].some((x) => x.toLowerCase().includes(t)) || cueLabel(c, store.show).toLowerCase().includes(t));
}

/** Look for missing audio files (by name) in a folder and its subfolders; returns how many were found. */
export async function relinkMissing(): Promise<{ found: number; missing: number } | null> {
  if (WEB) { log('Find missing audio on the show PC', true); return null; }
  const dir = await window.ap.pickFolder();
  if (!dir) return null;
  const want = [...store.missing];
  const names = [...new Set(want.map((p) => p.split(/[\\/]/).pop()!))];
  const hits = await window.ap.findFiles(dir, names);
  let found = 0;
  edit((s) => {
    for (const l of s.lists) for (const c of walk(l.cues)) {
      if (!c.file || !store.missing.has(absPath(c.file))) continue;
      const hit = hits[c.file.split(/[\\/]/).pop()!];
      if (hit) { c.file = hit; found++; }
    }
  });
  await checkFiles();
  for (const l of store.show.lists) for (const c of walk(l.cues)) if (c.type === 'audio' && c.file && !store.missing.has(absPath(c.file)) && !store.media.has(absPath(c.file))) void loadMedia(c);
  return { found, missing: store.missing.size };
}
export function deleteList(id: string): void {
  if (store.show.lists.length < 2) return;
  edit((s) => { s.lists = s.lists.filter((l) => l.id !== id); });
  if (store.list === id) setList(store.show.lists[0].id);
}
title();
