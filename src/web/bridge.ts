// Runs the app's own interface in a browser: stands in for the window's link to the main process, over HTTP.
// Loaded before the app's code. Playback stays on the show PC; this copy follows it and sends it commands.
import { basename, join } from '@neriftafu/app-core/shared/paths';
(window as unknown as { __apWeb: boolean }).__apWeb = true;

type Fn = (type: string, data: unknown) => void;
const listeners: Fn[] = [];
let es: EventSource | null = null;
let started = false;

const lost = document.createElement('div');
lost.className = 'web-lost';
lost.textContent = 'No connection to the show PC. Trying again…';
lost.hidden = true;

async function api(path: string, args: unknown[] = []): Promise<unknown> {
  const r = await fetch('/api/' + path, { method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(args) });
  if (r.status === 401) { askPasscode(); throw new Error('Passcode needed'); }
  const d = (await r.json().catch(() => ({}))) as { value?: unknown; error?: string };
  if (!r.ok) throw new Error(d.error ?? `Not done (${r.status})`);
  return d.value;
}

function connect(): void {
  es?.close();
  const e = (es = new EventSource('/api/mirror'));
  for (const type of ['hello', 'show', 'live', 'media', 'log', 'update']) {
    e.addEventListener(type, (m) => {
      if (type === 'hello') lost.hidden = true;
      let data: unknown = null;
      try { data = JSON.parse((m as MessageEvent<string>).data); } catch { return; }
      for (const fn of listeners) fn(type, data);
    });
  }
  e.onerror = () => {
    if (es !== e) return;
    lost.hidden = false;
    if (e.readyState !== EventSource.CLOSED) return;
    // Refused: probably the passcode.
    fetch('/api/state', { credentials: 'same-origin' }).then((r) => { if (r.status === 401) askPasscode(); else setTimeout(connect, 2000); }, () => setTimeout(connect, 2000));
  };
}

function askPasscode(): void {
  if (document.querySelector('.web-pass')) return;
  const layer = document.createElement('div');
  layer.className = 'sheet-layer web-pass';
  layer.innerHTML = `<form class="sheet"><h3>Passcode</h3><p>This show PC needs its remote control passcode. It’s in the app’s Settings → Remote control.</p><input class="field" inputmode="numeric" autocomplete="off" style="width:100%;margin-bottom:14px"><div class="actions"><button class="btn primary" type="submit">Connect</button></div></form>`;
  const form = layer.querySelector('form')!;
  const input = layer.querySelector('input')!;
  form.addEventListener('submit', (ev) => {
    ev.preventDefault();
    document.cookie = `ap_code=${encodeURIComponent(input.value.trim())}; path=/; max-age=31536000; samesite=strict`;
    location.reload();
  });
  document.body.append(layer);
  input.focus();
}

// ---- choosing audio on the show PC ------------------------------------------------------------------------------
interface Listing { dir: string; parent: string | null; dirs: string[]; files: string[]; roots: string[] }
let lastDir = '';
function pickFiles(): Promise<string[]> {
  return new Promise((resolve) => {
    const layer = document.createElement('div');
    layer.className = 'sheet-layer';
    const box = document.createElement('div');
    box.className = 'sheet web-files';
    layer.append(box);
    document.body.append(layer);
    const chosen = new Set<string>();
    const done = (v: string[]) => { layer.remove(); resolve(v); };
    const show = async (dir: string) => {
      let l: Listing;
      try { l = (await api('app/browse', [dir])) as Listing; } catch (e) { box.textContent = (e as Error).message; return; }
      lastDir = l.dir;
      chosen.clear();
      const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!);
      box.innerHTML = `<h3>Add audio from the show PC</h3>
        <div class="wf-roots">${l.roots.map((r) => `<button class="btn sm" data-dir="${esc(r)}">${esc(basename(r) || r)}</button>`).join('')}</div>
        <div class="wf-path">${esc(l.dir)}</div>
        <div class="wf-list">
          ${l.parent ? `<div class="wf-row dir" data-dir="${esc(l.parent)}">↑ Up</div>` : ''}
          ${l.dirs.map((d) => `<div class="wf-row dir" data-dir="${esc(join(l.dir, d))}">📁 ${esc(d)}</div>`).join('')}
          ${l.files.map((f) => `<div class="wf-row file" data-file="${esc(join(l.dir, f))}">♪ ${esc(f)}</div>`).join('')}
          ${!l.dirs.length && !l.files.length ? '<div class="wf-empty">No folders or audio files here.</div>' : ''}
        </div>
        <div class="actions"><button class="btn" data-cancel>Cancel</button><button class="btn primary" data-ok disabled>Add</button></div>`;
      const ok = box.querySelector<HTMLButtonElement>('[data-ok]')!;
      box.querySelectorAll<HTMLElement>('[data-dir]').forEach((el) => el.addEventListener('click', () => void show(el.dataset.dir!)));
      box.querySelectorAll<HTMLElement>('[data-file]').forEach((el) => {
        el.addEventListener('click', () => {
          const f = el.dataset.file!;
          if (chosen.has(f)) chosen.delete(f); else chosen.add(f);
          el.classList.toggle('on', chosen.has(f));
          ok.disabled = !chosen.size;
          ok.textContent = chosen.size > 1 ? `Add ${chosen.size}` : 'Add';
        });
        el.addEventListener('dblclick', () => done([el.dataset.file!]));
      });
      box.querySelector('[data-cancel]')!.addEventListener('click', () => done([]));
      ok.addEventListener('click', () => done([...chosen]));
    };
    layer.addEventListener('mousedown', (e) => { if (e.target === layer) done([]); });
    void show(lastDir);
  });
}

// ---- the stand-in -------------------------------------------------------------------------------------------
const nothing = () => undefined;
(window as unknown as { ap: unknown }).ap = {
  pickFiles,
  readFile: () => Promise.reject(new Error('Not in a browser')),
  exists: (ps: string[]) => Promise.resolve(ps.map(() => true)),
  reveal: () => Promise.resolve(),
  open: () => Promise.resolve(null),
  saveAs: () => Promise.resolve(null),
  importMedia: () => Promise.reject(new Error('Not in a browser')),
  writeShow: () => Promise.reject(new Error('Not in a browser')),
  confirm: (message: string, detail: string, buttons: string[]) => Promise.resolve(window.confirm(`${message}\n\n${detail}`) ? 0 : buttons.length - 1),
  setDirty: nothing,
  setTitle: (t: string) => { document.title = t.replace('SFX Player', 'SFX Player (browser)'); },
  closeNow: nothing,
  onSaveAndClose: nothing,
  pathForFile: () => '',
  setBusy: nothing,
  pickFolder: () => Promise.resolve(null),
  findFiles: () => Promise.resolve({}),
  onRemote: nothing,
  remoteReply: nothing,
  remoteState: nothing,
  remoteEvent: nothing,
  mirror: nothing,
  onMirror: (cb: Fn) => {
    listeners.push(cb);
    if (!started) { started = true; setTimeout(connect, 0); }
  },
  remotePrefs: () => api('app/remote'),
  setRemotePrefs: (p: unknown) => api('app/remote/set', [p]),
  update: () => api('app/update'),
  updateCheck: () => api('app/update/check'),
  updatePage: () => api('app/update/page'),
  updateInstall: () => api('app/update/install'),
  setAutoUpdate: (v: boolean) => api('app/update/auto', [v]),
  onUpdate: (cb: (s: unknown) => void) => listeners.push((t, d) => { if (t === 'update') cb(d); }),
  onLog: (cb: (text: string, bad: boolean) => void) => listeners.push((t, d) => { if (t === 'log') { const l = d as { text: string; bad?: boolean }; cb(l.text, !!l.bad); } }),
};
document.addEventListener('DOMContentLoaded', () => document.body.append(lost));
export {};
