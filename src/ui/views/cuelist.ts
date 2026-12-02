// The masthead (GO, standby cue, notes, new-cue toolbar) and the cue list.
import { COLORS, cueById, cueLabel, displayName, fmtTime, parseTime, TYPE_LABEL, type Cue, type CueList, type CueType } from '../../shared/types';
import { actionElapsed, alwaysAudition, anyPaused, clearLoadTime, fadeOf, go, goLockedUntil, loadedTime, loadToTime, pauseAll, panic, playhead, playlistSkip, preview, release, resumeAll, runElapsed, runs, sequenceLength, setPlayhead, start, stopCue, togglePause, type Run } from '../engine/player';
import { everyFrame, h, icon, menu } from '@neriftafu/app-core/ui/kit';
import { activeList, addCue, audioDuration, copySelected, cueOf, deleteSelected, edit, emit, flat, groupSelected, mediaOf, moveCues, moveToCell, numberFree, on, search, select, selected, setCue, setSelected, setTemplate, store } from '../store';

export const TYPE_ICON: Record<CueType, string> = {
  audio: 'waveform', fade: 'fadeCurve', group: 'layers', start: 'play', stop: 'stop', pause: 'pause', load: 'download', reset: 'refresh', goto: 'cue', devamp: 'devamp', wait: 'ellipsis', memo: 'doc', timecode: 'clock',
};
// No Wait cue: every cue's pre-wait and post-wait do that job. The toolbar shows the common types; the rest are under More.
const NEW_TYPES: CueType[] = ['audio', 'fade', 'group', 'start', 'stop', 'memo'];
const MORE_TYPES: CueType[] = ['pause', 'load', 'reset', 'goto', 'devamp', 'timecode'];
const isCart = (l: CueList = activeList()) => l.kind === 'cart';

/** Ask for files and make an audio cue for each (into a cart button if one is given). */
export async function addAudio(cell?: number): Promise<void> {
  const files = await window.ap.pickFiles();
  if (files.length) addCue('audio', files.map((file, i) => (cell !== undefined && i === 0 ? { file, cell } : { file })));
}
export function newCueOfType(t: CueType): void {
  if (t === 'audio') void addAudio();
  else if (t === 'group' && isCart()) return;
  else if (t === 'group' && store.selection.size) groupSelected();
  else addCue(t);
}

// ---- load to time and find bars ---------------------------------------------------------------------------
const loadBar = h('div.tool-bar.load-bar');
const findBar = h('div.tool-bar.find-bar');
let found: string[] = [];
let foundAt = -1;
loadBar.hidden = true;
findBar.hidden = true;

/** Show or hide Load to time (Ctrl+T): start the standby cue (and its sequence) partway through. */
export function toggleLoadToTime(): void {
  loadBar.hidden = !loadBar.hidden;
  if (!loadBar.hidden) { renderLoadBar(); loadBar.querySelector<HTMLInputElement>('input.s-field')?.focus(); }
}
function renderLoadBar(): void {
  const list = activeList();
  const c = cueById(store.show, playhead(list));
  if (!c || isCart(list)) { loadBar.replaceChildren(h('span.caption', 'Put the playhead on a cue to load it to a time.'), closeBtn(() => (loadBar.hidden = true))); return; }
  const max = sequenceLength(c);
  const fin = Number.isFinite(max) && max > 0;
  const cur = loadedTime(c) ?? 0;
  const slider = h('input.load-slider', { type: 'range', min: '0', max: String(fin ? max : 600), step: '0.01', value: String(cur), title: 'Drag to pick the time' }) as HTMLInputElement;
  const field = h('input.s-field.mono.right', { value: fmtTime(cur), style: 'width:96px', title: 'Type a time: seconds, m:ss or h:mm:ss. A minus counts back from the end.' }) as HTMLInputElement;
  const apply = (t: number) => { loadToTime(c, t); field.value = fmtTime(t); slider.value = String(t); };
  slider.addEventListener('input', () => { field.value = fmtTime(Number(slider.value)); });
  slider.addEventListener('change', () => apply(Number(slider.value)));
  field.addEventListener('keydown', (e) => {
    e.stopPropagation();
    if (e.key === 'Escape') { loadBar.hidden = true; return; }
    if (e.key !== 'Enter') return;
    const neg = field.value.trim().startsWith('-');
    const t = parseTime(field.value.replace(/^-/, ''));
    if (t === undefined) return;
    apply(neg && fin ? Math.max(0, max - t) : t);
  });
  const clear = h('button.btn.sm', { type: 'button', title: 'Start from the beginning again' }, 'Clear') as HTMLButtonElement;
  clear.addEventListener('click', () => { clearLoadTime(c); renderLoadBar(); });
  loadBar.replaceChildren(
    h('span.tb-label', { title: 'The next GO starts the standby cue, and its whole sequence, this far in. For rehearsing from the middle.' }, icon('clock'), 'Load to time'),
    h('span.caption', cueLabel(c, store.show)), slider, field,
    h('span.caption', fin ? `of ${fmtTime(max)}` : ''), clear, closeBtn(() => (loadBar.hidden = true)));
}

/** Show or hide Find (Ctrl+F): search the list by number, name, file or notes. */
export function toggleFind(): void {
  findBar.hidden = !findBar.hidden;
  if (findBar.hidden) { found = []; emit('show'); return; }
  renderFindBar();
  findBar.querySelector<HTMLInputElement>('input')?.focus();
}
export function findNext(dir: 1 | -1 = 1): void {
  if (!found.length) return;
  foundAt = (foundAt + dir + found.length) % found.length;
  select([found[foundAt]]);
  renderFindCount();
}
const findCount = h('span.caption.find-count');
function renderFindCount(): void {
  findCount.textContent = found.length ? `${foundAt + 1} of ${found.length}` : 'No matches';
}
function renderFindBar(): void {
  const q = h('input.s-field', { placeholder: 'Number, name, file or notes', style: 'width:260px', spellcheck: 'false' }) as HTMLInputElement;
  q.addEventListener('input', () => {
    found = search(q.value).map((c) => c.id);
    foundAt = -1;
    emit('show');
    if (found.length) findNext(1); else renderFindCount();
  });
  q.addEventListener('keydown', (e) => {
    e.stopPropagation();
    if (e.key === 'Enter') findNext(e.shiftKey ? -1 : 1);
    if (e.key === 'Escape') toggleFind();
  });
  const prev = h('button.btn.sm', { type: 'button', title: 'Previous match (Shift+Enter)' }, icon('chevronUpDown')) as HTMLButtonElement;
  prev.addEventListener('click', () => findNext(-1));
  const next = h('button.btn.sm', { type: 'button', title: 'Next match (Enter)' }, 'Next') as HTMLButtonElement;
  next.addEventListener('click', () => findNext(1));
  const all = h('button.btn.sm', { type: 'button', title: 'Select every match' }, 'Select all') as HTMLButtonElement;
  all.addEventListener('click', () => found.length && select(found));
  findBar.replaceChildren(h('span.tb-label', icon('search'), 'Find'), q, findCount, prev, next, all, closeBtn(toggleFind));
  findCount.textContent = '';
}
function closeBtn(fn: () => void): HTMLElement {
  const b = h('button.btn.icon-btn.plain', { type: 'button', title: 'Close (Esc)' }, icon('x')) as HTMLButtonElement;
  b.addEventListener('click', fn);
  return b;
}

// ---- masthead ---------------------------------------------------------------------------------------------
export function masthead(): HTMLElement {
  const goLabel = h('span.go-label', 'GO');
  const goBtn = h('button.go-btn', { type: 'button', title: 'GO (Space)' }, goLabel, h('kbd', 'Space')) as HTMLButtonElement;
  goBtn.addEventListener('click', () => go());
  const num = h('span.sb-num');
  const name = h('span.sb-name');
  const notes = h('div.sb-notes');
  const loaded = h('span.badge.sb-loaded', { title: 'GO starts this far in (Load to time)' });
  const cartTitle = h('div.cart-title');
  const pauseLabel = h('span', 'Pause all');
  const pauseKey = h('kbd', '[');
  const pauseBtn = h('button.btn.lg', { type: 'button', title: 'Pause all ([)' }, icon('pause'), pauseLabel, pauseKey) as HTMLButtonElement;
  pauseBtn.addEventListener('click', () => (anyPaused() ? resumeAll() : pauseAll()));
  const panicBtn = h('button.btn.lg.danger', { type: 'button', title: 'Panic: fade everything out (Esc, twice to stop at once)' }, icon('stop'), h('span', 'Panic'), h('kbd', 'Esc')) as HTMLButtonElement;
  panicBtn.addEventListener('click', () => panic());

  const tools = h('div.cue-tools');
  for (const t of NEW_TYPES) {
    const b = h('button.tool', { type: 'button', title: `New ${TYPE_LABEL[t].toLowerCase()} cue` }, icon(TYPE_ICON[t]), h('span', TYPE_LABEL[t])) as HTMLButtonElement;
    b.addEventListener('click', () => newCueOfType(t));
    tools.append(b);
  }
  const more = h('button.tool', { type: 'button', title: 'More cue types' }, icon('ellipsis'), h('span', 'More'), icon('chevronDown')) as HTMLButtonElement;
  more.addEventListener('click', () => menu(more, MORE_TYPES.map((t) => ({ label: TYPE_LABEL[t], icon: TYPE_ICON[t], onClick: () => newCueOfType(t) }))));
  tools.append(more);

  const render = () => {
    const list = activeList();
    const cart = isCart(list);
    goBtn.hidden = cart;
    cartTitle.hidden = !cart;
    cartTitle.replaceChildren(h('strong', list.name), h('span.caption', store.mode === 'edit' ? 'Click ▶ on a button to play it, or select it and press Space. In Show mode a click plays it.' : 'Click a button to play it.'));
    goBtn.classList.toggle('audition', alwaysAudition);
    goLabel.textContent = alwaysAudition ? 'AUDITION' : 'GO';
    goBtn.title = alwaysAudition ? 'Audition GO: plays the standby cue through the audition output (Space)' : 'GO: plays the standby cue (Space). Alt+Space auditions it.';
    const c = cart ? null : cueById(store.show, playhead(list));
    const lt = c ? loadedTime(c) : undefined;
    loaded.hidden = lt === undefined;
    loaded.textContent = lt !== undefined ? `from ${fmtTime(lt)}` : '';
    if (!loadBar.hidden) renderLoadBar();
    num.textContent = c?.number ?? '';
    num.hidden = !c?.number;
    name.textContent = cart ? '' : c ? displayName(c, store.show) : 'End of list';
    name.classList.toggle('tertiary', !c);
    notes.textContent = c?.notes ?? '';
    notes.hidden = !c?.notes;
    goBtn.disabled = !c;
    const p = anyPaused();
    pauseLabel.textContent = p ? 'Resume all' : 'Pause all';
    pauseKey.textContent = p ? ']' : '[';
    pauseBtn.replaceChild(icon(p ? 'play' : 'pause'), pauseBtn.firstChild!);
    pauseBtn.title = p ? 'Resume all (])' : 'Pause all ([)';
    tools.hidden = store.mode !== 'edit';
  };
  on('show', render);
  on('runs', render);
  on('list', render);
  on('mode', render);
  // Double-GO protection: a red border while GO is locked.
  setInterval(() => goBtn.classList.toggle('locked', performance.now() < goLockedUntil()), 100);
  render();
  return h('div.masthead',
    h('div.mast-row', goBtn, cartTitle, h('div.standby', h('div.sb-line', num, name, loaded), notes), h('div.mast-actions', pauseBtn, panicBtn)),
    tools, loadBar, findBar);
}

// ---- cue list ---------------------------------------------------------------------------------------------
interface RowRefs { row: HTMLElement; bar: HTMLElement; status: HTMLElement; dur: HTMLElement; pre: HTMLElement; durText: string; preText: string; badge?: HTMLElement }
const rows = new Map<string, RowRefs>();
let anchor = '';

export function cueList(): HTMLElement {
  const body = h('div.cl-body');
  const head = h('div.cl-row.cl-head',
    h('span.c-status'), h('span.c-type'), h('span.c-num', 'Number'), h('span.c-name', 'Name'), h('span.c-target', 'Target'),
    h('span.c-time.c-pre', 'Pre-wait'), h('span.c-time.c-dur', 'Duration'), h('span.c-time.c-post', 'Post-wait'), h('span.c-cont'));
  const wrap = h('div.cuelist', head, body);

  const render = () => {
    const list = activeList();
    rows.clear();
    body.replaceChildren();
    head.hidden = isCart(list);
    wrap.classList.toggle('is-cart', isCart(list));
    if (isCart(list)) { body.append(cartGrid(list)); tickRows(true); return; }
    const ph = playhead(list);
    const items = withGroups(list);
    wrap.dataset.size = store.show.settings.rowSize;
    wrap.classList.toggle('show-mode', store.mode === 'show');
    for (const it of items) body.append(row(it.cue, it.depth, it.cue.id === ph, it));
    if (!items.length) body.append(h('div.cl-empty', store.mode === 'edit' ? 'Drop audio files here, or add a cue from the toolbar.' : 'This list is empty.'));
    tickRows(true);
  };
  on('show', render);
  on('list', render);
  on('mode', render);
  on('warnings', render);
  on('media', render);
  on('select', () => {
    for (const [id, r] of rows) r.row.classList.toggle('selected', store.selection.has(id));
    const f = store.focus && rows.get(store.focus);
    if (f) f.row.scrollIntoView({ block: 'nearest' });
  });

  // Files dropped from Explorer become audio cues.
  wrap.addEventListener('dragover', (e) => {
    if (e.dataTransfer?.types.includes('Files') || e.dataTransfer?.types.includes('application/x-cues')) { e.preventDefault(); wrap.classList.add('drop'); }
  });
  wrap.addEventListener('dragleave', (e) => { if (e.target === wrap) wrap.classList.remove('drop'); });
  wrap.addEventListener('drop', (e) => {
    wrap.classList.remove('drop');
    const files = [...(e.dataTransfer?.files ?? [])];
    if (files.length && store.mode === 'edit') {
      e.preventDefault();
      const paths = files.map((f) => window.ap.pathForFile(f)).filter((p) => /\.(wav|aiff?|caf|mp3|aac|m4a|mp4|flac|ogg|opus|webm)$/i.test(p));
      if (paths.length) addCue('audio', paths.map((file) => ({ file })));
    }
  });
  body.addEventListener('mousedown', (e) => { if (e.target === body) select([]); });

  everyFrame(tickRows);
  render();
  return wrap;
}

function continueGlyph(c: Cue): HTMLElement {
  const el = h('span.c-cont');
  if (c.continueMode === 'continue') { el.textContent = '↓'; el.title = 'Auto-continue'; }
  if (c.continueMode === 'follow') { el.textContent = '⤓'; el.title = 'Auto-follow'; }
  return el;
}

function targetText(c: Cue): string {
  if (c.target) {
    const t = cueOf(c.target);
    return t ? [t.number, displayName(t, store.show)].filter(Boolean).join('  ') : '?';
  }
  return ['fade', 'start', 'stop', 'pause', 'load', 'reset', 'goto'].includes(c.type) ? '?' : '';
}

function durationOf(c: Cue): number | null {
  if (c.type === 'audio') return mediaOf(c) ? audioDuration(c) : null;
  if (c.type === 'fade' || c.type === 'wait') return c.duration;
  if (c.type === 'timecode') return c.duration > 0 ? c.duration : Infinity;
  return null;
}

// ---- groups: coloured rails show what's inside each group -------------------------------------------------
/** Each group mode's colour, used for its badge, its rail and the tint of the cues in it. */
export const GROUP_COLOR: Record<string, string> = { timeline: '#30d158', playlist: '#ff9f0a', startFirst: '#4793f1', enter: '#40c8e0' };
const GROUP_LABEL: Record<string, string> = { timeline: 'Timeline', playlist: 'Playlist', startFirst: 'Start first', enter: 'Step through' };
const INDENT = 18;

interface Item {
  cue: Cue;
  depth: number;
  /** Groups this cue is inside, outermost first. */
  groups: Cue[];
  /** Groups whose last visible row this is (their rail ends here). */
  ends: Set<string>;
}

/** The list as rows, knowing which groups each row is in. */
function withGroups(list: CueList): Item[] {
  const out: Item[] = [];
  const go = (arr: Cue[], groups: Cue[]) => {
    for (const c of arr) {
      out.push({ cue: c, depth: groups.length, groups, ends: new Set() });
      if (c.children && !c.collapsed) go(c.children, [...groups, c]);
    }
  };
  go(list.cues, []);
  const last = new Map<string, number>();
  out.forEach((it, i) => it.groups.forEach((g) => last.set(g.id, i)));
  for (const [id, i] of last) out[i].ends.add(id);
  return out;
}

function groupRails(it: Item, el: HTMLElement): void {
  const c = it.cue;
  // One rail per group this row is inside; it stops halfway down the group's last row.
  it.groups.forEach((g, i) => {
    const rail = h('span.rail', { style: `left:${i * INDENT + 7}px;background:${GROUP_COLOR[g.mode ?? 'timeline']}` });
    if (it.ends.has(g.id)) rail.classList.add('end');
    el.append(rail);
  });
  // An open group starts its own rail halfway down its row.
  if (c.type === 'group' && !c.collapsed && c.children?.length) {
    el.append(h('span.rail.start', { style: `left:${it.depth * INDENT + 7}px;background:${GROUP_COLOR[c.mode ?? 'timeline']}` }));
  }
}

function row(c: Cue, depth: number, isHead: boolean, it?: Item): HTMLElement {
  const color = COLORS.find((x) => x.value === c.color)?.css;
  const status = h('span.c-status');
  const num = h('span.c-num', c.number);
  const nm = h('span.c-name', { style: `padding-left:${depth * INDENT + (depth ? 6 : 0)}px` });
  if (it) groupRails(it, nm);
  if (c.children) {
    const tw = h('button.twisty', { type: 'button' }, icon(c.collapsed ? 'chevronRight' : 'chevronDown')) as HTMLButtonElement;
    tw.addEventListener('click', (e) => { e.stopPropagation(); edit((s) => { const g = cueById(s, c.id); if (g) g.collapsed = !g.collapsed; }, { undo: false }); });
    nm.append(tw);
  }
  nm.append(h('span.nm', displayName(c, store.show)));
  if (c.type === 'group') {
    const col = GROUP_COLOR[c.mode ?? 'timeline'];
    const n = c.children?.length ?? 0;
    nm.append(h('span.grp-badge', { style: `color:${col};border-color:${col}`, title: `A ${GROUP_LABEL[c.mode ?? 'timeline'].toLowerCase()} group of ${n} cue${n === 1 ? '' : 's'}` },
      `${GROUP_LABEL[c.mode ?? 'timeline']} · ${n}`));
  }
  if (!c.name) nm.classList.add('default');
  // PLAY, PAUSE, NEXT…: what this cue is doing, at the end of its name.
  const badge = h('span.st-badge');
  nm.append(badge);
  const d = durationOf(c);
  const pre = h('span.c-time.c-pre', c.preWait ? fmtTime(c.preWait) : '');
  const dur = h('span.c-time.c-dur', d === null ? '' : fmtTime(d));
  const post = h('span.c-time.c-post', c.continueMode === 'continue' ? fmtTime(c.postWait) : c.continueMode === 'follow' ? h('span.tertiary', d === null ? '' : fmtTime(d)) : '');
  const bar = h('div.c-bar');
  const r = h('div.cl-row', { draggable: store.mode === 'edit' ? 'true' : undefined, dataset: { id: c.id } },
    bar,
    h('span.c-stripe', { style: color ? `background:${color}` : '' }),
    status, h('span.c-type', { title: TYPE_LABEL[c.type] }, icon(TYPE_ICON[c.type])), num, nm,
    h('span.c-target', targetText(c)), pre, dur, post, continueGlyph(c));
  if (c.type === 'group') { r.classList.add('grp', `grp-${c.mode}`); r.style.setProperty('--grp', GROUP_COLOR[c.mode ?? 'timeline']); }
  if (depth && it) { r.classList.add('child'); r.style.setProperty('--grp', GROUP_COLOR[it.groups[it.groups.length - 1].mode ?? 'timeline']); }
  if (isHead) r.classList.add('playhead');
  if (store.selection.has(c.id)) r.classList.add('selected');
  if (found.includes(c.id)) r.classList.add('found');
  if (!c.armed) r.classList.add('disarmed');
  if (c.type === 'memo') r.classList.add('memo');
  if (c.type === 'fade') r.classList.add('fade-row');
  const warn = store.warnings.get(c.id);
  if (warn) { r.classList.add('broken'); r.title = warn; }
  else if (c.type === 'audio' && c.file) nm.title = c.file;
  rows.set(c.id, { row: r, bar, status, dur, pre, durText: dur.textContent ?? '', preText: pre.textContent ?? '', badge });

  r.addEventListener('mousedown', (e) => {
    if ((e.target as HTMLElement).closest('input,.twisty')) return;
    if ((e.target as HTMLElement).closest('.c-status')) {
      setPlayhead(activeList().id, c.id);
      if (!store.show.settings.lockPlayhead) return;
    }
    clickSelect(c.id, e);
  });
  r.addEventListener('dblclick', (e) => {
    if (store.mode !== 'edit') return;
    const t = e.target as HTMLElement;
    if (t.closest('.c-num')) inlineEdit(num, c.number, (v) => {
      if (v && !numberFree(v, c.id)) { emit('show'); return; }
      setCue(c.id, { number: v });
    });
    else if (t.closest('.c-name')) inlineEdit(nm.querySelector('.nm')!, c.name, (v) => setCue(c.id, { name: v }));
  });
  r.addEventListener('contextmenu', (e) => {
    e.preventDefault();
    if (!store.selection.has(c.id)) select([c.id]);
    rowMenu(c, e);
  });
  r.addEventListener('dragstart', (e) => {
    if (!store.selection.has(c.id)) select([c.id]);
    e.dataTransfer!.setData('application/x-cues', JSON.stringify([...store.selection]));
    e.dataTransfer!.effectAllowed = 'move';
  });
  r.addEventListener('dragover', (e) => {
    if (!e.dataTransfer?.types.includes('application/x-cues')) return;
    e.preventDefault();
    const into = c.type === 'group' && e.offsetY > r.offsetHeight * 0.3 && e.offsetY < r.offsetHeight * 0.7;
    r.classList.toggle('drop-into', into);
    r.classList.toggle('drop-before', !into);
  });
  r.addEventListener('dragleave', () => r.classList.remove('drop-into', 'drop-before'));
  r.addEventListener('drop', (e) => {
    const data = e.dataTransfer?.getData('application/x-cues');
    const into = r.classList.contains('drop-into');
    r.classList.remove('drop-into', 'drop-before');
    if (!data) return;
    e.preventDefault();
    e.stopPropagation();
    const ids = (JSON.parse(data) as string[]).filter((id) => id !== c.id);
    if (ids.length) moveCues(ids, into ? { into: c.id } : { before: c.id });
  });
  return r;
}

function clickSelect(id: string, e: MouseEvent): void {
  if (e.shiftKey && anchor) {
    const order = flat(activeList()).map((f) => f.cue.id);
    const a = order.indexOf(anchor);
    const b = order.indexOf(id);
    if (a >= 0 && b >= 0) { select(order.slice(Math.min(a, b), Math.max(a, b) + 1), id); return; }
  }
  if (e.ctrlKey) {
    const s = new Set(store.selection);
    if (s.has(id)) s.delete(id); else s.add(id);
    anchor = id;
    select([...s], id);
    return;
  }
  anchor = id;
  if (e.button === 2 && store.selection.has(id)) return;
  select([id]);
  if (store.show.settings.lockPlayhead && !isCart()) setPlayhead(activeList().id, id);
}

/** Edit a cell in place (number or name). */
export function inlineEdit(el: Element, value: string, done: (v: string) => void): void {
  const f = h('input.field.inline', { value, spellcheck: 'false' }) as HTMLInputElement;
  el.replaceChildren(f);
  f.focus();
  f.select();
  let finished = false;
  const end = (save: boolean) => {
    if (finished) return;
    finished = true;
    if (save && f.value.trim() !== value) done(f.value.trim());
    else emit('show');
  };
  f.addEventListener('keydown', (e) => {
    e.stopPropagation();
    if (e.key === 'Enter') end(true);
    if (e.key === 'Escape') end(false);
  });
  f.addEventListener('blur', () => end(true));
  f.addEventListener('mousedown', (e) => e.stopPropagation());
}

/** Start editing the focused cue's number or name from the keyboard (N / Q). */
export function editFocused(field: 'number' | 'name'): void {
  const r = rows.get(store.focus);
  const c = cueOf(store.focus);
  if (!r || !c) return;
  if (field === 'number') inlineEdit(r.row.querySelector('.c-num')!, c.number, (v) => { if (!v || numberFree(v, c.id)) setCue(c.id, { number: v }); else emit('show'); });
  else inlineEdit(r.row.querySelector('.c-name .nm')!, c.name, (v) => setCue(c.id, { name: v }));
}

function rowMenu(c: Cue, e: MouseEvent): void {
  const sel = selected();
  const editing = store.mode === 'edit';
  const playlist = c.type === 'group' && c.mode === 'playlist' && !!runs.get(c.id);
  menu({ x: e.clientX, y: e.clientY }, [
    { label: 'Preview', icon: 'play', onClick: () => sel.forEach((k) => preview(k)) },
    { label: 'Audition', icon: 'speaker', onClick: () => sel.forEach((k) => preview(k, { audition: true })) },
    ...(isCart() ? [] : [{ label: 'Move playhead here', icon: 'cue', onClick: () => setPlayhead(activeList().id, c.id) }]),
    { label: runs.get(c.id)?.paused ? 'Resume' : 'Pause', icon: 'pause', onClick: () => sel.forEach(togglePause) },
    { label: 'Stop', icon: 'stop', onClick: () => sel.forEach((k) => stopCue(k)) },
    ...(playlist ? [{ label: 'Next in playlist', icon: 'next', onClick: () => playlistSkip(c, 1) }, { label: 'Previous in playlist', icon: 'prev', onClick: () => playlistSkip(c, -1) }] : []),
    null,
    { label: 'Copy', icon: 'copy', onClick: copySelected },
    { label: `Use as default for new ${TYPE_LABEL[c.type].toLowerCase()} cues`, icon: 'star', disabled: !editing, onClick: () => setTemplate(c) },
    { label: 'Group', icon: 'layers', disabled: !editing || isCart(), onClick: groupSelected },
    { label: c.armed ? 'Disarm' : 'Arm', icon: c.armed ? 'disarm' : 'arm', disabled: !editing, onClick: () => setSelected((k) => (k.armed = !c.armed)) },
    null,
    { label: 'Delete', icon: 'trash', destructive: true, disabled: !editing, onClick: deleteSelected },
  ]);
}

// ---- live progress ----------------------------------------------------------------------------------------
/** Bring the rows' times and states up to date: every frame for playing cues, and now and then for the rest. */
let tick = 0;
function tickRows(force = false): void {
  const all = ++tick % 6 === 0 || force;
  const list = activeList();
  const ph = isCart(list) ? '' : playhead(list);
  for (const [id, refs] of rows) {
    const r = runs.get(id);
    if (!r && !all) continue;
    refs.row.classList.toggle('playhead', id === ph);
    refs.row.classList.toggle('auditioning', !!r?.audition);
    setState(refs, r);
    if (refs.badge) {
      const b = !r ? (id === ph ? 'next' : '') : r.paused ? 'paused' : r.state === 'prewait' ? 'wait' : fadeOf(r)?.kind === 'stop' ? 'stopping' : 'playing';
      if (refs.badge.dataset.b !== b) {
        refs.badge.dataset.b = b;
        refs.badge.className = `st-badge ${b}`;
        refs.badge.textContent = ({ next: 'NEXT', paused: 'PAUSE', wait: 'WAIT', stopping: 'STOPPING', playing: 'PLAY' } as Record<string, string>)[b] ?? '';
      }
    }
  }
}

// ---- carts ------------------------------------------------------------------------------------------------
function cartGrid(list: CueList): HTMLElement {
  const rowsN = list.rows ?? 4;
  const cols = list.cols ?? 4;
  const grid = h('div.cart-grid', { style: `grid-template-columns:repeat(${cols}, minmax(0, 1fr));grid-template-rows:repeat(${rowsN}, minmax(70px, 1fr))` });
  const byCell = new Map(list.cues.map((c) => [c.cell ?? -1, c]));
  const editing = store.mode === 'edit';
  for (let i = 0; i < rowsN * cols; i++) {
    const c = byCell.get(i);
    const cell = c ? cartButton(c) : h('div.cart-cell.empty', { title: editing ? 'Double-click to add audio here, or drop files on it' : '' });
    cell.dataset.cell = String(i);
    if (!c && editing) cell.addEventListener('dblclick', () => void addAudio(i));
    cell.addEventListener('dragover', (e) => {
      if (!editing) return;
      if (e.dataTransfer?.types.includes('Files') || e.dataTransfer?.types.includes('application/x-cues')) { e.preventDefault(); cell.classList.add('drop-into'); }
    });
    cell.addEventListener('dragleave', () => cell.classList.remove('drop-into'));
    cell.addEventListener('drop', (e) => {
      cell.classList.remove('drop-into');
      if (!editing) return;
      e.preventDefault();
      e.stopPropagation();
      const moving = e.dataTransfer?.getData('application/x-cues');
      if (moving) { const [id] = JSON.parse(moving) as string[]; if (id) moveToCell(id, i); return; }
      const paths = [...(e.dataTransfer?.files ?? [])].map((f) => window.ap.pathForFile(f)).filter((p) => /\.(wav|aiff?|caf|mp3|aac|m4a|mp4|flac|ogg|opus|webm)$/i.test(p));
      if (!paths.length) return;
      if (c) setCue(c.id, { file: paths[0] });
      else addCue('audio', [{ file: paths[0], cell: i }]);
    });
    grid.append(cell);
  }
  return grid;
}

function cartButton(c: Cue): HTMLElement {
  const color = COLORS.find((x) => x.value === c.color)?.css;
  const status = h('span.cc-status');
  const dur = h('span.cc-time');
  const bar = h('div.c-bar');
  const d = durationOf(c);
  dur.textContent = d === null ? '' : fmtTime(d);
  const play = h('button.cc-play', { type: 'button', title: 'Play this cue (or what its second trigger does, if it’s playing)' }, icon('play')) as HTMLButtonElement;
  const el = h('div.cart-cell', { draggable: store.mode === 'edit' ? 'true' : undefined, title: `${cueLabel(c, store.show)}${c.hotkey ? ` · hotkey ${c.hotkey}` : ''}`, style: color ? `--cell:${color}` : '' },
    bar, h('div.cc-top', h('span.cc-num', c.number), status, play), h('div.cc-name', displayName(c, store.show)), dur);
  if (color) el.classList.add('colored');
  if (store.selection.has(c.id)) el.classList.add('selected');
  if (!c.armed) el.classList.add('disarmed');
  if (store.warnings.get(c.id)) { el.classList.add('broken'); el.title = store.warnings.get(c.id)!; }
  rows.set(c.id, { row: el, bar, status, dur, pre: h('span'), durText: dur.textContent ?? '', preText: '' });
  // Fire on press; letting go is a second trigger for cues set to use it (hold to play).
  const fire = (e: MouseEvent) => {
    e.preventDefault();
    e.stopPropagation();
    start(c, { audition: alwaysAudition });
    const up = () => { window.removeEventListener('mouseup', up); release(c); };
    window.addEventListener('mouseup', up);
  };
  play.addEventListener('mousedown', fire);
  el.addEventListener('mousedown', (e) => {
    if (e.button !== 0) return;
    if (store.mode === 'show') return fire(e);
    clickSelect(c.id, e);
  });
  el.addEventListener('contextmenu', (e) => {
    e.preventDefault();
    if (!store.selection.has(c.id)) select([c.id]);
    rowMenu(c, e);
  });
  el.addEventListener('dragstart', (e) => {
    select([c.id]);
    e.dataTransfer!.setData('application/x-cues', JSON.stringify([c.id]));
  });
  return el;
}

function setState(refs: RowRefs, r: Run | undefined): void {
  const { row, bar, status, dur, pre } = refs;
  const st = !r ? '' : r.paused ? 'paused' : r.state === 'prewait' ? 'prewait' : 'running';
  if (row.dataset.state !== st) {
    row.dataset.state = st;
    status.replaceChildren(st === 'running' ? icon('play') : st === 'paused' ? icon('pause') : st === 'prewait' ? h('span.wait-dot') : '');
  }
  const c = r?.cue;
  if (!r || !c) {
    bar.style.width = '0';
    if (dur.textContent !== refs.durText) dur.textContent = refs.durText;
    if (pre.textContent !== refs.preText) pre.textContent = refs.preText;
    return;
  }
  // Pre-wait counting down, then the action's progress and time left.
  if (r.state === 'prewait' && c.preWait) {
    const left = c.preWait - runElapsed(r);
    pre.textContent = fmtTime(Math.max(0, left));
    bar.style.width = '0';
    return;
  }
  const total = r.voice ? r.voice.duration : r.duration || durationOf(c) || 0;
  const el = actionElapsed(r);
  if (total > 0 && Number.isFinite(total)) {
    bar.style.width = `${Math.min(100, (el / total) * 100)}%`;
    dur.textContent = fmtTime(Math.max(0, total - el));
  } else if (total === Infinity) {
    bar.style.width = '100%';
    dur.textContent = fmtTime(el);
  }
}

export function labelOf(c: Cue): string {
  return cueLabel(c, store.show);
}
