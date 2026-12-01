// Phone remote: follows the app's state over /api/events and sends commands to /api/... . No build step.
// Rows are rebuilt only when the list itself changes; times and progress update in place, so taps aren't lost.
(() => {
  'use strict';
  const $ = (id) => document.getElementById(id);
  const COLORS = { red: '#e5484d', orange: '#f0882a', yellow: '#e7c32a', green: '#30a46c', teal: '#12a594', blue: '#4793f1', purple: '#8e4ec6', pink: '#d6409f', grey: '#8b8d98' };
  let state = null;
  let es = null;

  const fmt = (s) => {
    if (s === null || s === undefined) return '∞';
    s = Math.max(0, s);
    return `${String(Math.floor(s / 60)).padStart(2, '0')}:${String(Math.floor(s % 60)).padStart(2, '0')}`;
  };
  const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text !== undefined) e.textContent = text; return e; };
  const pct = (run) => (!run ? '0' : run.duration ? `${Math.min(100, (run.elapsed / run.duration) * 100)}%` : '100%');
  const timeOf = (run, length) => (run ? (run.remaining === null ? fmt(run.elapsed) : '-' + fmt(run.remaining)) : length !== null && length !== undefined ? fmt(length) : '');

  async function send(path) {
    try {
      const r = await fetch('/api/' + path, { method: 'POST', credentials: 'same-origin' });
      if (r.status === 401) return askPasscode();
      if (!r.ok) {
        const b = await r.json().catch(() => ({}));
        flash(b.error || `Didn’t work (${r.status})`);
      }
    } catch { flash('Not connected'); }
  }
  function flash(text) {
    $('conn').textContent = text;
    setTimeout(render, 2500);
  }

  function askPasscode() {
    $('pass').hidden = false;
    $('passInput').focus();
  }
  $('passForm').addEventListener('submit', (e) => {
    e.preventDefault();
    document.cookie = `ap_code=${encodeURIComponent($('passInput').value.trim())}; path=/; max-age=31536000; samesite=strict`;
    $('pass').hidden = true;
    connect();
  });

  function connect() {
    es?.close();
    $('conn').textContent = 'Connecting…';
    fetch('/api/state', { credentials: 'same-origin' }).then((r) => {
      if (r.status === 401) { askPasscode(); return; }
      es = new EventSource('/api/events');
      es.onmessage = (ev) => { try { state = JSON.parse(ev.data); render(); } catch { /* ignore */ } };
      es.onerror = () => { $('conn').textContent = 'Reconnecting…'; };
    }).catch(() => { $('conn').textContent = 'Can’t reach the app'; setTimeout(connect, 2000); });
  }

  // ---- keyed rows ---------------------------------------------------------------------------------------------
  let runSig = null;
  let runRows = new Map();
  function renderRunning() {
    const box = $('running');
    const sig = state.running.map((r) => r.id + r.label).join('|');
    if (sig !== runSig) {
      runSig = sig;
      runRows = new Map();
      box.replaceChildren(...(state.running.length ? state.running.map((r) => {
        const row = el('div', 'r-row');
        const bar = el('i', 'bar');
        const pb = el('button', 'btn', 'II');
        pb.onclick = () => send(`cueid/${r.id}/togglePause`);
        const sb = el('button', 'btn', '■');
        sb.title = 'Fade out and stop (again to stop at once)';
        sb.onclick = () => send(`cueid/${r.id}/stop`);
        const t = el('span', 't');
        row.append(bar, pb, el('span', 'nm', r.label), t, sb);
        runRows.set(r.id, { row, bar, pb, t, sb });
        return row;
      }) : [el('div', 'r-empty', 'Nothing is playing.')]));
    }
    for (const r of state.running) {
      const x = runRows.get(r.id);
      if (!x) continue;
      x.row.classList.toggle('paused', r.state === 'paused');
      x.pb.textContent = r.state === 'paused' ? '▶' : 'II';
      x.bar.style.width = pct(r);
      const f = r.fade;
      x.row.classList.toggle('fading', !!f);
      x.row.classList.toggle('stopping', f?.kind === 'stop');
      x.row.classList.toggle('fading-in', f?.kind === 'in');
      x.t.textContent = f ? `${FADE_WORDS[f.kind]} ${f.left.toFixed(1)} s` : timeOf(r);
    }
  }
  const FADE_WORDS = { in: 'Fading in', out: 'Fading out', stop: 'Stopping', cross: 'Crossfading' };

  let cueSig = null;
  let cueRows = new Map();
  function renderCues() {
    const box = $('cues');
    const cart = state.list.kind === 'cart';
    const sig = state.list.id + (cart ? 'c' : 'l') + state.cues.map((c) => [c.id, c.number, c.name, c.color, c.armed, c.depth, c.cell].join(',')).join('|');
    if (sig !== cueSig) {
      cueSig = sig;
      cueRows = new Map();
      if (cart) {
        const grid = el('div', 'r-cart');
        grid.style.setProperty('--cols', 3);
        for (const c of [...state.cues].sort((a, b) => (a.cell ?? 0) - (b.cell ?? 0))) {
          const b = el('button', 'r-cell');
          if (c.color && COLORS[c.color]) b.style.background = `color-mix(in srgb, ${COLORS[c.color]} 28%, var(--panel))`;
          const bar = el('i', 'bar');
          const t = el('span', 'n');
          b.append(bar, el('span', 'n', c.number), el('span', '', c.name), t);
          b.onclick = () => send(`cueid/${c.id}/start`);
          cueRows.set(c.id, { row: b, bar, t });
          grid.append(b);
        }
        box.replaceChildren(grid);
      } else {
        if (!state.cues.length) box.replaceChildren(el('div', 'r-empty', 'There are no cues in this list.'));
        else box.replaceChildren(...state.cues.map((c) => {
          const row = el('div', 'r-row' + (c.armed ? '' : ' disarmed'));
          if (c.color && COLORS[c.color]) { const s = el('i', 'stripe'); s.style.background = COLORS[c.color]; row.append(s); }
          const bar = el('i', 'bar');
          const nm = el('span', 'nm', c.name);
          nm.style.paddingLeft = `${c.depth * 14}px`;
          const t = el('span', 't');
          row.append(bar, el('span', 'num', c.number), nm, t);
          row.title = 'Tap to put the playhead here';
          row.onclick = () => send(`cueid/${c.id}/playhead`);
          cueRows.set(c.id, { row, bar, t });
          return row;
        }));
      }
    }
    for (const c of state.cues) {
      const x = cueRows.get(c.id);
      if (!x) continue;
      x.row.classList.toggle('head', !cart && state.playhead?.id === c.id);
      x.row.classList.toggle('paused', c.run?.state === 'paused');
      x.bar.style.width = pct(c.run);
      x.t.textContent = timeOf(c.run, c.length);
    }
  }

  function render() {
    if (!state || !state.list) return;
    $('show').textContent = state.show;
    $('conn').textContent = state.playing ? 'Playing' : state.paused ? 'Paused' : 'Connected';
    const sel = $('lists');
    const opts = state.lists.map((l) => `${l.id}|${l.kind}|${l.name}`).join('\n');
    if (sel.dataset.opts !== opts) {
      sel.dataset.opts = opts;
      sel.replaceChildren(...state.lists.map((l) => { const o = el('option', '', (l.kind === 'cart' ? '▦ ' : '') + l.name); o.value = l.id; return o; }));
    }
    sel.value = state.list.id;
    const cart = state.list.kind === 'cart';
    $('standbyBox').hidden = cart;
    $('prev').hidden = $('next').hidden = cart;
    const go = $('go');
    go.textContent = state.alwaysAudition ? 'AUDITION' : 'GO';
    go.classList.toggle('audition', state.alwaysAudition);
    go.disabled = !state.playhead;
    $('standby').textContent = state.playhead ? state.playhead.label : 'End of list';
    $('notes').textContent = state.playhead?.notes || '';
    $('pause').textContent = state.paused ? 'Resume all' : 'Pause all';
    $('listTitle').textContent = cart ? 'Buttons' : 'Cues';
    renderRunning();
    renderCues();
  }

  $('go').onclick = () => send('go');
  $('next').onclick = () => send('playhead/next');
  $('prev').onclick = () => send('playhead/previous');
  $('pause').onclick = () => send(state?.paused ? 'resume' : 'pause');
  $('panic').onclick = () => send('panic');
  $('lists').onchange = (e) => send(`list/${encodeURIComponent(e.target.value)}`);
  connect();
})();
