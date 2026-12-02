// Sidebar: cue lists, then the cues that are playing now.
import { COLORS, cueLabel, fmtTime } from '../../shared/types';
import { actionElapsed, fadeOf, playlistSkip, runElapsed, runs, stopCue, togglePause, type Run } from '../engine/player';
import { everyFrame, h, icon, iconButton, menu, promptSheet } from '@neriftafu/app-core/ui/kit';
import { timecodeSheet } from './tools';
import { addList, deleteList, edit, log, on, resizeCart, setList, store } from '../store';

export function sidebar(): HTMLElement {
  const lists = h('ul.list-list');
  const renderLists = () => {
    lists.replaceChildren(...store.show.lists.map((l) => {
      const n = [...flatCount(l.cues)].length;
      const cart = l.kind === 'cart';
      const li = h('li.list-item' + (l.id === store.list ? '.active' : ''), { title: cart ? `${l.name}: a ${l.rows} × ${l.cols} cart of ${n} cue${n === 1 ? '' : 's'}. Click to show it; double-click to rename; right-click for more` : `${l.name}: ${n} cue${n === 1 ? '' : 's'}. Click to show it under GO; double-click to rename; right-click for more` }, icon(cart ? 'grid' : 'list'), h('span.grow', l.name), h('span.caption', String(n)));
      li.addEventListener('click', () => setList(l.id));
      li.addEventListener('dblclick', () => rename(l.id));
      li.addEventListener('contextmenu', (e) => {
        e.preventDefault();
        menu({ x: e.clientX, y: e.clientY }, [
          { label: 'Rename…', icon: 'pencil', onClick: () => rename(l.id) },
          ...(l.kind === 'cart' ? [{ label: 'Grid size…', icon: 'grid', disabled: store.mode !== 'edit', onClick: () => void gridSize(l.id) }] : []),
          ...(l.kind !== 'cart' ? [{ label: l.timecode?.enabled ? 'Timecode… (on)' : 'Timecode…', icon: 'clock', disabled: store.mode !== 'edit', onClick: () => void timecodeSheet(l.id) }] : []),
          { label: 'Delete list', icon: 'trash', destructive: true, disabled: store.show.lists.length < 2 || store.mode !== 'edit', onClick: () => deleteList(l.id) },
        ]);
      });
      return li;
    }));
  };
  const rename = async (id: string) => {
    const l = store.show.lists.find((x) => x.id === id);
    if (!l || store.mode !== 'edit') return;
    const v = await promptSheet('Rename cue list', l.name, 'Rename');
    if (v?.trim()) edit((s) => { const x = s.lists.find((k) => k.id === id); if (x) x.name = v.trim(); });
  };
  const gridSize = async (id: string) => {
    const l = store.show.lists.find((x) => x.id === id);
    if (!l) return;
    const v = await promptSheet('Cart size (rows × columns, up to 15 × 15)', `${l.rows ?? 4} x ${l.cols ?? 4}`, 'Resize');
    const m = v && /^\s*(\d+)\s*[x×*,]\s*(\d+)\s*$/i.exec(v);
    if (!m) return;
    const problem = resizeCart(id, Number(m[1]), Number(m[2]));
    if (problem) log(problem, true);
  };
  on('show', renderLists);
  on('list', renderLists);
  renderLists();

  const active = h('div.active-list');
  const count = h('span.caption', { title: 'Cues playing now' });
  const renderActive = () => {
    const list = [...runs.values()].filter((r) => r.state !== 'done' && ['audio', 'fade', 'wait', 'group'].includes(r.cue.type) && !(r.cue.type === 'group' && r.cue.mode !== 'playlist'));
    count.textContent = list.length ? String(list.length) : '';
    if (!list.length) { cache.clear(); active.replaceChildren(h('p.side-empty', 'Cues that are playing show up here.')); return; }
    const keep = new Set(list.map((r) => r.cue.id));
    for (const id of [...cache.keys()]) if (!keep.has(id)) cache.delete(id);
    const els = list.map((r) => {
      let row = cache.get(r.cue.id);
      if (!row) { row = activeRow(r); cache.set(r.cue.id, row); }
      row.update(r);
      return row.el;
    });
    if (els.length !== active.children.length || els.some((e, i) => active.children[i] !== e)) active.replaceChildren(...els);
  };
  everyFrame(renderActive);
  renderActive();

  const addBtn = iconButton('plus', () => menu(addBtn, [
    { label: 'New cue list', icon: 'list', onClick: () => addList('list') },
    { label: 'New cart', icon: 'grid', onClick: () => addList('cart') },
  ]), 'New cue list (its own GO and playhead) or cart (a grid of buttons to play in any order)', 'plain');
  on('mode', () => (addBtn.hidden = store.mode !== 'edit'));
  return h('aside.sidebar',
    h('div.side-scroll',
      h('div.side-line', h('h2.side-title', { title: 'Each list has its own playhead. GO plays the list that is selected here.' }, 'Cue lists'), addBtn),
      lists,
      h('div.side-line', h('h2.side-title', { title: 'Every cue that is playing or paused, in every list' }, 'Playing'), count),
      active));
}

function* flatCount(cues: { children?: unknown[] }[]): Generator<unknown> {
  for (const c of cues) { yield c; if (c.children) yield* flatCount(c.children as { children?: unknown[] }[]); }
}

const FADE_WORDS: Record<string, string> = { in: 'Fading in', out: 'Fading out', stop: 'Stopping', cross: 'Crossfading' };

const cache = new Map<string, { el: HTMLElement; update(r: Run): void }>();
function activeRow(r0: Run): { el: HTMLElement; update(r: Run): void } {
  const c = r0.cue;
  const color = COLORS.find((x) => x.value === c.color)?.css ?? 'transparent';
  const bar = h('i.active-bar');
  const time = h('div.active-time', { title: 'Time left (or time played, for a cue that loops forever)' });
  const name = h('div.active-name', { title: cueLabel(c, store.show) }, cueLabel(c, store.show));
  const pause = iconButton('pause', () => togglePause(c), 'Pause this cue', 'plain');
  const stopB = iconButton('stop', () => stopCue(c), 'Fade this cue out and stop it (press again to stop at once)', 'plain');
  const extra: HTMLElement[] = [];
  if (c.type === 'group' && c.mode === 'playlist') {
    extra.push(iconButton('prev', () => playlistSkip(c, -1), 'Play the previous cue in this playlist', 'plain'), iconButton('next', () => playlistSkip(c, 1), 'Play the next cue in this playlist', 'plain'));
  }
  const fadeBar = h('i.fade-bar');
  const fadeText = h('span.fade-text');
  const sub = h('div.active-sub', fadeText);
  const el = h('div.active-row', bar, fadeBar, h('span.active-stripe', { style: `background:${color}` }), pause, h('div.grow', name, sub), time, ...extra, stopB);
  let paused: boolean | null = null;
  let fadeKind = '';
  return {
    el,
    update(r: Run) {
      const total = r.voice ? r.voice.duration : r.duration;
      const pre = r.state === 'prewait';
      const t = pre ? Math.max(0, c.preWait - runElapsed(r)) : actionElapsed(r);
      const pct = pre || !Number.isFinite(total) || !total ? 0 : Math.min(100, (t / total) * 100);
      bar.style.width = `${pct}%`;
      // Whole seconds, counting down, big enough to read from the desk.
      const txt = pre ? `wait ${fmtTime(Math.ceil(t), false)}` : Number.isFinite(total) && total ? `-${fmtTime(Math.ceil(Math.max(0, total - t)), false)}` : fmtTime(t, false);
      if (time.textContent !== txt) time.textContent = txt;
      // A fade in progress: what kind, how long it has left, and how far through it is.
      const f = pre ? null : fadeOf(r);
      const kind = f?.kind ?? '';
      if (kind !== fadeKind) {
        fadeKind = kind;
        el.classList.remove('fade-in', 'fade-out', 'fade-stop', 'fade-cross');
        if (kind) el.classList.add(`fade-${kind}`);
        fadeText.replaceChildren(...(kind ? [icon('fadeCurve'), FADE_WORDS[kind]] : []));
        stopB.classList.toggle('now', kind === 'stop');
        stopB.title = kind === 'stop' ? 'Stop this cue at once' : 'Fade this cue out and stop it (press again to stop at once)';
      }
      if (f) {
        fadeText.lastChild!.textContent = `${FADE_WORDS[f.kind]} ${f.left.toFixed(1)} s`;
        fadeBar.style.width = `${Math.min(100, f.progress * 100)}%`;
        el.style.setProperty('--fade', String(f.kind === 'in' ? f.progress : f.kind === 'cross' ? 1 : 1 - f.progress));
      }
      if (paused !== r.paused) {
        paused = r.paused;
        el.classList.toggle('paused', r.paused);
        pause.replaceChildren(icon(r.paused ? 'play' : 'pause'));
        pause.title = r.paused ? 'Resume this cue' : 'Pause this cue';
      }
    },
  };
}
