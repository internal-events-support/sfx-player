// Editing tools in sheets: renumber the selected cues, and paste chosen properties from a copied cue.
import { cueLabel } from '../../shared/types';
import { button, h } from '@neriftafu/app-core/ui/kit';
import { edit, PASTE_GROUPS, pasteProperties, renumber, selected, store } from '../store';
import { audioInputs } from '../engine/triggers';

function sheet(title: string, body: HTMLElement, okLabel: string, onOk: () => string | void): void {
  const err = h('p.s-warn', { style: 'margin:0 0 10px' });
  err.hidden = true;
  const close = () => { layer.remove(); document.removeEventListener('keydown', keys, true); };
  const ok = () => {
    const problem = onOk();
    if (problem) { err.textContent = problem; err.hidden = false; return; }
    close();
  };
  const keys = (e: KeyboardEvent) => {
    if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); close(); }
    else if (e.key === 'Enter' && !(e.target instanceof HTMLButtonElement)) { e.preventDefault(); e.stopPropagation(); ok(); }
  };
  const layer = h('div.sheet-layer', h('div.sheet.tool-sheet', h('h3', title), body, err,
    h('div.actions', button('Cancel', close), button(okLabel, ok, 'primary'))));
  layer.addEventListener('mousedown', (e) => { if (e.target === layer) close(); });
  document.addEventListener('keydown', keys, true);
  document.body.append(layer);
  layer.querySelector<HTMLInputElement>('input')?.focus();
}

const field = (label: string, value: string, tip: string, width = 90) => {
  const f = h('input.s-field', { value, style: `width:${width}px`, title: tip, spellcheck: 'false' }) as HTMLInputElement;
  return { f, row: h('label.ts-row', { title: tip }, h('span', label), f) };
};

/** Ctrl+R: number the selected cues in order. */
export function renumberSheet(): void {
  const sel = selected();
  if (!sel.length) return;
  const first = Number(sel[0].number);
  const from = field('Start at', Number.isFinite(first) && sel[0].number ? String(first) : '1', 'The first selected cue gets this number');
  const by = field('Count up by', '1', 'Each following cue’s number goes up by this (decimals are fine)');
  const pre = field('Before', '', 'Text before each number, e.g. “SQ”', 120);
  const suf = field('After', '', 'Text after each number', 120);
  sheet(`Renumber ${sel.length} cue${sel.length === 1 ? '' : 's'}`,
    h('div.ts-body', from.row, by.row, pre.row, suf.row, h('p.caption', 'Numbers already used by other cues are skipped.')),
    'Renumber', () => {
      const a = Number(from.f.value);
      const b = Number(by.f.value);
      if (!Number.isFinite(a) || !Number.isFinite(b) || b <= 0) return 'Start at and Count up by need to be numbers, and Count up by more than 0.';
      renumber(a, b, pre.f.value.trim(), suf.f.value.trim());
    });
}

/** Whether a list follows incoming MIDI timecode, at what frame rate, and what happens when it stops. */
export async function timecodeSheet(listId: string): Promise<void> {
  const l = store.show.lists.find((x) => x.id === listId);
  if (!l) return;
  const t = l.timecode ?? { enabled: false, fps: 25, onStop: 'continue' as const };
  const inputs = await audioInputs();
  const source = h('select.s-field', {}, h('option', { value: 'mtc' }, 'MIDI timecode (MTC)'), h('option', { value: 'ltc' }, 'Audio timecode (LTC)')) as HTMLSelectElement;
  source.value = t.source ?? 'mtc';
  const dev = h('select.s-field', {}, ...inputs.map((i) => h('option', { value: i.id }, i.label))) as HTMLSelectElement;
  dev.value = t.ltcDevice ?? '';
  const chan = h('input.s-field.right', { value: String(t.ltcChannel ?? 1), style: 'width:50px' }) as HTMLInputElement;
  const ltcRows = h('div.ts-body', h('label.ts-row', { title: 'The audio input the LTC comes in on' }, h('span', 'LTC input'), dev), h('label.ts-row', { title: 'Which channel of that input carries the LTC' }, h('span', 'Channel'), chan));
  const showLtc = () => (ltcRows.hidden = source.value !== 'ltc');
  source.addEventListener('change', showLtc);
  showLtc();
  const on = h('input', { type: 'checkbox' }) as HTMLInputElement;
  on.checked = t.enabled;
  const fps = h('select.s-field', {}, ...[24, 25, 29.97, 30].map((f) => h('option', { value: String(f) }, f === 29.97 ? '29.97 drop frame' : `${f} fps`))) as HTMLSelectElement;
  fps.value = String(t.fps);
  const stop = h('select.s-field', {}, h('option', { value: 'continue' }, 'Keep playing'), h('option', { value: 'pause' }, 'Pause them'), h('option', { value: 'stop' }, 'Stop them')) as HTMLSelectElement;
  stop.value = t.onStop;
  sheet(`Timecode for ${l.name}`,
    h('div.ts-body',
      h('label.check.ts-check', on, 'Follow incoming timecode'),
      h('label.ts-row', { title: 'Where the timecode comes from' }, h('span', 'Source'), source),
      ltcRows,
      h('label.ts-row', { title: 'Must match what the timecode source sends' }, h('span', 'Frame rate'), fps),
      h('label.ts-row', { title: 'What happens to cues timecode started when it stops for more than a second' }, h('span', 'When timecode stops, cues it started'), stop),
      h('p.caption', 'Give cues a Timecode time in their Triggers tab. Cues start when timecode runs through their time; jumping past a time starts nothing. To send timecode, use a Timecode cue.')),
    'Done', () => {
      edit((s) => { const x = s.lists.find((k) => k.id === listId); if (x) x.timecode = { enabled: on.checked, fps: Number(fps.value), onStop: stop.value as 'continue', source: source.value as 'mtc', ltcDevice: dev.value, ltcChannel: Math.max(1, Math.round(Number(chan.value) || 1)) }; });
    });
}

let lastGroups = ['levels'];
/** Ctrl+Shift+V: paste chosen properties of the copied cue onto the selected cues. */
export function pastePropertiesSheet(): void {
  const src = store.clip[0];
  const sel = selected();
  if (!src || !sel.length) return;
  const boxes = PASTE_GROUPS.filter((g) => !g.types || g.types.includes(src.type)).map((g) => {
    const input = h('input', { type: 'checkbox' }) as HTMLInputElement;
    input.checked = lastGroups.includes(g.id);
    input.dataset.id = g.id;
    const applies = sel.filter((c) => !g.types || g.types.includes(c.type)).length;
    return h('label.check.ts-check', { title: applies < sel.length ? `Only ${applies} of the selected cues have these` : '' }, input, g.label);
  });
  sheet(`Paste from ${cueLabel(src, store.show)}`,
    h('div.ts-body', h('p.caption', `Onto ${sel.length} selected cue${sel.length === 1 ? '' : 's'}:`), ...boxes),
    'Paste', () => {
      const ids = boxes.map((b) => b.querySelector('input')!).filter((i) => i.checked).map((i) => i.dataset.id!);
      if (!ids.length) return 'Tick at least one.';
      lastGroups = ids;
      pasteProperties(ids);
    });
}
