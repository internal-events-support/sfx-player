// Inspector: tabs for the selected cue(s).
import { walk as walkCues, COLORS, cueById, cueLabel, defaultLevels, displayName, emptyLevels, fmtTime, parseTime, TARGETED, TYPE_LABEL, type ContinueMode, type Cue, type CurveShape, type Db, type GroupMode, type Levels, type MidiTrigger, type SecondTrigger } from '../../shared/types';
import { captureMidi, describeMidi, keyCombo, listFollowsTimecode, midiInputs, midiProblem, parseTc, RESERVED_KEYS } from '../engine/triggers';
import { customProgress } from '../engine/audio';
import { actionElapsed, liveLevel, liveTrim, preview, runs, stopCue } from '../engine/player';
import { button, h, icon, popup, segmented, toggle, typingIn } from '../kit';
import { absPath, activeList, audioDuration, cueOf, findByNumber, initFade, loadMedia, mediaOf, numberFree, on, selected, setCue, setSelected, store } from '../store';
import { levelField, matrix } from './matrix';

let tab = 'basics';
const body = h('div.insp-body');
const tabs = h('div.insp-tabs');
const root = h('section.inspector', tabs, body);
let focusField = '';

/** Focus a Basics field from the keyboard (E, D, W, T, O). */
export function focusInspector(field: string): void {
  tab = 'basics';
  focusField = field;
  render(true);
}

export function inspector(): HTMLElement {
  on('select', () => render(true));
  on('list', () => render(true));
  on('show', () => render(false));
  on('media', () => render(false));
  on('mode', () => render(true));
  root.addEventListener('focusout', (e) => {
    if (!root.contains(e.relatedTarget as Node)) setTimeout(() => render(false), 0);
  });
  render(true);
  return root;
}

function render(force: boolean): void {
  if (!force && typingIn(root)) return;
  const sel = selected();
  root.hidden = store.mode !== 'edit';
  const scroll = body.scrollTop;
  tabs.replaceChildren();
  body.replaceChildren();
  if (!sel.length) {
    body.append(h('div.empty', 'Select a cue to see its settings.'));
    return;
  }
  const c = sel.length === 1 ? sel[0] : null;
  const list: { id: string; label: string; build: () => HTMLElement }[] = [{ id: 'basics', label: 'Basics', build: () => (c ? basics(c) : batchBasics(sel)) }];
  if (c?.type === 'audio') list.push({ id: 'time', label: 'Time & loops', build: () => timeTab(c) }, { id: 'levels', label: 'Levels', build: () => levelsTab(c) }, { id: 'trim', label: 'Trim', build: () => trimTab(c) });
  if (c?.type === 'fade') list.push({ id: 'fade', label: 'Levels', build: () => fadeTab(c) }, { id: 'curve', label: 'Curve', build: () => curveTab(c) });
  if (c?.type === 'group') list.push({ id: 'mode', label: 'Mode', build: () => groupTab(c) });
  if (c?.type === 'devamp') list.push({ id: 'devamp', label: 'Devamp', build: () => devampTab(c) });
  if (c?.type === 'timecode') list.push({ id: 'ltc', label: 'Timecode', build: () => timecodeTab(c) });
  if (c) list.push({ id: 'triggers', label: 'Triggers', build: () => triggersTab(c) });
  if (!list.some((t) => t.id === tab)) tab = 'basics';
  const TAB_TIPS: Record<string, string> = {
    basics: 'Number, name, target, timing and how the cue looks',
    time: 'Where the file starts and ends, how many times it plays, and its speed',
    levels: 'How loud each channel of the file is in each output',
    trim: 'Fixed corrections after the levels, which fades don’t change',
    fade: 'Which levels this fade changes, and to what',
    curve: 'The shape of the fade',
    mode: 'How the cues in this group play',
    devamp: 'How this cue lets a looping cue carry on',
    ltc: 'The timecode this cue sends, and where',
    triggers: 'Hotkey and MIDI triggers, what happens when it starts, and when it’s started again',
  };
  const seg = segmented(list.map((t) => ({ value: t.id, label: t.label, title: TAB_TIPS[t.id] })), tab, (v) => { tab = v; render(true); }, 'sm');
  tabs.append(h('div.insp-title', c ? h('span', icon(typeIcon(c)), cueLabel(c, store.show) || TYPE_LABEL[c.type]) : h('span', `${sel.length} cues`)), seg.el);
  body.append(list.find((t) => t.id === tab)!.build());
  body.scrollTop = scroll;
  if (focusField) {
    const f = body.querySelector<HTMLElement>(`[data-field="${focusField}"]`);
    focusField = '';
    f?.focus();
    if (f instanceof HTMLInputElement) f.select();
  }
}

function typeIcon(c: Cue): string {
  return ({ audio: 'waveform', fade: 'fade', group: 'layers', start: 'play', stop: 'stop', pause: 'pause', load: 'download', reset: 'refresh', goto: 'cue', devamp: 'devamp', wait: 'ellipsis', memo: 'doc', timecode: 'clock' } as const)[c.type];
}

// ---- small builders ---------------------------------------------------------------------------------------
/** Hover text for each option, by its label. */
const TIPS: Record<string, string> = {
  Number: 'The cue’s number, used to target it and to go to it. Any text, but each cue’s must be different. Press N to edit.',
  Name: 'Shown in the cue list and under GO. Leave it empty to use the file or target’s name. Press Q to edit.',
  File: 'The audio file this cue plays. Choose… picks another; the folder button shows it in Explorer.',
  Format: 'The file’s channels, sample rate and length.',
  'Output patch': 'Which output patch this cue plays through: the device and how its outputs are routed. Set them up in Settings → Audio outputs.',
  Target: 'The cue this one acts on. Type that cue’s number. Press T to edit.',
  'Pre-wait': 'How long after the cue is started before it does anything. Press E to edit.',
  Duration: 'How long the cue takes to play or fade. Press D to edit.',
  'Post-wait': 'With auto-continue, how long after this cue starts before the next one starts. Press W to edit.',
  Then: 'What happens next: nothing; auto-continue (the next cue starts after the post-wait); or auto-follow (the next cue starts when this one ends). Press C to cycle.',
  Colour: 'Colours the cue in the list, to help you find it. It doesn’t change what the cue does.',
  Armed: 'A disarmed cue doesn’t play, but its waits still run and it still continues into the next cue.',
  Flagged: 'A reminder to come back to this cue. Flagged cues are listed in Activity. Press F to toggle.',
  Start: 'Where in the file playback starts. You can also drag the left handle on the waveform.',
  End: 'Where in the file playback ends. You can also drag the right handle on the waveform.',
  'Play count': 'How many times to play from start to end. Loop forever repeats until the cue is stopped.',
  Rate: 'Playback speed: 1 is normal, 0.5 is half speed and an octave lower, 2 is double speed and an octave higher.',
  Main: 'A fixed correction to the whole cue, after its levels. Fades don’t change it.',
  'Stop the target when done': 'Stops the target cue when this fade ends, so the fade becomes a fade-out.',
  'Levels are': 'Absolute fades to the levels set here. Relative adds or takes away this many dB from wherever the levels are.',
  'Fade rate to': 'Also change the target’s playback speed (and pitch) to this over the fade: 0.5 is half speed, 2 is double.',
  Shape: 'How the level moves over the fade’s duration.',
  Shuffle: 'Plays the cues in a random order each time the playlist starts.',
  Loop: 'Starts again from the first cue after the last one, until the playlist is stopped.',
  Crossfade: 'Fades each cue out while the next one fades in, over this time.',
  'Fade in': 'Fades the cue in from silence over this time every time it starts. 0 for no fade.',
  'Fade out': 'Fades the cue out to silence over this time before it ends. 0 for no fade.',
  Hotkey: 'A key that starts this cue at any time, wherever the playhead is.',
  'Time of day': 'Starts this cue at this time (24-hour), on the days that are lit. Only while the show is open; check the computer’s clock.',
  Timecode: 'Starts this cue when incoming timecode (MTC or LTC) reaches this frame. Its list must follow timecode.',
  MIDI: 'A MIDI note, controller or program change that starts this cue at any time.',
  'MIDI message': 'The kind of MIDI message to listen for.',
  Channel: 'The MIDI channel, or any.',
  Note: 'The note number (60 is middle C).',
  Velocity: 'Only this velocity, or any.',
  Controller: 'The controller number.',
  Value: 'Only this value, or any.',
  Program: 'The program number.',
  'Fade out and stop': 'When this cue starts, fade out and stop other cues: the ones beside it, everything in this list, or everything.',
  'Duck other audio in this list': 'Turn the other audio in this list down (or up) by this many dB while this cue plays, and back afterwards.',
  It: 'What happens if this cue is started again while it is still playing.',
  'Letting go counts too': 'Letting go of the hotkey, MIDI note or cart button counts as starting it again. With “Stops”, that makes hold-to-play.',
  'Leave the loop of': 'Which loop the target leaves: the slice it is looping now, or the whole cue.',
  'Start the next cue as it leaves': 'Start the cue after this one at the exact moment the target leaves its loop.',
  '…and stop the target there': 'Stop the target as it leaves the loop, so the next cue takes over cleanly.',
  'Load to': 'The target starts this far in the next time it is started.',
  'Start at': 'The first frame of timecode it sends.',
  'Frame rate': 'Must match what the receiving equipment expects.',
  'Cue output': 'Which output of the patch carries the timecode. Route it to a spare output, not the PA.',
  Level: 'How loud the timecode signal is. Around -12 dB is line level for most equipment.',
};
const row = (label: string, ...ctrl: (HTMLElement | string)[]) => h('div.s-row', { title: TIPS[label] ?? (label.startsWith('Output ') ? 'A fixed correction to this output, after the cue’s levels. Fades don’t change it.' : undefined) }, h('span.s-label', label), h('div.s-ctrl', ...ctrl));
const group = (title: string, ...rows: HTMLElement[]) => h('section.s-section', title ? h('div.s-head', h('h2', title)) : null, h('div.s-group', ...rows));

function text(value: string, onChange: (v: string) => void, opts: { field?: string; width?: number; placeholder?: string } = {}): HTMLInputElement {
  const f = h('input.s-field', { value, spellcheck: 'false', placeholder: opts.placeholder ?? '', dataset: opts.field ? { field: opts.field } : undefined, style: `width:${opts.width ?? 220}px` }) as HTMLInputElement;
  f.addEventListener('change', () => onChange(f.value));
  f.addEventListener('keydown', (e) => { e.stopPropagation(); if (e.key === 'Enter') f.blur(); if (e.key === 'Escape') { f.value = value; f.blur(); } });
  return f;
}
function timeInput(value: number, onChange: (v: number) => void, opts: { field?: string; disabled?: boolean } = {}): HTMLInputElement {
  const f = text(fmtTime(value), (v) => {
    const t = parseTime(v);
    if (t === undefined || t < 0) f.value = fmtTime(value);
    else onChange(t);
  }, { field: opts.field, width: 96 });
  f.classList.add('right', 'mono');
  f.disabled = !!opts.disabled;
  return f;
}

// ---- Basics -----------------------------------------------------------------------------------------------
function basics(c: Cue): HTMLElement {
  const out = h('div.s-pane');
  const numField = text(c.number, (v) => {
    const n = v.trim();
    if (n && !numberFree(n, c.id)) { numField.value = c.number; numField.classList.add('bad'); numField.title = `Cue ${n} already exists`; return; }
    setCue(c.id, { number: n });
  }, { field: 'number', width: 90 });
  const nameField = text(c.name, (v) => setCue(c.id, { name: v.trim() }), { field: 'name', placeholder: displayName({ ...c, name: '' }, store.show) });
  const rows: HTMLElement[] = [row('Number', numField), row('Name', nameField)];

  if (c.type === 'audio') {
    const file = h('span.s-path', { title: c.file ? absPath(c.file) : '' }, c.file ? c.file.split(/[\\/]/).pop()! : 'No file');
    const choose = button('Choose…', async () => {
      const f = await window.ap.pickFiles();
      if (!f[0]) return;
      setCue(c.id, { file: f[0] });
      const k = cueOf(c.id);
      if (k) void loadMedia(k);
    }, 'sm', 'Pick a different audio file for this cue');
    const reveal = button(icon('folder'), () => c.file && void window.ap.reveal(absPath(c.file)), 'sm', 'Show the file in Explorer');
    reveal.disabled = !c.file;
    rows.push(row('File', file, choose, reveal));
    const m = mediaOf(c);
    if (m) rows.push(row('Format', h('span.s-dim', `${m.channels} channel${m.channels === 1 ? '' : 's'} · ${(m.sampleRate / 1000).toFixed(1)} kHz · ${fmtTime(m.duration)}`)));
    const patches = store.show.patches.map((p) => ({ value: p.id, label: p.name }));
    rows.push(row('Output patch', popup([{ value: '', label: '(none)' }, ...patches], c.patch ?? '', (v) => setCue(c.id, (k) => {
      k.patch = v;
      const outs = store.show.patches.find((p) => p.id === v)?.outputs ?? 2;
      const ins = mediaOf(k)?.channels ?? k.levels?.inputs.length ?? 2;
      if (k.levels && k.levels.outputs.length !== outs) { const keep = k.levels.main; k.levels = defaultLevels(ins, outs); k.levels.main = keep; }
      if (k.trim) k.trim.outputs = Array(outs).fill(0);
    }), { cls: 'inline' }).el));
  }
  if (TARGETED.includes(c.type)) {
    const t = c.target ? cueById(store.show, c.target) : null;
    const tf = text(t?.number ?? '', (v) => {
      const n = findByNumber(v.trim());
      if (!n || n.id === c.id) { tf.value = t?.number ?? ''; tf.classList.add('bad'); tf.title = v.trim() ? `There's no cue ${v.trim()}` : ''; return; }
      setCue(c.id, (k) => { k.target = n.id; if (k.type === 'fade') initFade(k); });
    }, { field: 'target', width: 90, placeholder: 'Cue number' });
    rows.push(row('Target', tf, h('span.s-dim', t ? displayName(t, store.show) : 'Type a cue number')));
  }
  out.append(group('', ...rows));

  // Timing
  const dur = c.type === 'audio' ? audioDuration(c) : c.duration;
  const durField = c.type === 'fade' || c.type === 'wait' || c.type === 'timecode'
    ? timeInput(c.duration, (v) => setCue(c.id, { duration: v }), { field: 'duration' })
    : h('span.s-dim.mono', c.type === 'audio' && mediaOf(c) ? fmtTime(dur) : '–');
  const cont = popup([{ value: 'none', label: 'Do not continue' }, { value: 'continue', label: 'Auto-continue' }, { value: 'follow', label: 'Auto-follow' }], c.continueMode, (v) => setCue(c.id, { continueMode: v as ContinueMode }), { cls: 'inline' });
  out.append(group('Timing',
    row('Pre-wait', timeInput(c.preWait, (v) => setCue(c.id, { preWait: v }), { field: 'preWait' })),
    row('Duration', durField),
    row('Post-wait', timeInput(c.continueMode === 'follow' ? (Number.isFinite(dur) ? dur : 0) : c.postWait, (v) => setCue(c.id, { postWait: v }), { field: 'postWait', disabled: c.continueMode !== 'continue' })),
    row('Then', cont.el)));
  if (activeList().kind === 'cart') { cont.el.classList.add('disabled'); (cont.el.querySelector('select') as HTMLSelectElement).disabled = true; cont.el.title = 'Cues in a cart don’t continue into each other'; }
  if (c.type === 'load') out.lastElementChild!.querySelector('.s-group')!.append(row('Load to', timeInput(c.loadTime ?? 0, (v) => setCue(c.id, { loadTime: v })), h('span.s-dim', 'its target starts this far in')));

  // Look and state
  out.append(group('Cue',
    row('Colour', colours(c.color, (v) => setCue(c.id, { color: v }))),
    row('Armed', toggle(c.armed, (v) => setCue(c.id, { armed: v }), { cls: 's-switch' }).el),
    row('Flagged', toggle(c.flagged, (v) => setCue(c.id, { flagged: v }), { cls: 's-switch' }).el)));

  const notes = h('textarea.s-notes', { placeholder: 'Shown under the GO button while this cue is on standby', dataset: { field: 'notes' } }) as HTMLTextAreaElement;
  notes.value = c.notes;
  notes.addEventListener('change', () => setCue(c.id, { notes: notes.value }));
  notes.addEventListener('keydown', (e) => e.stopPropagation());
  out.append(h('section.s-section', h('div.s-head', h('h2', 'Notes')), notes));
  if (store.warnings.get(c.id)) out.prepend(h('div.insp-warn', icon('warn'), store.warnings.get(c.id)!));
  return out;
}

function batchBasics(sel: Cue[]): HTMLElement {
  const first = sel[0];
  const cont = popup([{ value: 'none', label: 'Do not continue' }, { value: 'continue', label: 'Auto-continue' }, { value: 'follow', label: 'Auto-follow' }], sel.every((c) => c.continueMode === first.continueMode) ? first.continueMode : '', (v) => setSelected((c) => (c.continueMode = v as ContinueMode)), { cls: 'inline' });
  return h('div.s-pane',
    h('p.s-cap', { style: 'margin:0 10px 12px' }, 'Changes here apply to every selected cue.'),
    group('',
      row('Pre-wait', timeInput(first.preWait, (v) => setSelected((c) => (c.preWait = v)))),
      row('Post-wait', timeInput(first.postWait, (v) => setSelected((c) => (c.postWait = v)))),
      row('Then', cont.el),
      row('Colour', colours(first.color, (v) => setSelected((c) => (c.color = v)))),
      row('Armed', toggle(sel.every((c) => c.armed), (v) => setSelected((c) => (c.armed = v)), { cls: 's-switch' }).el),
      row('Flagged', toggle(sel.every((c) => c.flagged), (v) => setSelected((c) => (c.flagged = v)), { cls: 's-switch' }).el)));
}

function colours(value: string, onChange: (v: string) => void): HTMLElement {
  return h('div.swatches', ...COLORS.map((col) => {
    const b = h('button.swatch' + (col.value === value ? '.on' : '') + (col.value ? '' : '.none'), { type: 'button', title: col.label, style: col.value ? `background:${col.css}` : '' });
    b.addEventListener('click', () => onChange(col.value));
    return b;
  }));
}

// ---- Time & loops -----------------------------------------------------------------------------------------
/** Where the waveform's cursor is, per cue (for M, Shift+I and Shift+O). */
const cursors = new Map<string, number>();

function timeTab(c: Cue): HTMLElement {
  const m = mediaOf(c);
  const out = h('div.s-pane');
  if (!m) {
    out.append(h('div.empty', c.file ? 'Loading the file…' : 'Choose a file in Basics first.'));
    return out;
  }
  out.append(waveform(c));
  const isRunning = !!runs.get(c.id);
  const prev = button([icon(isRunning ? 'stop' : 'play'), isRunning ? 'Stop' : 'Preview'], () => (runs.get(c.id) ? stopCue(c) : preview(c)), 'sm');
  prev.title = 'Play this cue on its own (V)';
  const addSlice = button([icon('plus'), 'Slice at cursor'], () => addMarker(c), 'sm', 'Split the slice under the cursor in two (M)');
  out.append(h('div.wave-bar', prev, addSlice, h('span.spacer'), h('span.caption', 'Click to place the cursor · drag the white handles to trim · drag a green marker to move it, or up off the waveform to delete it')));
  const end = c.end ?? m.duration;
  out.append(group('',
    row('Start', timeInput(c.start ?? 0, (v) => setCue(c.id, { start: Math.min(v, end - 0.01) }))),
    row('End', timeInput(end, (v) => setCue(c.id, { end: v >= m.duration ? null : Math.max(v, (c.start ?? 0) + 0.01) })), button('Whole file', () => setCue(c.id, { start: 0, end: null }), 'sm', 'Play the whole file: resets the start and end')),
    row('Play count', countField(c), toggle(!!c.loop, (v) => setCue(c.id, { loop: v }), { cls: 's-switch' }).el, h('span.s-dim', 'Loop forever')),
    row('Rate', rateField(c), h('span.s-dim', 'Changes the pitch too')),
    row('Fade in', timeInput(c.fadeIn ?? 0, (v) => setCue(c.id, { fadeIn: v }))),
    row('Fade out', timeInput(c.fadeOut ?? 0, (v) => setCue(c.id, { fadeOut: v })))));
  out.append(slicesTable(c));
  return out;
}

/** Slices of the whole file: [from, to] for each, between the markers. */
function sliceBounds(c: Cue, fileLen: number): [number, number][] {
  const marks = [...(c.slices ?? [])].sort((a, b) => a - b);
  const b = [0, ...marks, fileLen];
  return marks.length ? b.slice(0, -1).map((t, i) => [t, b[i + 1]]) : [];
}

function addMarker(c: Cue, at = cursors.get(c.id)): void {
  const m = mediaOf(c);
  if (!m || at === undefined) return;
  const marks = [...(c.slices ?? [])].sort((a, b) => a - b);
  if (marks.some((x) => Math.abs(x - at) < 0.05) || at <= 0.05 || at >= m.duration - 0.05) return;
  const i = marks.filter((x) => x < at).length; // the slice being split
  setCue(c.id, (k) => {
    const counts = [...(k.sliceCounts ?? [])];
    while (counts.length <= marks.length) counts.push(1);
    counts.splice(i + 1, 0, 1); // the right-hand part plays once
    k.slices = [...marks, at].sort((a, b) => a - b);
    k.sliceCounts = counts;
  });
}
function removeMarker(c: Cue, j: number): void {
  setCue(c.id, (k) => {
    const marks = [...(k.slices ?? [])].sort((a, b) => a - b);
    const counts = [...(k.sliceCounts ?? [])];
    while (counts.length <= marks.length) counts.push(1);
    marks.splice(j, 1);
    counts.splice(j + 1, 1); // the two slices become one, with the left one's count
    k.slices = marks;
    k.sliceCounts = counts;
  });
}

function slicesTable(c: Cue): HTMLElement {
  const m = mediaOf(c)!;
  const bounds = sliceBounds(c, m.duration);
  if (!bounds.length) return h('p.s-cap', { style: 'margin:0 10px' }, 'Add slices to loop part of the file: each slice can play a number of times, be skipped (0), or loop until a Devamp cue lets it carry on.');
  const rows = bounds.map(([a, b], i) => {
    const n = c.sliceCounts?.[i] ?? 1;
    const f = text(n < 0 ? '∞' : String(n), (v) => {
      const t = v.trim().toLowerCase();
      const val = t === '∞' || /^(inf|loop|l|∞)/.test(t) ? -1 : Math.round(Number(t));
      if (!Number.isFinite(val) || val < -1) { f.value = n < 0 ? '∞' : String(n); return; }
      setCue(c.id, (k) => {
        const counts = [...(k.sliceCounts ?? [])];
        while (counts.length < bounds.length) counts.push(1);
        counts[i] = val;
        k.sliceCounts = counts;
      });
    }, { width: 54 });
    f.classList.add('right');
    f.title = 'How many times this slice plays: a number, 0 to skip it, or ∞ (type inf) to loop it until a Devamp cue';
    const del = i ? button(icon('x'), () => removeMarker(c, i - 1), 'sm', 'Remove the marker at the start of this slice') : h('span', { style: 'width:28px' });
    const r = row(`Slice ${i + 1}`, h('span.s-dim.mono', `${fmtTime(a)} – ${fmtTime(b)}`), f, del);
    r.title = n === 0 ? 'Skipped' : n < 0 ? 'Loops until a Devamp cue (or its second trigger) lets it carry on' : `Plays ${n} time${n === 1 ? '' : 's'}`;
    return r;
  });
  return h('div',
    h('section.s-section', h('div.s-head', h('h2', 'Slices'), h('p', 'Plays: a number of times, 0 to skip, ∞ to loop until devamped.')), h('div.s-group', ...rows)),
    h('div.s-footer-actions', button('Delete all slices', () => setCue(c.id, { slices: [], sliceCounts: [] }), 'sm', 'Remove every slice marker')));
}

function countField(c: Cue): HTMLInputElement {
  const f = text(String(c.playCount ?? 1), (v) => {
    const n = Math.round(Number(v));
    if (!Number.isFinite(n) || n < 1) { f.value = String(c.playCount ?? 1); return; }
    setCue(c.id, { playCount: n });
  }, { width: 60 });
  f.classList.add('right');
  f.disabled = !!c.loop;
  return f;
}
function rateField(c: Cue): HTMLInputElement {
  const f = text(String(c.rate ?? 1), (v) => {
    const n = Number(v);
    if (!Number.isFinite(n) || n <= 0) { f.value = String(c.rate ?? 1); return; }
    setCue(c.id, { rate: Math.max(0.03, Math.min(33, n)) });
  }, { width: 60 });
  f.classList.add('right');
  return f;
}

function waveform(c: Cue): HTMLElement {
  const m = mediaOf(c)!;
  const canvas = h('canvas.wave', { tabindex: '0', title: 'M: slice at the cursor · Shift+I / Shift+O: start / end at the cursor' }) as HTMLCanvasElement;
  const wrap = h('div.wave-wrap', canvas);
  let s = c.start ?? 0;
  let e = c.end ?? m.duration;
  let marks = [...(c.slices ?? [])].sort((a, b) => a - b);
  const counts = c.sliceCounts ?? [];
  const draw = () => {
    const w = wrap.clientWidth || 600;
    const ht = 150;
    const dpr = window.devicePixelRatio || 1;
    canvas.width = w * dpr;
    canvas.height = ht * dpr;
    canvas.style.height = `${ht}px`;
    const g = canvas.getContext('2d')!;
    g.scale(dpr, dpr);
    g.fillStyle = '#111';
    g.fillRect(0, 0, w, ht);
    const X = (t: number) => (t / m.duration) * w;
    const p = m.peaks;
    const mid = ht / 2 + 6;
    const amp = ht / 2 - 10;
    // Which slice each pixel is in, to grey out skipped ones.
    const bounds = [0, ...marks, m.duration];
    const sliceOf = (t: number) => bounds.findIndex((b, i) => t >= b && t < bounds[i + 1]);
    for (let x = 0; x < w; x++) {
      const v = p[Math.floor((x / w) * p.length)] ?? 0;
      const t = (x / w) * m.duration;
      const skipped = marks.length && counts[sliceOf(t)] === 0;
      g.fillStyle = t < s || t > e || skipped ? '#3a3a3a' : '#4793f1';
      g.fillRect(x, mid - v * amp, 1, Math.max(1, v * amp * 2));
    }
    g.fillStyle = 'rgba(0,0,0,.45)';
    g.fillRect(0, 0, X(s), ht);
    g.fillRect(X(e), 0, w - X(e), ht);
    // Slice markers and counts.
    g.font = '600 11px Segoe UI, sans-serif';
    g.textAlign = 'center';
    marks.forEach((t) => {
      g.fillStyle = '#30d158';
      g.fillRect(X(t) - 1, 12, 2, ht - 12);
      g.beginPath(); g.moveTo(X(t) - 5, 12); g.lineTo(X(t) + 5, 12); g.lineTo(X(t), 19); g.fill();
    });
    if (marks.length) bounds.slice(0, -1).forEach((a, i) => {
      const n = counts[i] ?? 1;
      if (n === 1) return;
      g.fillStyle = n === 0 ? '#8c8c8c' : '#30d158';
      g.fillText(n < 0 ? '∞' : n === 0 ? 'skip' : `×${n}`, (X(a) + X(bounds[i + 1])) / 2, ht - 6);
    });
    // Built-in fade envelope.
    const fi = c.fadeIn ?? 0;
    const fo = c.fadeOut ?? 0;
    if (fi > 0 || fo > 0) {
      g.strokeStyle = '#ffd60a';
      g.lineWidth = 1.5;
      g.beginPath();
      const top = 14;
      const bot = ht - 4;
      g.moveTo(X(s), fi > 0 ? bot : top);
      g.lineTo(X(Math.min(e, s + fi * (c.rate || 1))), top);
      g.lineTo(X(Math.max(s, e - fo * (c.rate || 1))), top);
      g.lineTo(X(e), fo > 0 ? bot : top);
      g.stroke();
    }
    // Trim handles.
    g.fillStyle = '#e8e8e8';
    for (const x of [X(s), X(e)]) {
      g.fillRect(x - 1, 0, 2, ht);
      g.beginPath(); g.moveTo(x - 6, 0); g.lineTo(x + 6, 0); g.lineTo(x, 8); g.fill();
    }
    const cur = cursors.get(c.id);
    if (cur !== undefined) { g.fillStyle = 'rgba(255,255,255,.7)'; g.fillRect(X(cur), 0, 1, ht); }
    const v = runs.get(c.id)?.voice;
    if (v) { g.fillStyle = '#ffd60a'; g.fillRect(X(v.filePosition()) - 1, 0, 2, ht); }
  };
  requestAnimationFrame(draw);
  const timer = setInterval(() => { if (!canvas.isConnected) clearInterval(timer); else if (runs.get(c.id)) draw(); }, 50);
  new ResizeObserver(() => draw()).observe(wrap);
  canvas.addEventListener('mousedown', (ev) => {
    canvas.focus();
    const rect = canvas.getBoundingClientRect();
    const toT = (x: number) => Math.max(0, Math.min(m.duration, ((x - rect.left) / rect.width) * m.duration));
    const px = (t: number) => (t / m.duration) * rect.width;
    const x0 = ev.clientX - rect.left;
    const t0 = toT(ev.clientX);
    let what: 'start' | 'end' | number | null = null;
    if (Math.abs(x0 - px(s)) <= 7) what = 'start';
    else if (Math.abs(x0 - px(e)) <= 7) what = 'end';
    else { const j = marks.findIndex((t) => Math.abs(x0 - px(t)) <= 6); if (j >= 0) what = j; }
    if (what === null) { cursors.set(c.id, t0); draw(); return; }
    let gone = false;
    const move = (mv: MouseEvent) => {
      const t = toT(mv.clientX);
      if (what === 'start') s = Math.min(t, e - 0.01);
      else if (what === 'end') e = Math.max(t, s + 0.01);
      else if (typeof what === 'number') {
        gone = mv.clientY < rect.top - 20;
        marks[what] = t;
      }
      draw();
    };
    const up = () => {
      window.removeEventListener('mousemove', move);
      window.removeEventListener('mouseup', up);
      if (what === 'start' || what === 'end') setCue(c.id, { start: Math.round(s * 1000) / 1000, end: e >= m.duration - 0.0005 ? null : Math.round(e * 1000) / 1000 });
      else if (typeof what === 'number') {
        if (gone) { removeMarker(c, what); return; }
        setCue(c.id, (k) => { k.slices = [...marks].sort((x, y) => x - y); });
      }
    };
    window.addEventListener('mousemove', move);
    window.addEventListener('mouseup', up);
  });
  canvas.addEventListener('keydown', (ev) => {
    const cur = cursors.get(c.id);
    if (cur === undefined) return;
    if (ev.key.toLowerCase() === 'm' && !ev.ctrlKey) { ev.preventDefault(); ev.stopPropagation(); addMarker(c, cur); }
    else if (ev.shiftKey && ev.key.toLowerCase() === 'i') { ev.preventDefault(); ev.stopPropagation(); setCue(c.id, { start: Math.min(cur, e - 0.01) }); }
    else if (ev.shiftKey && ev.key.toLowerCase() === 'o') { ev.preventDefault(); ev.stopPropagation(); setCue(c.id, { end: cur >= m.duration ? null : Math.max(cur, s + 0.01) }); }
  });
  return wrap;
}

// ---- Triggers ---------------------------------------------------------------------------------------------
const SECOND: { value: SecondTrigger; label: string; playlist?: boolean }[] = [
  { value: 'none', label: 'Does nothing' },
  { value: 'panic', label: 'Fades out and stops' },
  { value: 'stop', label: 'Stops' },
  { value: 'restart', label: 'Stops and starts again' },
  { value: 'devamp', label: 'Devamps (leaves its loop)' },
  { value: 'next', label: 'Plays the next cue', playlist: true },
  { value: 'previous', label: 'Plays the previous cue', playlist: true },
];

function triggersTab(c: Cue): HTMLElement {
  const out = h('div.s-pane');
  // Hotkey: click, then press the key.
  const hk = h('button.btn.sm.hotkey', { type: 'button', title: 'Click, then press the key (with Ctrl, Alt or Shift if you like). Esc cancels.' }, c.hotkey || 'Set…') as HTMLButtonElement;
  hk.addEventListener('click', () => {
    hk.textContent = 'Press a key…';
    hk.classList.add('listening');
    const on = (e: KeyboardEvent) => {
      e.preventDefault();
      e.stopPropagation();
      if (e.key === 'Escape') return done();
      const combo = keyCombo(e);
      if (!combo) return; // a modifier on its own: keep waiting
      if (RESERVED_KEYS.has(combo)) { hk.textContent = `${combo} runs the show — pick another`; return; }
      setCue(c.id, { hotkey: combo });
      done();
    };
    const done = () => { window.removeEventListener('keydown', on, true); hk.classList.remove('listening'); hk.textContent = cueOf(c.id)?.hotkey || 'Set…'; };
    window.addEventListener('keydown', on, true);
  });
  const hkClear = button('Clear', () => setCue(c.id, { hotkey: '' }), 'sm', 'Remove the hotkey');
  hkClear.disabled = !c.hotkey;
  const clash = c.hotkey && /^[VPSLNQOTEDWCF[\]]$/.test(c.hotkey) ? h('span.s-warn', { title: 'This key also does something in the app; the hotkey wins' }, 'also a shortcut') : null;

  // MIDI: capture the next message, or type it in.
  const midi = c.midi;
  const capture = button([icon('bolt'), 'Capture'], () => {
    capture.textContent = 'Send a MIDI message…';
    captureMidi((t) => setCue(c.id, { midi: t }));
  }, 'sm', 'Click, then play the note or move the control on your MIDI device');
  const midiClear = button('Clear', () => { captureMidi(null); setCue(c.id, { midi: null }); }, 'sm', 'Remove the MIDI trigger');
  midiClear.disabled = !midi;
  const setMidi = (fn: (t: MidiTrigger) => void) => setCue(c.id, (k) => { const t = { ...(k.midi ?? { kind: 'note', channel: 0, num: 60, value: null }) } as MidiTrigger; fn(t); k.midi = t; });
  const kind = popup([{ value: 'note', label: 'Note' }, { value: 'cc', label: 'Control change' }, { value: 'pc', label: 'Program change' }], midi?.kind ?? 'note', (v) => setMidi((t) => (t.kind = v as MidiTrigger['kind'])), { cls: 'inline' });
  const numIn = (v: number | null, set: (n: number | null) => void, any: boolean, tip: string) => {
    const f = text(v === null ? 'any' : String(v), (x) => {
      const t = x.trim().toLowerCase();
      if (any && (t === '' || t === 'any')) return set(null);
      const n = Math.round(Number(t));
      if (Number.isFinite(n) && n >= 0 && n <= 127) set(n); else f.value = v === null ? 'any' : String(v);
    }, { width: 50 });
    f.classList.add('right');
    f.title = tip;
    return f;
  };
  const midiRows = midi ? [
    row('MIDI message', kind.el),
    row('Channel', numIn(midi.channel || null, (n) => setMidi((t) => (t.channel = n === null ? 0 : Math.max(1, Math.min(16, n)))), true, '1 to 16, or any')),
    row(midi.kind === 'note' ? 'Note' : midi.kind === 'cc' ? 'Controller' : 'Program', numIn(midi.num, (n) => setMidi((t) => (t.num = n ?? 0)), false, '0 to 127')),
    ...(midi.kind === 'pc' ? [] : [row(midi.kind === 'note' ? 'Velocity' : 'Value', numIn(midi.value, (n) => setMidi((t) => (t.value = n)), true, '0 to 127, or any'))]),
  ] : [];
  // Clock: a time of day, on some days.
  const wc = c.wallClock;
  const clock = text(wc?.time ?? '', (v) => {
    const t = v.trim();
    if (!t) return setCue(c.id, { wallClock: null });
    const m = /^(\d{1,2}):(\d{2})(?::(\d{2}))?$/.exec(t);
    if (!m || Number(m[1]) > 23 || Number(m[2]) > 59 || Number(m[3] ?? 0) > 59) { clock.value = wc?.time ?? ''; clock.classList.add('bad'); return; }
    const time = `${m[1].padStart(2, '0')}:${m[2]}:${(m[3] ?? '00')}`;
    setCue(c.id, { wallClock: { time, days: wc?.days ?? [] } });
  }, { width: 80, placeholder: 'HH:MM:SS' });
  clock.classList.add('mono', 'right');
  const days = h('div.days', ...['S', 'M', 'T', 'W', 'T', 'F', 'S'].map((d, i) => {
    const on = !!wc && (wc.days.length === 0 || wc.days.includes(i));
    const b = h('button.day' + (on ? '.on' : ''), { type: 'button', title: ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'][i] }, d) as HTMLButtonElement;
    b.disabled = !wc;
    b.addEventListener('click', () => setCue(c.id, (k) => {
      if (!k.wallClock) return;
      let ds = k.wallClock.days.length ? [...k.wallClock.days] : [0, 1, 2, 3, 4, 5, 6];
      ds = ds.includes(i) ? ds.filter((x) => x !== i) : [...ds, i].sort();
      k.wallClock.days = ds.length === 7 ? [] : ds;
    }));
    return b;
  }));
  // Timecode: only for lists that follow it.
  const follows = listFollowsTimecode(store.show.lists.find((l) => [...walkCues(l.cues)].some((k) => k.id === c.id)));
  const tcField = text(c.timecode ?? '', (v) => {
    const t = v.trim();
    if (t && parseTc(t) === null) { tcField.value = c.timecode ?? ''; tcField.classList.add('bad'); return; }
    setCue(c.id, { timecode: t || undefined });
  }, { width: 104, placeholder: 'HH:MM:SS:FF' });
  tcField.classList.add('mono', 'right');
  out.append(group('Start this cue from',
    row('Hotkey', hk, ...(clash ? [clash] : []), hkClear),
    row('MIDI', h('span.s-dim', describeMidi(midi) || (midiInputs.length ? `${midiInputs.length} input${midiInputs.length === 1 ? '' : 's'} connected` : midiProblem() || 'No MIDI inputs')), capture, midiClear),
    ...midiRows,
    row('Time of day', clock, days),
    row('Timecode', tcField, h('span.s-dim', follows ? 'this list follows timecode' : 'turn on Timecode for this list (right-click it)'))));

  // When it starts.
  const fo = c.fadeOthers;
  const scope = popup([{ value: '', label: 'Nothing else' }, { value: 'peers', label: 'Cues beside it' }, { value: 'list', label: 'This list' }, { value: 'all', label: 'Everything' }], fo?.scope ?? '', (v) => setCue(c.id, { fadeOthers: v ? { scope: v as 'peers', time: fo?.time ?? 1 } : null }), { cls: 'inline' });
  const dk = c.duck;
  const duckDb = levelField(dk?.db ?? -10, (v) => setCue(c.id, { duck: { db: v ?? -60, time: dk?.time ?? 1 } }), { disabled: !dk });
  out.append(group('When it starts',
    row('Fade out and stop', scope.el, timeInput(fo?.time ?? 1, (v) => setCue(c.id, { fadeOthers: { scope: fo?.scope ?? 'list', time: v } }), { disabled: !fo })),
    row('Duck other audio in this list', toggle(!!dk, (v) => setCue(c.id, { duck: v ? { db: -10, time: 1 } : null }), { cls: 's-switch' }).el, duckDb.el, timeInput(dk?.time ?? 1, (v) => setCue(c.id, { duck: { db: dk?.db ?? -10, time: v } }), { disabled: !dk }))));

  // Started again while it plays.
  const isPlaylist = c.type === 'group' && c.mode === 'playlist';
  const second = popup(SECOND.filter((x) => !x.playlist || isPlaylist).map((x) => ({ value: x.value, label: x.label })), c.second ?? 'none', (v) => setCue(c.id, { second: v as SecondTrigger }), { cls: 'inline' });
  out.append(group('Started again while it plays',
    row('It', second.el),
    row('Letting go counts too', toggle(!!c.secondOnRelease, (v) => setCue(c.id, { secondOnRelease: v }), { cls: 's-switch' }).el, h('span.s-dim', 'hotkey, MIDI note or cart button'))));
  return out;
}

// ---- Timecode ---------------------------------------------------------------------------------------------
function timecodeTab(c: Cue): HTMLElement {
  const t = c.ltc ?? { start: '01:00:00:00', fps: 25, output: 1, level: -12 };
  const set = (fn: (x: typeof t) => void) => setCue(c.id, (k) => { k.ltc = { ...t }; fn(k.ltc); });
  const startF = text(t.start, (v) => {
    if (parseTc(v) === null) { startF.value = t.start; startF.classList.add('bad'); return; }
    set((x) => (x.start = v.trim()));
  }, { width: 110, placeholder: 'HH:MM:SS:FF' });
  startF.classList.add('mono', 'right');
  const fps = popup([24, 25, 29.97, 30].map((f) => ({ value: String(f), label: f === 29.97 ? '29.97 drop frame' : `${f} fps` })), String(t.fps), (v) => set((x) => (x.fps = Number(v))), { cls: 'inline' });
  const p = store.show.patches.find((x) => x.id === c.patch);
  const patches = popup([{ value: '', label: '(none)' }, ...store.show.patches.map((x) => ({ value: x.id, label: x.name }))], c.patch ?? '', (v) => setCue(c.id, { patch: v }), { cls: 'inline' });
  const outs = popup(Array.from({ length: p?.outputs ?? 2 }, (_, o) => ({ value: String(o + 1), label: p?.names[o] || String(o + 1) })), String(t.output), (v) => set((x) => (x.output = Number(v))), { cls: 'inline' });
  const lvl = levelField(t.level, (v) => set((x) => (x.level = v ?? store.show.settings.minDb)));
  return h('div.s-pane',
    h('p.s-cap', { style: 'margin:0 10px 12px' }, 'Sends SMPTE linear timecode (LTC) as audio, for lighting desks, video servers and anything else that follows timecode. It runs for the cue’s duration (Basics), or until it’s stopped if that’s 0.'),
    group('',
      row('Start at', startF),
      row('Frame rate', fps.el),
      row('Output patch', patches.el),
      row('Cue output', outs.el),
      row('Level', lvl.el, h('span.s-dim', 'keep it at line level'))));
}

// ---- Devamp -----------------------------------------------------------------------------------------------
function devampTab(c: Cue): HTMLElement {
  const d = c.devamp ?? { mode: 'slice', startNext: false, stopTarget: false };
  const set = (fn: (x: typeof d) => void) => setCue(c.id, (k) => { k.devamp = { ...d }; fn(k.devamp); });
  const mode = popup([{ value: 'slice', label: 'The slice that’s looping' }, { value: 'cue', label: 'The whole cue' }], d.mode, (v) => set((x) => (x.mode = v as 'slice')), { cls: 'inline' });
  return h('div.s-pane',
    h('p.s-cap', { style: 'margin:0 10px 12px' }, 'When this runs, the target carries on to the end of the loop it is in, then plays on instead of going round again.'),
    group('',
      row('Leave the loop of', mode.el),
      row('Start the next cue as it leaves', toggle(d.startNext, (v) => set((x) => (x.startNext = v)), { cls: 's-switch' }).el),
      row('…and stop the target there', toggle(d.stopTarget, (v) => set((x) => (x.stopTarget = v)), { cls: 's-switch', disabled: !d.startNext }).el)));
}

// ---- Levels -----------------------------------------------------------------------------------------------
function outNames(patchId: string | undefined, n: number): string[] {
  const p = store.show.patches.find((x) => x.id === patchId);
  return Array.from({ length: n }, (_, o) => p?.names[o] || String(o + 1));
}
function deadOut(patchId: string | undefined, o: number): boolean {
  const p = store.show.patches.find((x) => x.id === patchId);
  if (!p) return true;
  return !Object.entries(p.routing).some(([k, v]) => k.startsWith(`${o},`) && v !== null);
}
function keyGet(l: Levels, key: string): Db | undefined {
  if (key === 'main') return l.main;
  const [kind, rest] = key.split(':');
  if (kind === 'in') return l.inputs[Number(rest)];
  if (kind === 'out') return l.outputs[Number(rest)];
  return l.cross[rest] ?? null;
}
function keySet(l: Levels, key: string, v: Db): void {
  if (key === 'main') { l.main = v; return; }
  const [kind, rest] = key.split(':');
  if (kind === 'in') l.inputs[Number(rest)] = v;
  else if (kind === 'out') l.outputs[Number(rest)] = v;
  else if (v === null) delete l.cross[rest];
  else l.cross[rest] = v;
}

function levelsTab(c: Cue): HTMLElement {
  const m = mediaOf(c);
  const lv = c.levels ?? emptyLevels(0, 0);
  const ins = lv.inputs.length || m?.channels || 0;
  if (!ins) return h('div.s-pane', h('div.empty', 'Choose a file in Basics first.'));
  const names = (c as Cue & { inputNames?: string[] }).inputNames ?? [];
  const mx = matrix({
    rows: Array.from({ length: ins }, (_, i) => names[i] || (ins === 2 ? ['Left', 'Right'][i] : `Ch ${i + 1}`)),
    cols: outNames(c.patch, lv.outputs.length),
    get: (k) => keyGet(lv, k),
    set: (k, v) => { setCue(c.id, (x) => x.levels && keySet(x.levels, k, v)); liveLevel(c, k, v); },
    live: (k, v) => liveLevel(c, k, v),
    deadCol: (o) => deadOut(c.patch, o),
  });
  return h('div.s-pane',
    h('div.lv-actions',
      button('Default levels', () => setCue(c.id, (x) => { const keep = x.levels!; x.levels = defaultLevels(keep.inputs.length, keep.outputs.length); }), 'sm', 'Put every level back to 0 dB, with each file channel going to its own output'),
      button('All silent', () => setCue(c.id, (x) => { if (x.levels) { x.levels.main = null; x.levels.cross = {}; } }), 'sm', 'Set the main level and every crosspoint to -inf, for a cue that will be faded in'),
      h('span.spacer'),
      h('span.caption', 'Type a level, drag up or down, Alt-click for 0 / -inf. Changes are heard at once.')),
    mx);
}

function trimTab(c: Cue): HTMLElement {
  const t = c.trim ?? { main: 0, outputs: [] };
  const n = c.levels?.outputs.length ?? 0;
  const names = outNames(c.patch, n);
  const field = (v: number, set: (x: number) => void) => levelField(v, (x) => {
    set(x ?? store.show.settings.minDb);
    liveTrim(cueOf(c.id)!);
  }).el;
  return h('div.s-pane',
    h('p.s-cap', { style: 'margin:0 10px 12px' }, "Trims are fixed corrections after the levels. Fades don't change them."),
    group('',
      row('Main', field(t.main, (x) => setCue(c.id, (k) => { k.trim = { ...(k.trim ?? { outputs: [] }), main: x }; }))),
      ...names.map((nm, o) => row(`Output ${nm}`, field(t.outputs[o] ?? 0, (x) => setCue(c.id, (k) => { const tt = k.trim ?? { main: 0, outputs: [] }; tt.outputs[o] = x; k.trim = tt; }))))));
}

// ---- Fade -------------------------------------------------------------------------------------------------
function fadeTab(c: Cue): HTMLElement {
  const f = c.fade!;
  const target = c.target ? cueById(store.show, c.target) : null;
  const out = h('div.s-pane');
  const stopT = toggle(f.stopWhenDone, (v) => setCue(c.id, (k) => (k.fade!.stopWhenDone = v)), { cls: 's-switch' });
  const mode = segmented([{ value: 'abs', label: 'Absolute', title: 'Fade to exactly the levels set here' }, { value: 'rel', label: 'Relative', title: 'Add or take away this many dB from wherever the levels are' }], f.relative ? 'rel' : 'abs', (v) => setCue(c.id, (k) => (k.fade!.relative = v === 'rel')), 'sm');
  out.append(group('',
    row('Stop the target when done', stopT.el),
    row('Levels are', mode.el),
    rateRow(c)));
  if (!target) { out.append(h('div.empty', 'Set a target cue in Basics.')); return out; }
  if (target.type !== 'audio') {
    out.append(h('p.s-cap', { style: 'margin:0 10px' }, `Fades the main level of every audio cue in ${displayName(target, store.show)}.`));
  }
  const lv = f.levels.inputs.length ? f.levels : target.levels ?? defaultLevels(2, 2);
  const ins = target.type === 'audio' ? lv.inputs.length : 0;
  out.append(h('div.lv-actions',
    button('Set from target', () => setCue(c.id, (k) => { const t = cueById(store.show, k.target); if (t?.levels) k.fade!.levels = JSON.parse(JSON.stringify(t.levels)); }), 'sm', 'Copy the target cue’s levels into this fade, to start from'),
    button('Fade main to silent', () => setCue(c.id, (k) => { k.fade!.levels.main = null; k.fade!.active = { main: true }; }), 'sm', 'Fade only the main level, down to -inf'),
    button('Clear', () => setCue(c.id, (k) => (k.fade!.active = {})), 'sm', 'Make nothing fade, so you can pick the levels again'),
    h('span.spacer'),
    h('span.caption', 'Only the levels with a blue dot change.')));
  out.append(matrix({
    rows: Array.from({ length: ins }, (_, i) => (ins === 2 ? ['Left', 'Right'][i] : `Ch ${i + 1}`)),
    cols: target.type === 'audio' ? outNames(target.patch, lv.outputs.length) : [],
    get: (k) => keyGet(lv, k),
    set: (k, v) => setCue(c.id, (x) => {
      if (!x.fade!.levels.inputs.length && target.levels) x.fade!.levels = JSON.parse(JSON.stringify(target.levels));
      keySet(x.fade!.levels, k, v);
      x.fade!.active[k] = true;
    }),
    active: (k) => !!f.active[k],
    toggle: (k) => setCue(c.id, (x) => {
      if (!x.fade!.levels.inputs.length && target.levels) x.fade!.levels = JSON.parse(JSON.stringify(target.levels));
      x.fade!.active[k] = !x.fade!.active[k];
    }),
    mainLabel: f.relative ? 'Main ±' : 'Main',
  }));
  return out;
}

/** Fade the target's playback rate too (and with it the pitch). */
function rateRow(c: Cue): HTMLElement {
  const f = c.fade!;
  const on = f.rate !== undefined && f.rate !== null;
  const field = text(String(on ? f.rate : 1), (v) => {
    const n = Number(v);
    if (!Number.isFinite(n) || n <= 0) { field.value = String(f.rate ?? 1); return; }
    setCue(c.id, (k) => (k.fade!.rate = Math.max(0.03, Math.min(33, n))));
  }, { width: 60 });
  field.classList.add('right');
  field.disabled = !on;
  return row('Fade rate to', toggle(on, (v) => setCue(c.id, (k) => (k.fade!.rate = v ? (k.fade!.rate ?? 1) : null)), { cls: 's-switch' }).el, field, h('span.s-dim', '1 is normal speed'));
}

function curveTab(c: Cue): HTMLElement {
  const f = c.fade!;
  const seg = segmented([
    { value: 's', label: 'S-curve', title: 'Starts and ends gently. Sounds the most natural for most fades' },
    { value: 'linear', label: 'Linear', title: 'Changes by the same number of dB every second' },
    { value: 'power', label: 'Equal power', title: 'Keeps crossfades from dipping in the middle' },
    { value: 'custom', label: 'Drawn', title: 'Draw your own curve' },
  ], f.shape, (v) => setCue(c.id, (k) => {
    k.fade!.shape = v as CurveShape;
    // Start a drawn curve from the S-curve's shape.
    if (v === 'custom' && !k.fade!.custom?.length) k.fade!.custom = [{ t: 0.25, v: 0.15 }, { t: 0.5, v: 0.5 }, { t: 0.75, v: 0.85 }];
  }), 'sm');
  const editing = f.shape === 'custom';
  const W = 360, H = 200, PAD = 12;
  const cv = h('canvas.curve', { tabindex: '0', title: editing ? 'Click to add a point, drag a point to move it, double-click or Delete to remove it' : 'Choose Drawn to draw your own curve' }) as HTMLCanvasElement;
  let pts = (f.custom ?? []).map((p) => ({ ...p }));
  let sel = -1;
  const X = (t: number) => PAD + t * (W - 2 * PAD);
  const Y = (v: number) => H - PAD - v * (H - 2 * PAD);
  const progress = (t: number) => {
    if (f.shape === 'custom') return customProgress(t, pts);
    if (f.shape === 's') return (1 - Math.cos(Math.PI * t)) / 2;
    if (f.shape === 'power') return Math.sin((t * Math.PI) / 2);
    return t;
  };
  const draw = () => {
    const dpr = window.devicePixelRatio || 1;
    cv.width = W * dpr; cv.height = H * dpr; cv.style.width = `${W}px`; cv.style.height = `${H}px`;
    const g = cv.getContext('2d')!;
    g.scale(dpr, dpr);
    g.fillStyle = '#1c1c1c'; g.fillRect(0, 0, W, H);
    g.strokeStyle = 'rgba(255,255,255,.07)'; g.lineWidth = 1;
    for (let i = 1; i < 4; i++) { g.beginPath(); g.moveTo(X(i / 4), PAD); g.lineTo(X(i / 4), H - PAD); g.moveTo(PAD, Y(i / 4)); g.lineTo(W - PAD, Y(i / 4)); g.stroke(); }
    g.strokeStyle = '#ffd60a'; g.lineWidth = 2; g.beginPath();
    for (let i = 0; i <= 120; i++) { const t = i / 120; const x = X(t); const y = Y(progress(t)); if (i) g.lineTo(x, y); else g.moveTo(x, y); }
    g.stroke();
    if (!editing) return;
    pts.forEach((p, i) => {
      g.fillStyle = i === sel ? '#4793f1' : '#e8e8e8';
      g.beginPath(); g.arc(X(p.t), Y(p.v), 5, 0, Math.PI * 2); g.fill();
    });
  };
  const save = () => setCue(c.id, (k) => { k.fade!.custom = pts.map((p) => ({ t: Math.round(p.t * 1000) / 1000, v: Math.round(p.v * 1000) / 1000 })); });
  if (editing) {
    const at = (e: MouseEvent) => {
      const r = cv.getBoundingClientRect();
      return { t: Math.min(0.99, Math.max(0.01, (e.clientX - r.left - PAD) / (W - 2 * PAD))), v: Math.min(1, Math.max(0, (H - PAD - (e.clientY - r.top)) / (H - 2 * PAD))) };
    };
    const near = (e: MouseEvent) => {
      const r = cv.getBoundingClientRect();
      return pts.findIndex((p) => Math.hypot(X(p.t) - (e.clientX - r.left), Y(p.v) - (e.clientY - r.top)) < 8);
    };
    cv.addEventListener('mousedown', (e) => {
      cv.focus();
      sel = near(e);
      if (sel < 0) { pts.push(at(e)); sel = pts.length - 1; }
      draw();
      const move = (m: MouseEvent) => { pts[sel] = at(m); draw(); };
      const up = () => { window.removeEventListener('mousemove', move); window.removeEventListener('mouseup', up); save(); };
      window.addEventListener('mousemove', move);
      window.addEventListener('mouseup', up);
    });
    cv.addEventListener('dblclick', (e) => { const i = near(e); if (i >= 0) { pts.splice(i, 1); sel = -1; save(); } });
    cv.addEventListener('keydown', (e) => {
      e.stopPropagation();
      if ((e.key === 'Delete' || e.key === 'Backspace') && sel >= 0) { pts.splice(sel, 1); sel = -1; save(); }
    });
  }
  requestAnimationFrame(draw);
  return h('div.s-pane',
    group('', row('Shape', seg.el)),
    h('div.curve-wrap', cv,
      h('div.caption', 'Across: the fade’s duration. Up: how far through the change. Falling fades use the same shape.'),
      editing ? button('Start again', () => { pts = [{ t: 0.25, v: 0.15 }, { t: 0.5, v: 0.5 }, { t: 0.75, v: 0.85 }]; save(); }, 'sm', 'Go back to an S-curve to draw from') : h('span')),
    h('p.s-cap', { style: 'margin:8px 10px' }, editing
      ? 'Click to add a point, drag to move it, and double-click (or select it and press Delete) to remove it.'
      : 'S-curve sounds the most natural for most fades. Equal power keeps crossfades from dipping in the middle. Drawn lets you draw your own.'));
}

// ---- Group ------------------------------------------------------------------------------------------------
const MODES: { value: GroupMode; label: string; info: string }[] = [
  { value: 'timeline', label: 'Timeline', info: 'Starts every cue in the group together; each waits its own pre-wait.' },
  { value: 'startFirst', label: 'Start first', info: 'Starts the first cue (and anything it continues into); GO then moves past the group.' },
  { value: 'enter', label: 'Step through', info: 'Just organises the list: each GO starts the next cue inside the group.' },
  { value: 'playlist', label: 'Playlist', info: 'Plays the cues one after another, with optional shuffle, loop and crossfade.' },
];
function groupTab(c: Cue): HTMLElement {
  const pl = c.playlist ?? { loop: false, shuffle: false, crossfade: false, crossfadeTime: 2 };
  const out = h('div.s-pane');
  const modes = h('div.mode-list', ...MODES.map((m) => {
    const b = h('button.mode-card' + (c.mode === m.value ? '.on' : ''), { type: 'button', title: m.info }, h('strong', m.label), h('span.caption', m.info));
    b.addEventListener('click', () => setCue(c.id, { mode: m.value }));
    return b;
  }));
  out.append(modes);
  if (c.mode === 'playlist') {
    const set = (fn: (p: typeof pl) => void) => setCue(c.id, (k) => { k.playlist = { ...pl }; fn(k.playlist); });
    out.append(group('Playlist',
      row('Shuffle', toggle(pl.shuffle, (v) => set((p) => (p.shuffle = v)), { cls: 's-switch' }).el),
      row('Loop', toggle(pl.loop, (v) => set((p) => (p.loop = v)), { cls: 's-switch' }).el),
      row('Crossfade', toggle(pl.crossfade, (v) => set((p) => (p.crossfade = v)), { cls: 's-switch' }).el, timeInput(pl.crossfadeTime, (v) => set((p) => (p.crossfadeTime = v)), { disabled: !pl.crossfade }))));
  }
  return out;
}
