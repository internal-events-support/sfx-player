// Settings dialog: playback, display, output patches (with the routing editor), levels, files, keyboard.
import { join } from '@neriftafu/app-core/shared/paths';
import { defaultPatch, fmtTime, parseTime, TYPE_LABEL, type CueType, type Db, type Patch, type Settings } from '../../shared/types';
import { alwaysAudition, deviceChannels, outputDevices, refreshDevices, setAlwaysAudition, syncPatches } from '../engine/player';
import { button, h, icon, iconButton, popup, segmented, toggle, typingIn } from '@neriftafu/app-core/ui/kit';
import { clearTemplate, edit, on, store } from '../store';
import { captureMidi, describeMidi, MIDI_ACTIONS, midiInputs, midiProblem } from '../engine/triggers';
import { levelField, matrix } from './matrix';
import { activityPane } from './activity';

const row = (label: string, ...ctrl: (HTMLElement | string)[]) => h('div.s-row', h('span.s-label', label), h('div.s-ctrl', ...ctrl));
const section = (title: string, info: string, ...rows: HTMLElement[]) => h('section.s-section', h('div.s-head', h('h2', title), info ? h('p', info) : null), h('div.s-group', ...rows));

function setS(fn: (s: Settings) => void): void {
  edit((show) => fn(show.settings));
}
function num(value: number, onChange: (v: number) => void, suffix = '', width = 60): HTMLElement {
  const f = h('input.s-field.right', { value: String(value), style: `width:${width}px` }) as HTMLInputElement;
  f.addEventListener('change', () => { const n = Number(f.value); if (Number.isFinite(n)) onChange(n); else f.value = String(value); });
  f.addEventListener('keydown', (e) => e.stopPropagation());
  return h('span.s-num', f, suffix ? h('span.s-suffix', suffix) : null);
}
function secs(value: number, onChange: (v: number) => void): HTMLElement {
  const f = h('input.s-field.right.mono', { value: fmtTime(value), style: 'width:90px' }) as HTMLInputElement;
  f.addEventListener('change', () => { const t = parseTime(f.value); if (t !== undefined && t >= 0) onChange(t); else f.value = fmtTime(value); });
  f.addEventListener('keydown', (e) => e.stopPropagation());
  return f;
}
const sw = (v: boolean, fn: (v: boolean) => void) => toggle(v, fn, { cls: 's-switch' }).el;

const PANES: { id: string; label: string; icon: string; build: () => HTMLElement }[] = [
  { id: 'playback', label: 'Playback', icon: 'play', build: playbackPane },
  { id: 'outputs', label: 'Audio outputs', icon: 'speaker', build: outputsPane },
  { id: 'audition', label: 'Audition', icon: 'speaker', build: auditionPane },
  { id: 'remote', label: 'Remote control', icon: 'globe', build: remotePane },
  { id: 'midi', label: 'MIDI control', icon: 'bolt', build: midiPane },
  { id: 'levels', label: 'Levels', icon: 'sliders', build: levelsPane },
  { id: 'display', label: 'Display', icon: 'list', build: displayPane },
  { id: 'files', label: 'Saving', icon: 'folder', build: filesPane },
  { id: 'keys', label: 'Keyboard', icon: 'doc', build: keysPane },
  { id: 'activity', label: 'Activity', icon: 'warn', build: () => activityPane(() => dialog?.close()) },
  { id: 'updates', label: 'Updates', icon: 'download', build: updatesPane },
];

function playbackPane(): HTMLElement {
  const s = store.show.settings;
  return h('div.s-pane',
    section('GO', '',
      row('Ignore a second GO for', num(s.minGoTime, (v) => setS((x) => (x.minGoTime = Math.max(0, v))), 'seconds')),
      row('Selecting a cue moves the playhead', sw(s.lockPlayhead, (v) => setS((x) => (x.lockPlayhead = v))))),
    section('Stopping', 'Stopping a cue fades it out over this time. Press stop again to stop it at once. 0 stops at once.',
      row('Stop fades out over', secs(s.stopFade ?? 2, (v) => setS((x) => (x.stopFade = Math.max(0, v)))))),
    section('Panic', 'Esc fades everything out over this time. Press it again to stop at once.',
      row('Panic fade time', secs(s.panicTime, (v) => setS((x) => (x.panicTime = v))))),
    section('New cues', '',
      row('Number new cues, counting up by', num(s.autoNumber, (v) => setS((x) => (x.autoNumber = Math.max(0, v)))), h('span.s-dim', '0 to leave them unnumbered')),
      row('New fade cues last', secs(s.defaultFade, (v) => setS((x) => (x.defaultFade = v))))),
    section('Long files', 'Files longer than this play from disk instead of being loaded into memory, so long recordings don’t use gigabytes of memory. Their start can be a few milliseconds less exact.',
      row('Play from disk when longer than', num(s.streamMinutes ?? 10, (v) => setS((x) => (x.streamMinutes = Math.max(0, v))), 'minutes'), h('span.s-dim', '0 to load everything into memory'))),
    templatesSection());
}

/** Defaults for new cues, set from a cue's right-click menu. */
function templatesSection(): HTMLElement {
  const t = store.show.settings.templates ?? {};
  const types = Object.keys(t) as CueType[];
  const rows = types.map((k) => row(`New ${TYPE_LABEL[k].toLowerCase()} cues`, h('span.s-dim', 'use the settings you saved'), button('Reset', () => clearTemplate(k), 'sm')));
  return section('Cue defaults', 'To make a cue’s settings the default for new cues of its type, right-click it and choose “Use as default for new … cues”.',
    ...(rows.length ? rows : [row('No defaults saved yet', h('span'))]));
}

function auditionPane(): HTMLElement {
  const s = store.show.settings;
  const opts = [{ value: '', label: 'No sound' }, ...store.show.patches.map((p) => ({ value: p.id, label: p.name }))];
  return h('div.s-pane',
    section('Audition', 'Audition plays a cue somewhere other than the show’s outputs, such as headphones, to check it without the audience hearing. Alt+Space auditions the standby cue; Alt+V auditions the selected cue.',
      row('Auditioned cues play through', popup(opts, s.audition, (v) => setS((x) => (x.audition = v)), { cls: 'inline' }).el),
      row('Always audition (Ctrl+Shift+A)', sw(alwaysAudition, (v) => { setAlwaysAudition(v); rerender(); }), h('span.s-dim', 'GO and Preview audition until you turn this off'))),
    h('p.s-cap', { style: 'margin:0 10px' }, 'Make a patch for your headphones in Audio outputs first. A cue auditioned through a patch with fewer outputs only plays its first outputs.'));
}

function levelsPane(): HTMLElement {
  const s = store.show.settings;
  return h('div.s-pane',
    section('Volume limits', 'No level or fade can go above the maximum. Anything at or below the minimum is silent.',
      row('Maximum', num(s.maxDb, (v) => setS((x) => (x.maxDb = Math.max(-30, Math.min(24, v)))), 'dB')),
      row('Minimum', num(s.minDb, (v) => setS((x) => (x.minDb = Math.max(-180, Math.min(-40, v)))), 'dB'))));
}

function displayPane(): HTMLElement {
  const s = store.show.settings;
  const size = segmented([{ value: 'small', label: 'Small' }, { value: 'medium', label: 'Medium' }, { value: 'large', label: 'Large' }], s.rowSize, (v) => setS((x) => (x.rowSize = v as Settings['rowSize'])), 'sm');
  return h('div.s-pane', section('Cue list', '', row('Row size', size.el)));
}

function filesPane(): HTMLElement {
  const s = store.show.settings;
  return h('div.s-pane',
    section('Saving', 'The first save makes a show folder with show.json and an audio folder. Audio you add is copied into it, so the folder can be moved to another computer.',
      row('Save every 30 seconds', sw(s.autosave, (v) => setS((x) => (x.autosave = v)))),
      row('Keep a backup of each save', sw(s.backups, (v) => setS((x) => (x.backups = v))), h('span.s-dim', 'the 20 most recent, in backups'))),
    store.dir ? section('This show', '', row('Folder', h('span.s-path', store.dir), button('Show', () => void window.ap.reveal(join(store.dir!, 'show.json')), 'sm'))) : h('span'));
}

function keysPane(): HTMLElement {
  const keys: [string, string][] = [
    ['GO', 'Space'], ['Preview the selected cue', 'V'], ['Pause or resume the selected cue', 'P'], ['Stop the selected cue', 'S'],
    ['Pause all / resume all', '[  ]'], ['Panic (twice: stop at once)', 'Esc'], ['Load the selected cue', 'L'],
    ['Edit number / name / notes', 'N  Q  O'], ['Edit target / pre-wait / duration / post-wait', 'T  E  D  W'], ['Change continue', 'C'],
    ['New audio / fade / group cue', 'Ctrl 1  Ctrl 7  Ctrl 0'], ['Move the playhead', 'Ctrl Shift ↑ ↓'], ['Move the selected cues', 'Ctrl Alt ↑ ↓'],
    ['Edit / Show mode', 'Ctrl Shift [  ]'], ['Undo / redo', 'Ctrl Z  Ctrl Shift Z'], ['Save / Save As / Open / New', 'Ctrl S  Ctrl Shift S  Ctrl O  Ctrl N'],
  ];
  return h('div.s-pane', section('Keyboard shortcuts', '', ...keys.map(([a, k]) => row(a, h('span.s-dim', k)))));
}

// ---- MIDI control -------------------------------------------------------------------------------------------
function midiPane(): HTMLElement {
  const mc = store.show.settings.midiControl;
  const inputs = midiInputs.length ? midiInputs.join(', ') : midiProblem() || 'none connected';
  const rows = MIDI_ACTIONS.map((a) => {
    const t = mc.map[a.id];
    const cap = button([icon('bolt'), 'Capture'], () => {
      cap.textContent = 'Send a MIDI message…';
      captureMidi((m) => setS((x) => { x.midiControl.map = { ...x.midiControl.map, [a.id]: m }; }));
    }, 'sm', 'Click, then press the key or move the control on your MIDI device');
    const clr = button('Clear', () => setS((x) => { const m = { ...x.midiControl.map }; delete m[a.id]; x.midiControl.map = m; }), 'sm');
    clr.disabled = !t;
    return row(a.label, h('span.s-dim', describeMidi(t) || 'not set'), cap, clr);
  });
  return h('div.s-pane',
    section('MIDI inputs', '', row('Listening to', h('span.s-dim', inputs))),
    section('Show controls', 'A MIDI note, controller or program change can run the whole show. Cues can also have their own MIDI trigger, in their Triggers tab.', ...rows),
    section('MIDI Show Control', 'For lighting desks and show controllers: GO, GO with a cue number (starts that cue), STOP, RESUME, LOAD, ALL_OFF (panic), RESET, STANDBY and SEQUENCE + and −.',
      row('Listen for MIDI Show Control', sw(mc.msc.enabled, (v) => setS((x) => (x.midiControl.msc = { ...x.midiControl.msc, enabled: v })))),
      row('Device ID', num(mc.msc.deviceId, (v) => setS((x) => (x.midiControl.msc = { ...x.midiControl.msc, deviceId: Math.max(0, Math.min(126, Math.round(v))) }))), h('span.s-dim', '0 to 126; 127 (all call) always works'))));
}

// ---- remote control -----------------------------------------------------------------------------------------
function remotePane(): HTMLElement {
  const out = h('div.s-pane', h('div.empty', 'Loading…'));
  const draw = (info: RemoteInfo) => {
    const p = info.prefs;
    const set = (patch: Partial<RemoteInfo['prefs']>) => void window.ap.setRemotePrefs(patch).then(draw);
    const st = (s: string) => (s === 'listening' ? h('span.s-good', 'Working') : s === 'off' ? h('span.s-dim', 'Off') : h('span.s-warn', s));
    const portField = (v: number, fn: (n: number) => void) => num(v, (n) => { const x = Math.round(n); if (x >= 1024 && x <= 65535) fn(x); });
    const pass = h('input.s-field', { value: p.passcode, placeholder: 'None', inputmode: 'numeric', maxlength: '8', style: 'width:110px' }) as HTMLInputElement;
    pass.addEventListener('change', () => set({ passcode: pass.value.trim() }));
    pass.addEventListener('keydown', (e) => e.stopPropagation());
    out.replaceChildren(
      section('Remote control', 'Control the app from a phone, Bitfocus Companion, a Stream Deck, a lighting desk or anything that sends OSC or HTTP.',
        row('Remote control', sw(p.enabled, (v) => set({ enabled: v }))),
        row('Allow other devices on the network', sw(p.allowOthers, (v) => set({ allowOthers: v })), h('span.s-dim', p.allowOthers ? '' : 'only this PC can connect'))),
      section('In a browser', 'The whole app, in a browser on another computer, tablet or phone on the same network: open this address. Add /remote for a simpler page made for phones.',
        ...info.status.addresses.map((a) => row('', h('span.s-path.mono', { style: 'max-width:none;user-select:text' }, a), button('Open', () => window.open(a), 'sm')))),
      section('Ports', '',
        row('HTTP (browsers, Companion)', portField(p.httpPort, (n) => set({ httpPort: n })), st(info.status.http)),
        row('OSC (UDP and TCP)', portField(p.oscPort, (n) => set({ oscPort: n })), st(info.status.osc))),
      section('Passcode', 'Other devices must give this passcode; this PC never needs it. Leave it empty for no passcode. OSC devices send /connect with it first; the phone remote asks for it.',
        row('Passcode', pass)),
      h('p.s-cap', { style: 'margin:0 10px' }, 'OSC uses QLab’s addresses for the common commands, such as /go, /cue/5/start, /panic and /playhead/next, so equipment set up for QLab works too. The full list is in docs/remote-control.md.'));
  };
  void window.ap.remotePrefs().then(draw);
  return out;
}

// ---- updates ------------------------------------------------------------------------------------------------
let updateView: (u: Awaited<ReturnType<typeof window.ap.update>>) => void = () => undefined;
window.ap.onUpdate((u) => updateView(u));
function updatesPane(): HTMLElement {
  const out = h('div.s-pane', h('div.empty', 'Checking…'));
  const render = (u: Awaited<ReturnType<typeof window.ap.update>>) => {
    const at = u.checked ? new Date(u.checked).toLocaleString('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }) : '';
    const state = !u.installed ? 'This copy wasn’t installed, so it can’t update itself'
      : u.activity === 'checking' ? 'Checking…' : u.activity === 'downloading' ? `Downloading… ${u.percent}%`
      : u.error || (u.ready ? `Version ${u.ready} is ready${u.auto ? '. It is installed when you quit' : ''}` : u.checked ? `Up to date, checked ${at}` : 'Not checked yet');
    const check = button('Check now', () => void window.ap.updateCheck(), 'sm');
    check.disabled = !!u.activity;
    const page = button(u.installed ? 'What’s new' : 'Get the installer', () => void window.ap.updatePage(), 'sm');
    const now = u.ready && !u.activity ? button('Update now', () => { dialog?.close(); void window.ap.updateInstall(); }, 'sm primary') : null;
    out.replaceChildren(
      section('Updates', 'The app never updates while it is running or as it starts, only when you quit or press Update. It doesn’t look for updates while cues are playing.',
        row(`SFX Player ${u.version}`, h('span.s-dim', state)),
        u.installed ? row('', page, check, ...(now ? [now] : [])) : row('', page),
        ...(u.installed ? [row('Update automatically', sw(u.auto, (v) => void window.ap.setAutoUpdate(v).then(() => window.ap.update()).then(render)), h('span.s-dim', 'downloads in the background, installs when you quit'))] : [])));
  };
  void window.ap.update().then(render);
  updateView = (u) => { if (out.isConnected) render(u); };
  return out;
}

// ---- output patches ---------------------------------------------------------------------------------------
let editing = '';
function outputsPane(): HTMLElement {
  const out = h('div.s-pane');
  const p = store.show.patches.find((x) => x.id === editing);
  if (p) {
    out.append(patchEditor(p));
    return out;
  }
  const rows = store.show.patches.map((x) => {
    const edit_ = button('Edit…', () => { editing = x.id; rerender(); }, 'sm');
    const del = iconButton('trash', () => edit((s) => { s.patches = s.patches.filter((k) => k.id !== x.id); }), 'Delete patch', 'plain');
    del.disabled = store.show.patches.length < 2;
    return row(x.name, h('span.s-dim', `${x.deviceLabel || 'System default'} · ${x.outputs} output${x.outputs === 1 ? '' : 's'}`), edit_, del);
  });
  out.append(section('Output patches', 'A patch is where audio cues play: an output device, its number of cue outputs, and how those reach the device’s outputs. Cues on the same patch stay in sync to the sample.', ...rows));
  out.append(h('div.s-footer-actions', button([icon('plus'), 'New patch'], () => {
    const n = defaultPatch(`Patch ${store.show.patches.length + 1}`);
    edit((s) => s.patches.push(n));
    editing = n.id;
    rerender();
  }, 'sm')));
  return out;
}

function patchEditor(p: Patch): HTMLElement {
  const set = (fn: (x: Patch) => void) => { edit((s) => { const x = s.patches.find((k) => k.id === p.id); if (x) fn(x); }); syncPatches(); };
  const devs = outputDevices();
  const devOpts = [{ value: '', label: 'System default' }, ...devs.map((d) => ({ value: d.deviceId, label: d.label || 'Output device' }))];
  if (p.device && !devs.some((d) => d.deviceId === p.device)) devOpts.push({ value: p.device, label: `${p.deviceLabel} (not connected)` });
  const name = h('input.s-field', { value: p.name, style: 'width:200px' }) as HTMLInputElement;
  name.addEventListener('change', () => set((x) => (x.name = name.value.trim() || x.name)));
  name.addEventListener('keydown', (e) => e.stopPropagation());
  const dev = popup(devOpts, p.device, (v) => set((x) => { x.device = v; x.deviceLabel = devOpts.find((d) => d.value === v)?.label ?? ''; }), { cls: 'inline' });
  const chans = deviceChannels(p);
  const outs = num(p.outputs, (v) => set((x) => {
    const n = Math.max(1, Math.min(64, Math.round(v)));
    for (let i = x.outputs; i < n; i++) { x.names[i] = String(i + 1); if (i < chans) x.routing[`${i},${i}`] = 0; }
    x.outputs = n;
    x.names.length = n;
    for (const k of Object.keys(x.routing)) if (Number(k.split(',')[0]) >= n) delete x.routing[k];
  }));
  const back = button([icon('chevronRight'), 'All patches'], () => { editing = ''; rerender(); }, 'sm');
  back.firstElementChild?.setAttribute('style', 'transform:rotate(180deg)');
  const names = h('div.out-names', ...Array.from({ length: p.outputs }, (_, o) => {
    const f = h('input.s-field', { value: p.names[o] ?? String(o + 1), style: 'width:64px', title: `Name of cue output ${o + 1}` }) as HTMLInputElement;
    f.addEventListener('change', () => set((x) => (x.names[o] = f.value.trim() || String(o + 1))));
    f.addEventListener('keydown', (e) => e.stopPropagation());
    return f;
  }));
  const route = matrix({
    rows: Array.from({ length: p.outputs }, (_, o) => p.names[o] || String(o + 1)),
    cols: Array.from({ length: chans }, (_, d) => `Out ${d + 1}`),
    get: (k) => {
      if (k === 'main') return p.main;
      if (k.startsWith('x:')) return (p.routing[k.slice(2)] ?? null) as Db;
      return undefined;
    },
    set: (k, v) => set((x) => {
      if (k === 'main') x.main = v;
      else if (v === null) delete x.routing[k.slice(2)];
      else x.routing[k.slice(2)] = v;
    }),
    crossOnly: 'Cue output',
  });
  const level = levelField(p.main, (v) => set((x) => (x.main = v)));
  level.el.title = 'Everything this patch plays goes through this level. Type a level, drag up or down, or Alt-click for -inf.';
  return h('div',
    h('div.lv-actions', back),
    section(p.name, '',
      row('Name', name),
      row('Output device', dev.el),
      row('Cue outputs', outs, h('span.s-dim', `the device has ${chans} output${chans === 1 ? '' : 's'}`)),
      row('Level', h('div.patch-level', level.el))),
    section('Cue output names', 'Shown over the faders in every cue’s Levels tab. Keep them short.', h('div.s-row', names)),
    section('Routing', 'How much of each cue output goes to each of the device’s outputs. One cue output can feed any number of them.', h('div.s-row.wide-row', route)));
}

// ---- dialog -----------------------------------------------------------------------------------------------
let dialog: HTMLDialogElement | null = null;
let content: HTMLElement;
let current = 'playback';
let tabs: HTMLButtonElement[] = [];
function rerender(): void {
  if (!dialog?.open) return;
  const scroll = content.scrollTop;
  tabs.forEach((t) => t.classList.toggle('active', t.dataset.pane === current));
  content.replaceChildren((PANES.find((x) => x.id === current) ?? PANES[0]).build());
  content.scrollTop = scroll;
}

export function openSettings(pane = ''): void {
  if (!dialog) {
    content = h('div.s-scroll');
    tabs = PANES.map((p) => {
      const b = h('button.s-tab', { type: 'button', dataset: { pane: p.id } }, icon(p.icon), p.label) as HTMLButtonElement;
      b.addEventListener('click', () => { current = p.id; editing = ''; rerender(); });
      return b;
    });
    const close = h('button.btn.icon-btn.plain', { type: 'button', title: 'Close (Esc)', 'aria-label': 'Close' }, icon('x'));
    dialog = h('dialog.settings-modal', { 'aria-label': 'Settings' },
      h('div.modal-card', h('header.modal-head', h('h2', 'Settings'), close), h('div.s-window', h('nav.s-sidebar', ...tabs), h('div.s-content', content)))) as HTMLDialogElement;
    close.addEventListener('click', () => dialog!.close());
    dialog.addEventListener('mousedown', (e) => e.target === dialog && dialog!.close());
    dialog.addEventListener('keydown', (e) => e.stopPropagation());
    document.body.append(dialog);
    on('show', () => { if (!typingIn(dialog!)) rerender(); });
  }
  if (pane) { current = pane; editing = ''; }
  if (!dialog.open) {
    void refreshDevices();
    dialog.showModal();
    (document.activeElement as HTMLElement | null)?.blur();
  }
  rerender();
}
