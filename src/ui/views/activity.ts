// Activity, a page of Settings: what's wrong in the show (with a way to each cue), and the log of what happened.
import { h, icon } from '@neriftafu/app-core/ui/kit';
import { cueById, cueLabel } from '../../shared/types';
import { emit, flat, on, relinkMissing, select, setMode, store } from '../store';

let renderNow: (() => void) | null = null;
on('warnings', () => renderNow?.());
on('log', () => renderNow?.());

/** The page. `leave` closes Settings, for going to a cue. */
export function activityPane(leave: () => void): HTMLElement {
  const warnings = h('div.group');
  const logList = h('div.s-log-list');
  const result = h('span.s-dim');
  const renderWarnings = () => {
    const items = [...store.warnings.entries()];
    if (!items.length) { warnings.replaceChildren(h('div.group-row', h('span.dot.ok'), h('span', 'Nothing wrong in this show.'))); return; }
    warnings.replaceChildren(...items.map(([id, text]) => {
      const c = cueById(store.show, id);
      const goTo = h('button.btn.sm', { type: 'button' }, 'Go to cue') as HTMLButtonElement;
      goTo.addEventListener('click', () => {
        const list = store.show.lists.find((l) => flat(l, true).some((f) => f.cue.id === id));
        if (list) store.list = list.id;
        leave();
        setMode('edit');
        emit('list');
        select([id]);
      });
      return h('div.group-row', h('span.dot.bad'), h('div.grow', h('div', cueLabel(c, store.show)), h('div.caption', text)), goTo);
    }));
  };
  const renderLog = () => {
    const near = logList.scrollTop + logList.clientHeight > logList.scrollHeight - 40;
    const lines = store.log.slice(-400);
    logList.replaceChildren(...(lines.length ? lines.map((l) => h('div.s-log-row' + (l.bad ? '.lv-error' : ''), h('span.t', new Date(l.t).toLocaleTimeString('en-GB')), h('span.m', l.text))) : [h('div.caption', 'Nothing logged yet.')]));
    if (near) logList.scrollTop = logList.scrollHeight;
  };
  const relink = h('button.btn.sm', { type: 'button', title: 'Choose a folder to look in (and its subfolders) for audio files that have gone missing' }, icon('search'), 'Find missing audio…') as HTMLButtonElement;
  relink.addEventListener('click', async () => {
    const r = await relinkMissing();
    if (r) result.textContent = r.found ? `Found ${r.found} file${r.found === 1 ? '' : 's'}${r.missing ? `; ${r.missing} still missing` : ''}` : 'None of the missing files were in that folder';
  });
  const page = h('section.activity', h('div.act-head', h('h2.section-title', 'Problems'), h('span', result, ' ', relink)), warnings, h('h2.section-title', { style: 'margin-top:18px' }, 'Log'), logList);
  renderNow = () => {
    if (!page.isConnected) return;
    renderWarnings();
    renderLog();
    relink.hidden = !store.missing.size;
  };
  renderWarnings();
  renderLog();
  relink.hidden = !store.missing.size;
  requestAnimationFrame(() => { logList.scrollTop = logList.scrollHeight; });
  return page;
}
