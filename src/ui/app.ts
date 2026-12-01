// App shell: top bar (also the title bar) with Edit / Show / Activity, sidebar, cue list with the inspector,
// status bar, and the keyboard.
import { cueById, cueLabel } from '../shared/types';
import * as player from './engine/player';
import * as storeApi from './store';
import * as triggersApi from './engine/triggers';
import { alwaysAudition, go, load, panic, pauseAll, playhead, preview, refreshDevices, stopCue, resumeAll, setAlwaysAudition, setPlayhead, start as startCue, syncPatches, togglePause } from './engine/player';
import { hotkeyDown, hotkeyUp, initMidi } from './engine/triggers';
import { startRemote } from './remote';
import { startMirror } from './mirror';
import { onWebProblem, WEB } from './web';
import { pastePropertiesSheet, renumberSheet } from './views/tools';
import type { UpdateState } from '../shared/types';
import { confirmSheet, everyFrame, h, icon, segmented } from './kit';
import { loadDemo } from './demo';
import { activeList, relinkMissing, addCue, copySelected, deleteSelected, edit, emit, flat, groupSelected, moveSelected, newShowFile, on, openShow, paste, redo, save, select, selected, setMode, setSelected, store, undo } from './store';
import { addAudio, cueList, editFocused, masthead, toggleFind, toggleLoadToTime } from './views/cuelist';
import { focusInspector, inspector } from './views/inspector';
import { openSettings } from './views/settings';
import { sidebar } from './views/sidebar';

const toasts = h('div.toasts');
function toast(text: string): void {
  const t = h('div.toast', text);
  toasts.append(t);
  setTimeout(() => t.remove(), 5000);
}

// ---- updates -----------------------------------------------------------------------------------------------
type Upd = UpdateState & { auto: boolean };
let update: Upd | null = null;
const updateBtn = h('button.btn.pill', { type: 'button', title: 'A new version is ready to install' }, icon('download'), h('span.pill-label', 'Update')) as HTMLButtonElement;
updateBtn.hidden = true;
updateBtn.addEventListener('click', () => void askUpdate());
function gotUpdate(u: Upd): void {
  if (u.ready && u.ready !== update?.ready) toast(`Version ${u.ready} is ready${u.auto ? '. It is installed when you quit' : ''}`);
  update = u;
  updateBtn.hidden = !u.ready;
  updateBtn.title = u.ready ? `Version ${u.ready} is ready to install` : '';
}
/** Ask, then close, update and open again. Playing cues are stopped by closing. */
async function askUpdate(): Promise<void> {
  if (!update?.ready || document.querySelector('.sheet-layer')) return;
  const playing = player.runs.size > 0;
  const later = update.auto ? ' If you cancel, it is installed when you quit.' : '';
  const ok = await confirmSheet(`Update to version ${update.ready}?`, `The app closes, updates and opens again, which takes a few seconds.${playing ? ' The cues that are playing will stop.' : ''}${later}`, 'Update', playing);
  if (ok) void window.ap.updateInstall();
}

// ---- top bar -----------------------------------------------------------------------------------------------
function topBar(): HTMLElement {
  const nav = segmented([{ value: 'edit', label: 'Edit' }, { value: 'show', label: 'Show' }, { value: 'activity', label: 'Activity' }], store.mode, (v) => setMode(v as typeof store.mode));
  on('mode', () => nav.set(store.mode));
  const warn = h('button.btn.pill.warn', { type: 'button', title: 'Problems in this show' }, icon('warn'), h('span.pill-label')) as HTMLButtonElement;
  warn.addEventListener('click', () => setMode('activity'));
  on('warnings', () => {
    const n = store.warnings.size;
    warn.hidden = !n;
    warn.querySelector('.pill-label')!.textContent = `${n} problem${n === 1 ? '' : 's'}`;
  });
  warn.hidden = true;
  const file = (ic: string, fn: () => void, title: string) => {
    const b = h('button.btn.pill.icon', { type: 'button', title }, icon(ic)) as HTMLButtonElement;
    b.addEventListener('click', fn);
    return b;
  };
  const settings = h('button.btn.pill', { type: 'button', title: 'Settings (Ctrl ,)' }, icon('gear'), h('span.pill-label', 'Settings')) as HTMLButtonElement;
  settings.addEventListener('click', () => openSettings());
  const name = h('span.show-name');
  const renderName = () => { name.textContent = store.name + (store.dirty ? ' •' : ''); name.title = store.dir ?? 'Not saved yet'; };
  on('saved', renderName);
  renderName();
  return h('header.topbar',
    h('div.topbar-left', h('span.app-title', 'Audio Player'), name),
    h('div.center', nav.el),
    h('div.topbar-right', warn, updateBtn,
      file('folder', () => void openShow(), 'Open a show (Ctrl O)'),
      file('save', () => void save(), 'Save (Ctrl S)'),
      settings));
}

// ---- activity ----------------------------------------------------------------------------------------------
function activity(): HTMLElement {
  const warnings = h('div.group');
  const logList = h('div.s-log-list');
  const renderWarnings = () => {
    const items = [...store.warnings.entries()];
    if (!items.length) { warnings.replaceChildren(h('div.group-row', h('span.dot.ok'), h('span', 'Nothing wrong in this show.'))); return; }
    warnings.replaceChildren(...items.map(([id, text]) => {
      const c = cueById(store.show, id);
      const goTo = h('button.btn.sm', { type: 'button' }, 'Go to cue') as HTMLButtonElement;
      goTo.addEventListener('click', () => {
        const list = store.show.lists.find((l) => flat(l, true).some((f) => f.cue.id === id));
        if (list) store.list = list.id;
        setMode('edit');
        emit('list');
        select([id]);
      });
      return h('div.group-row', h('span.dot.bad'), h('div.grow', h('div', cueLabel(c, store.show)), h('div.caption', text)), goTo);
    }));
  };
  const renderLog = () => {
    const near = logList.scrollTop + logList.clientHeight > logList.scrollHeight - 40;
    logList.replaceChildren(...store.log.slice(-400).map((l) => h('div.s-log-row' + (l.bad ? '.lv-error' : ''), h('span.t', new Date(l.t).toLocaleTimeString('en-GB')), h('span.m', l.text))));
    if (near) logList.scrollTop = logList.scrollHeight;
  };
  on('warnings', renderWarnings);
  on('log', renderLog);
  renderWarnings();
  renderLog();
  const relink = h('button.btn.sm', { type: 'button', title: 'Choose a folder to look in (and its subfolders) for audio files that have gone missing' }, icon('search'), 'Find missing audio…') as HTMLButtonElement;
  relink.addEventListener('click', async () => {
    const r = await relinkMissing();
    if (r) toast(r.found ? `Found ${r.found} file${r.found === 1 ? '' : 's'}${r.missing ? `; ${r.missing} still missing` : ''}` : 'None of the missing files were in that folder');
  });
  const syncRelink = () => (relink.hidden = !store.missing.size);
  on('warnings', syncRelink);
  syncRelink();
  return h('section.activity', h('div.act-head', h('h2.section-title', 'Problems'), relink), warnings, h('h2.section-title', { style: 'margin-top:18px' }, 'Log'), logList);
}

// ---- status bar --------------------------------------------------------------------------------------------
function statusBar(): HTMLElement {
  const pills = h('div.patch-pills');
  const render = () => {
    pills.replaceChildren(...store.show.patches.map((p) => {
      const ok = ![...store.warnings.values()].some((w) => w.startsWith(`${p.name}:`));
      const b = h('button.btn.pill', { type: 'button', title: `${p.deviceLabel || 'System default'} · ${p.outputs} outputs` }, h(`span.dot.${ok ? 'ok' : 'bad'}`), h('span', p.name)) as HTMLButtonElement;
      b.addEventListener('click', () => openSettings('outputs'));
      return b;
    }));
  };
  on('show', render);
  on('warnings', render);
  render();
  const tcText = h('span.mono.tc', { title: 'Incoming timecode' });
  everyFrame(() => { tcText.hidden = !triggersApi.tc.text; tcText.textContent = `TC ${triggersApi.tc.text}${triggersApi.tc.running ? '' : ' (stopped)'}`; tcText.classList.toggle('stopped', !triggersApi.tc.running); });
  const saved = h('span');
  on('saved', () => (saved.textContent = store.dirty ? 'Not saved' : `Saved ${new Date().toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' })}`));
  return h('footer.statusbar', pills, h('span.spacer', { style: 'flex:1' }), tcText, saved, h('span', __APP_VERSION__));
}

// ---- keyboard ----------------------------------------------------------------------------------------------
function typing(e: KeyboardEvent): boolean {
  const t = e.target as HTMLElement;
  return t.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(t.tagName);
}

function moveSel(dir: 1 | -1): void {
  const order = flat(activeList()).map((f) => f.cue.id);
  if (!order.length) return;
  const i = order.indexOf(store.focus);
  const n = order[Math.max(0, Math.min(order.length - 1, i < 0 ? 0 : i + dir))];
  select([n]);
  if (store.show.settings.lockPlayhead) setPlayhead(activeList().id, n);
}
function movePlayhead(dir: 1 | -1): void {
  const list = activeList();
  const order = flat(list).map((f) => f.cue.id);
  const i = order.indexOf(playhead(list));
  const n = order[Math.max(0, Math.min(order.length - 1, i + dir))];
  if (n) setPlayhead(list.id, n);
}

function keys(e: KeyboardEvent): void {
  if (document.querySelector('dialog[open], .sheet-layer, .popover-layer')) return;
  const ctrl = e.ctrlKey || e.metaKey;
  const k = e.key;
  const editMode = store.mode === 'edit';
  // Panic works everywhere, even while typing.
  if (k === 'Escape') {
    if (typing(e)) (e.target as HTMLElement).blur();
    e.preventDefault();
    panic();
    return;
  }
  if (typing(e)) return;
  const done = () => e.preventDefault();
  // A cue's own hotkey wins over the app's shortcuts.
  if (hotkeyDown(e)) { done(); return; }
  if (ctrl) {
    const key = k.toLowerCase();
    if (key === 's') { done(); void save(e.shiftKey); return; }
    if (key === 'o') { done(); void openShow(); return; }
    if (key === 'n') { done(); void newShowFile(); return; }
    if (key === ',') { done(); openSettings(); return; }
    if (key === 'f') { done(); toggleFind(); return; }
    if (key === 't') { done(); toggleLoadToTime(); return; }
    if (e.shiftKey && key === 'a') { done(); setAlwaysAudition(!alwaysAudition); return; }
    if (e.shiftKey && (k === '[' || k === '{')) { done(); setMode('edit'); return; }
    if (e.shiftKey && (k === ']' || k === '}')) { done(); setMode('show'); return; }
    if (e.shiftKey && k === 'ArrowDown') { done(); movePlayhead(1); return; }
    if (e.shiftKey && k === 'ArrowUp') { done(); movePlayhead(-1); return; }
    if (!editMode) return;
    if (key === 'z' && !e.shiftKey) { done(); undo(); return; }
    if ((key === 'z' && e.shiftKey) || key === 'y') { done(); redo(); return; }
    if (key === 'c') { done(); copySelected(); return; }
    if (key === 'x') { done(); copySelected(); deleteSelected(); return; }
    if (key === 'v' && e.shiftKey) { done(); pastePropertiesSheet(); return; }
    if (key === 'v') { done(); paste(); return; }
    if (key === 'r') { done(); renumberSheet(); return; }
    if (key === 'd') { done(); copySelected(); paste(); return; }
    if (key === 'a') { done(); select(flat(activeList()).map((f) => f.cue.id)); return; }
    if (e.altKey && k === 'ArrowUp') { done(); moveSelected(-1); return; }
    if (e.altKey && k === 'ArrowDown') { done(); moveSelected(1); return; }
    if (key === '1') { done(); void addAudio(); return; }
    if (key === '7') { done(); addCue('fade'); return; }
    if (key === '8') { done(); addCue('devamp'); return; }
    if (key === '0') { done(); groupSelected(); return; }
    return;
  }
  const sel = selected();
  const cart = activeList().kind === 'cart';
  if (e.altKey) {
    // Audition: through the audition output instead of the show's.
    if (k === ' ') { done(); if (!e.repeat) { if (cart) sel.forEach((c) => startCue(c, { audition: true })); else go(undefined, { audition: true }); } }
    else if (k.toLowerCase() === 'v') { done(); sel.forEach((c) => preview(c, { audition: true })); }
    return;
  }
  switch (k) {
    case ' ': done(); if (!e.repeat) { if (cart) sel.forEach((c) => startCue(c, { audition: alwaysAudition })); else go(); } return;
    case 'F3': done(); return;
    case 'ArrowDown': done(); moveSel(1); return;
    case 'ArrowUp': done(); moveSel(-1); return;
    case '[': done(); pauseAll(); return;
    case ']': done(); resumeAll(); return;
  }
  switch (k.toLowerCase()) {
    case 'v': done(); sel.forEach((c) => preview(c)); return;
    case 'p': done(); sel.forEach(togglePause); return;
    case 's': done(); sel.forEach(stopCue); return;
    case 'l': done(); sel.forEach((c) => void load(c)); if (sel[0]) setPlayhead(activeList().id, sel[sel.length - 1].id); return;
  }
  if (!editMode) return;
  switch (k) {
    case 'Delete': case 'Backspace': done(); deleteSelected(); return;
    case 'n': done(); editFocused('number'); return;
    case 'q': done(); editFocused('name'); return;
    case 'o': done(); focusInspector('notes'); return;
    case 't': done(); focusInspector('target'); return;
    case 'e': done(); focusInspector('preWait'); return;
    case 'd': done(); focusInspector('duration'); return;
    case 'w': done(); focusInspector('postWait'); return;
    case 'c': done(); setSelected((c) => (c.continueMode = c.continueMode === 'none' ? 'continue' : c.continueMode === 'continue' ? 'follow' : 'none')); return;
    case 'f': done(); setSelected((c) => (c.flagged = !c.flagged)); return;
    case '>': done(); edit((s) => { for (const l of s.lists) for (const f of flat(l, true)) if (f.cue.children) f.cue.collapsed = false; }, { undo: false }); return;
    case '<': done(); edit((s) => { for (const l of s.lists) for (const f of flat(l, true)) if (f.cue.children) f.cue.collapsed = true; }, { undo: false }); return;
  }
}

// ---- start -------------------------------------------------------------------------------------------------
function start(): void {
  const root = document.getElementById('app')!;
  const showView = h('div.main-split', h('div.list-col', masthead(), cueList()), inspector());
  const act = activity();
  const main = h('main.main', showView, act);
  const sync = () => {
    act.hidden = store.mode !== 'activity';
    showView.hidden = store.mode === 'activity';
    document.body.dataset.mode = store.mode;
  };
  on('mode', sync);
  sync();
  root.append(topBar(), sidebar(), main, statusBar());
  document.body.append(toasts);
  document.addEventListener('keydown', keys);
  document.addEventListener('keyup', hotkeyUp);
  // The app's window plays the show and publishes it; a browser copy follows it.
  if (!WEB) {
    void loadDemo();
    void initMidi();
    startRemote();
    startMirror();
  } else {
    document.body.classList.add('web');
    onWebProblem((t) => { toast(t); storeApi.log(t, true); });
  }
  // Dropped files outside the list shouldn't navigate the window away.
  document.addEventListener('dragover', (e) => e.preventDefault());
  document.addEventListener('drop', (e) => e.preventDefault());
  let patches = '';
  const syncIfChanged = () => {
    const j = JSON.stringify(store.show.patches);
    if (j !== patches) { patches = j; syncPatches(); }
  };
  on('show', syncIfChanged);
  void refreshDevices().then(syncPatches);
  syncIfChanged();
  emit('saved');
  emit('show');
  // Updates aren't looked for while cues are playing.
  let busy = false;
  on('runs', () => { const b = player.runs.size > 0; if (b !== busy) { busy = b; window.ap.setBusy(b); } });
  window.ap.onUpdate(gotUpdate);
  window.ap.onLog((text, bad) => storeApi.log(text, bad));
  void window.ap.update().then(gotUpdate);
}
start();

// Handle for scripted tests and the dev console.
(window as unknown as { __ap: unknown }).__ap = { ...storeApi, ...player, ...triggersApi };
