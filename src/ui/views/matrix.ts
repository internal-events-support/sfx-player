// Level fields and the matrix mixer grid (cue levels, fade levels, patch routing).
import { fmtDb, parseDb, type Db } from '../../shared/types';
import { h } from '@neriftafu/app-core/ui/kit';
import { store } from '../store';

/**
 * A dB field. Type a level (no sign means negative, "+" boosts, blank is -inf), drag up/down to change it,
 * or Alt-click to switch between 0 and -inf.
 */
export function levelField(value: Db, onChange: (v: Db) => void, opts: { onLive?: (v: Db) => void; cls?: string; disabled?: boolean } = {}) {
  const input = h('input.lvl', { type: 'text', spellcheck: 'false' }) as HTMLInputElement;
  if (opts.cls) input.className += ' ' + opts.cls;
  input.disabled = !!opts.disabled;
  let cur = value;
  const show = (v: Db) => {
    input.value = v === null ? '' : fmtDb(v);
    input.placeholder = '-inf';
    input.classList.toggle('silent', v === null);
  };
  show(value);
  const commit = (v: Db) => {
    cur = v;
    show(v);
    onChange(v);
  };
  input.addEventListener('change', () => {
    const v = parseDb(input.value, store.show.settings);
    if (v === undefined) show(cur);
    else commit(v);
  });
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') input.blur();
    if (e.key === 'Escape') { show(cur); input.blur(); }
    e.stopPropagation();
  });
  // Drag to change: 1 dB per 3 px (Shift: 0.1 dB).
  input.addEventListener('mousedown', (e) => {
    if (input.disabled) return;
    if (e.altKey) {
      e.preventDefault();
      commit(cur === null ? 0 : null);
      return;
    }
    if (document.activeElement === input) return;
    const y0 = e.clientY;
    const s = store.show.settings;
    const start = cur === null ? s.minDb : cur;
    let moved = false;
    let v: Db = cur;
    const move = (m: MouseEvent) => {
      const dy = y0 - m.clientY;
      if (!moved && Math.abs(dy) < 3) return;
      moved = true;
      m.preventDefault();
      const step = m.shiftKey ? 0.1 : 1 / 3;
      let n = Math.round((start + dy * step) * 10) / 10;
      n = Math.min(Math.max(n, s.minDb), cur !== null && cur > 0 ? s.maxDb : Math.max(0, start));
      v = n <= s.minDb ? null : n;
      show(v);
      opts.onLive?.(v);
    };
    const up = () => {
      window.removeEventListener('mousemove', move);
      window.removeEventListener('mouseup', up);
      if (moved) commit(v);
      else input.focus();
    };
    window.addEventListener('mousemove', move);
    window.addEventListener('mouseup', up);
    e.preventDefault();
  });
  return {
    el: input,
    set(v: Db) {
      cur = v;
      if (document.activeElement !== input) show(v);
    },
  };
}

export interface MatrixSpec {
  /** Row labels (inputs), column labels (outputs). */
  rows: string[];
  cols: string[];
  /** "main", "in:i", "out:o", "x:i,o"; return undefined for a cell that isn't there. */
  get(key: string): Db | undefined;
  set(key: string, v: Db): void;
  live?(key: string, v: Db): void;
  /** Fades: which cells change; clicking a cell's dot toggles it. */
  active?(key: string): boolean;
  toggle?(key: string): void;
  /** Columns that go nowhere in the patch are dimmed. */
  deadCol?(o: number): boolean;
  rowName?(i: number, name: string): void;
  mainLabel?: string;
  noInputLevels?: boolean;
  /** Only the crosspoints (no main, output or input levels), with a corner label. */
  crossOnly?: string;
}

/** Hover text for a matrix cell. */
function cellTip(spec: MatrixSpec, key: string): string {
  const how = 'Type a level, drag up or down, or Alt-click to switch between 0 and -inf.';
  const fade = spec.active ? ' Click the dot to choose whether it fades.' : '';
  if (key === 'main') return `${spec.mainLabel ?? 'Main'} level: everything goes through it. ${how}${fade}`;
  const [kind, rest] = key.split(':');
  if (kind === 'in') return `Level of ${spec.rows[Number(rest)]} into every output. ${how}${fade}`;
  if (kind === 'out') return `Level of everything in output ${spec.cols[Number(rest)]}. ${how}${fade}`;
  const [i, o] = rest.split(',').map(Number);
  return `How much of ${spec.rows[i]} goes to ${spec.cols[o]}. ${how}${fade}`;
}

/** The grid: corner = main, top row = output levels, left column = input levels, the rest crosspoints. */
export function matrix(spec: MatrixSpec): HTMLElement {
  const grid = h('div.matrix');
  const cols = spec.cols.length;
  grid.style.gridTemplateColumns = `max-content repeat(${cols + (spec.crossOnly ? 0 : 1)}, 64px)`;
  const cell = (key: string, cls = '') => {
    const v = spec.get(key);
    if (v === undefined) return h('div.mx-empty');
    const f = levelField(v, (x) => spec.set(key, x), { onLive: spec.live ? (x) => spec.live!(key, x) : undefined });
    const wrap = h('div.mx-cell' + cls, { title: cellTip(spec, key) }, f.el);
    if (spec.active) {
      const on = spec.active(key);
      wrap.classList.toggle('inactive', !on);
      const dot = h('button.mx-dot', { type: 'button', title: on ? "Don't fade this level" : 'Fade this level' });
      dot.addEventListener('click', () => spec.toggle?.(key));
      wrap.append(dot);
      f.el.addEventListener('focus', () => { if (!spec.active!(key)) spec.toggle?.(key); });
    }
    return wrap;
  };
  if (spec.crossOnly) {
    grid.classList.add('cross-only');
    grid.append(h('div.mx-head.mx-corner', spec.crossOnly));
    spec.cols.forEach((c) => grid.append(h('div.mx-head', { title: c }, c)));
    spec.rows.forEach((r, i) => {
      grid.append(h('div.mx-rowhead', r));
      for (let o = 0; o < cols; o++) grid.append(cell(`x:${i},${o}`));
    });
    return h('div.matrix-wrap', grid);
  }
  // header
  grid.append(h('div.mx-head', ''), h('div.mx-head.mx-main', spec.mainLabel ?? 'Main'));
  spec.cols.forEach((c, o) => grid.append(h('div.mx-head' + (spec.deadCol?.(o) ? '.dead' : ''), { title: c }, c)));
  // output level row
  grid.append(h('div.mx-rowhead.caption', ''), cell('main', '.mxm'));
  for (let o = 0; o < cols; o++) grid.append(cell(`out:${o}`, '.out'));
  // inputs
  spec.rows.forEach((r, i) => {
    const label = h('div.mx-rowhead', r);
    if (spec.rowName) {
      label.title = 'Double-click to rename';
      label.addEventListener('dblclick', () => {
        const f = h('input.field.sm', { value: r, style: 'width:90px' }) as HTMLInputElement;
        label.replaceChildren(f);
        f.focus();
        f.select();
        const done = () => spec.rowName!(i, f.value.trim());
        f.addEventListener('blur', done);
        f.addEventListener('keydown', (e) => { e.stopPropagation(); if (e.key === 'Enter') f.blur(); });
      });
    }
    grid.append(label, spec.noInputLevels ? h('div.mx-empty') : cell(`in:${i}`, '.in'));
    for (let o = 0; o < cols; o++) grid.append(cell(`x:${i},${o}`));
  });
  return h('div.matrix-wrap', grid);
}
