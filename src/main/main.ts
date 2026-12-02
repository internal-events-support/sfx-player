// Main process: the window (the top bar is its title bar), show folders on disk, and closing with unsaved changes.
import { app, BrowserWindow, dialog, ipcMain, Menu, protocol, session, shell } from 'electron';
import fs from 'fs';
import path from 'path';
import { defaultRemote, Remote, type RemotePrefs } from './remote';
import { appIcon, setAppId } from '@neriftafu/app-core/main/platform';
import { mayStart, releasesPage, Updater } from '@neriftafu/app-core/main/updater';

const RELEASES = releasesPage('sfx-player');

// An update is being installed: let the installer open the app when it has finished.
if (!mayStart()) app.exit(0);

let win: BrowserWindow | null = null;
let dirty = false;
let closing = false;
/** Cues are playing (reported by the window); updates aren't checked for then. */
let busy = false;
let updater: Updater;
let updateNow = false;

// ---- app preferences (this computer, not the show) ---------------------------------------------------------
interface Prefs { autoUpdate: boolean; remote: RemotePrefs }
const prefsFile = () => path.join(app.getPath('userData'), 'prefs.json');
let prefs: Prefs = { autoUpdate: true, remote: defaultRemote() };
function loadPrefs(): void {
  movePrefsFromAudioPlayer();
  try {
    const p = JSON.parse(fs.readFileSync(prefsFile(), 'utf8')) as Partial<Prefs>;
    prefs = { ...prefs, ...p, remote: { ...defaultRemote(), ...(p.remote ?? {}) } };
  } catch { /* first run */ }
}

/**
 * Up to 1.0 the app was called Audio Player and kept its settings in %APPDATA%\Audio Player. The first time SFX
 * Player starts, it copies them (and the window's remembered choices) across. The old folder is left alone.
 */
function movePrefsFromAudioPlayer(): void {
  const dir = app.getPath('userData');
  const old = path.join(app.getPath('appData'), 'Audio Player');
  if (fs.existsSync(path.join(dir, 'prefs.json')) || fs.existsSync(path.join(dir, 'Local Storage')) || !fs.existsSync(old)) return;
  try {
    fs.mkdirSync(dir, { recursive: true });
    if (fs.existsSync(path.join(old, 'prefs.json'))) fs.copyFileSync(path.join(old, 'prefs.json'), path.join(dir, 'prefs.json'));
    if (fs.existsSync(path.join(old, 'Local Storage'))) fs.cpSync(path.join(old, 'Local Storage'), path.join(dir, 'Local Storage'), { recursive: true });
  } catch { /* start with defaults */ }
}

// ---- remote control ---------------------------------------------------------------------------------------
// Commands go to the window, which runs the show, and its answer comes back here.
let nextId = 1;
const waiting = new Map<number, { ok: (v: unknown) => void; fail: (e: Error) => void; timer: NodeJS.Timeout }>();
let showName = 'Untitled show';
const remote = new Remote({
  command: (p, args) => new Promise((ok, fail) => {
    if (!win) return fail(new Error('The app is still starting'));
    const id = nextId++;
    const timer = setTimeout(() => { waiting.delete(id); fail(new Error('The app didn’t answer')); }, 5000);
    waiting.set(id, { ok, fail, timer });
    win.webContents.send('ap:remote', id, p, args);
  }),
  version: __APP_VERSION__,
  showName: () => showName,
  log: (t, bad) => win?.webContents.send('ap:log', t, !!bad),
  staticDir: path.join(__dirname, '../../static'),
  app: (p, args, local) => appRequest(p, args, local),
});

/** What the browser copy of the app asks the main process for. */
async function appRequest(p: string[], args: unknown[], local: boolean): Promise<unknown> {
  const [what, sub] = p;
  if (what === 'update') {
    if (sub === 'check') return updater.check();
    if (sub === 'install') { updateNow = true; win?.close(); return null; }
    if (sub === 'auto') { prefs.autoUpdate = !!args[0]; savePrefs(); }
    if (sub === 'page') { void shell.openExternal(updater.state().ready ? `${RELEASES}/tag/v${updater.state().ready}` : `${RELEASES}/latest`); return null; }
    return { ...updater.state(), auto: prefs.autoUpdate };
  }
  if (what === 'remote') {
    if (sub === 'set') {
      // Only this PC may change who can connect.
      if (!local) throw new Error('Remote control settings can only be changed on the show PC');
      prefs.remote = { ...prefs.remote, ...(args[0] as Partial<RemotePrefs>) };
      savePrefs();
      remote.apply(prefs.remote);
      await new Promise((r) => setTimeout(r, 300));
    }
    return { prefs: { ...prefs.remote, passcode: local ? prefs.remote.passcode : prefs.remote.passcode ? '••••' : '' }, status: remote.status() };
  }
  if (what === 'browse') return browse(String(args[0] ?? ''));
  throw new Error(`Unknown request: ${p.join('/')}`);
}

/** Folders and audio files under a folder on this PC, for choosing audio from a browser. */
async function browse(dir: string): Promise<{ dir: string; parent: string | null; dirs: string[]; files: string[]; roots: string[] }> {
  const roots = [app.getPath('music'), app.getPath('desktop'), app.getPath('documents'), app.getPath('downloads')];
  const d = dir || roots[0];
  const entries = await fs.promises.readdir(d, { withFileTypes: true });
  const audio = new RegExp(`\\.(${AUDIO.join('|')})$`, 'i');
  const parent = path.dirname(d) === d ? null : path.dirname(d);
  return {
    dir: d,
    parent,
    dirs: entries.filter((e) => e.isDirectory() && !e.name.startsWith('.') && !e.name.startsWith('$')).map((e) => e.name).sort((a, b) => a.localeCompare(b)),
    files: entries.filter((e) => e.isFile() && audio.test(e.name)).map((e) => e.name).sort((a, b) => a.localeCompare(b)),
    roots,
  };
}
ipcMain.on('ap:mirror', (_e, type: string, json: string, key?: string) => remote.mirrorPublish(type, json, key));
ipcMain.on('ap:remoteReply', (_e, id: number, value: unknown, error: string | null) => {
  const w = waiting.get(id);
  if (!w) return;
  waiting.delete(id);
  clearTimeout(w.timer);
  if (error) w.fail(new Error(error));
  else w.ok(value);
});
ipcMain.on('ap:remoteState', (_e, json: string, name: string) => { remote.setState(json); showName = name; });
ipcMain.on('ap:remoteEvent', (_e, name: string, cue?: { number: string; name: string; id: string; type: string }) => remote.event(name, cue));
ipcMain.handle('ap:remotePrefs', () => ({ prefs: prefs.remote, status: remote.status() }));
ipcMain.handle('ap:setRemotePrefs', async (_e, p: Partial<RemotePrefs>) => {
  prefs.remote = { ...prefs.remote, ...p };
  savePrefs();
  remote.apply(prefs.remote);
  await new Promise((r) => setTimeout(r, 300));
  return { prefs: prefs.remote, status: remote.status() };
});
function savePrefs(): void {
  try { fs.writeFileSync(prefsFile(), JSON.stringify(prefs, null, 1)); } catch { /* kept for this session */ }
}

const AUDIO = ['wav', 'aif', 'aiff', 'caf', 'mp3', 'aac', 'm4a', 'mp4', 'flac', 'ogg', 'opus', 'webm'];

function createWindow(): void {
  win = new BrowserWindow({
    width: 1500, height: 920, minWidth: 1100, minHeight: 640, title: 'SFX Player', icon: ICON, backgroundColor: '#222222', show: false,
    titleBarStyle: 'hidden', titleBarOverlay: { color: '#383838', symbolColor: '#e8e8e8', height: 47 },
    webPreferences: { preload: path.join(__dirname, '../preload.js'), contextIsolation: true, sandbox: true, backgroundThrottling: false, autoplayPolicy: 'no-user-gesture-required' },
  });
  win.once('ready-to-show', () => win?.show());
  void win.loadFile(path.join(__dirname, '../../static/index.html'));
  win.on('close', (e) => {
    if (!dirty || closing) return;
    e.preventDefault();
    const r = dialog.showMessageBoxSync(win!, { type: 'warning', buttons: ['Save', "Don't save", 'Cancel'], defaultId: 0, cancelId: 2, message: 'Save changes to this show before closing?' });
    if (r === 0) win!.webContents.send('ap:saveAndClose');
    else if (r === 1) { closing = true; win!.close(); }
    else updateNow = false; // cancelled, so not updating now either
  });
  win.on('closed', () => (win = null));
}

// ---- files ------------------------------------------------------------------------------------------------
ipcMain.handle('ap:pickFiles', async () => {
  const r = await dialog.showOpenDialog(win!, { title: 'Add audio', properties: ['openFile', 'multiSelections'], filters: [{ name: 'Audio', extensions: AUDIO }] });
  return r.canceled ? [] : r.filePaths;
});
// While developing (never in an installed copy), the app opens with a demo show made from the audio in the folder
// that AUDIO_PLAYER_DEMO or a git-ignored dev.json ({ "demo": "C:\\path\\to\\songs" }) names.
ipcMain.handle('ap:demoFiles', async () => {
  if (app.isPackaged) return { songs: [], effects: [] };
  let dir = process.env.AUDIO_PLAYER_DEMO ?? '';
  if (!dir) {
    try { dir = String((JSON.parse(fs.readFileSync(path.join(app.getAppPath(), 'dev.json'), 'utf8')) as { demo?: string }).demo ?? ''); } catch { return { songs: [], effects: [] }; }
  }
  if (!dir) return { songs: [], effects: [] };
  // Songs are the audio in the folder. Sound effects are files with "sound effect" in their name, or anything in
  // a "Sound effects" folder inside it.
  const audio = new RegExp(`\\.(${AUDIO.join('|')})$`, 'i');
  const list = async (d: string) => {
    try { return (await fs.promises.readdir(d)).filter((f) => audio.test(f)).sort((a, b) => a.localeCompare(b)).map((f) => path.join(d, f)); } catch { return []; }
  };
  const all = await list(dir);
  const isEffect = (f: string) => /sound ?effect/i.test(path.basename(f));
  return { songs: all.filter((f) => !isEffect(f)), effects: [...all.filter(isEffect), ...(await list(path.join(dir, 'Sound effects')))] };
});
ipcMain.handle('ap:readFile', (_e, p: string) => fs.promises.readFile(p));
ipcMain.handle('ap:exists', (_e, ps: string[]) => ps.map((p) => { try { return fs.statSync(p).isFile(); } catch { return false; } }));
ipcMain.handle('ap:reveal', (_e, p: string) => shell.showItemInFolder(p));
ipcMain.handle('ap:pickFolder', async () => {
  const r = await dialog.showOpenDialog(win!, { title: 'Look for the missing audio in', properties: ['openDirectory'] });
  return r.canceled ? null : r.filePaths[0] ?? null;
});
/** Find files by name under a folder (first match wins; case-insensitive; gives up after 200,000 entries). */
ipcMain.handle('ap:findFiles', async (_e, dir: string, names: string[]) => {
  const want = new Map(names.map((n) => [n.toLowerCase(), n]));
  const found: Record<string, string> = {};
  const queue = [dir];
  let seen = 0;
  while (queue.length && Object.keys(found).length < want.size && seen < 200_000) {
    const d = queue.shift()!;
    let entries: fs.Dirent[];
    try { entries = await fs.promises.readdir(d, { withFileTypes: true }); } catch { continue; }
    for (const e of entries) {
      seen++;
      const full = path.join(d, e.name);
      if (e.isDirectory()) { if (!e.name.startsWith('.') && e.name !== 'node_modules') queue.push(full); continue; }
      const n = want.get(e.name.toLowerCase());
      if (n && !found[n]) found[n] = full;
    }
  }
  return found;
});

/** Open: a show.json (or the folder holding one). */
ipcMain.handle('ap:open', async () => {
  const r = await dialog.showOpenDialog(win!, { title: 'Open show', properties: ['openFile'], filters: [{ name: 'SFX Player show', extensions: ['json'] }] });
  if (r.canceled || !r.filePaths[0]) return null;
  const file = r.filePaths[0];
  return { dir: path.dirname(file), json: await fs.promises.readFile(file, 'utf8') };
});

/** Save As: makes a new show folder named after the show. */
ipcMain.handle('ap:saveAs', async (_e, suggested: string) => {
  const r = await dialog.showSaveDialog(win!, { title: 'Save show', defaultPath: suggested || 'Untitled show', buttonLabel: 'Save', properties: ['createDirectory'] });
  if (r.canceled || !r.filePath) return null;
  const dir = r.filePath.replace(/\.json$/i, '');
  await fs.promises.mkdir(path.join(dir, 'audio'), { recursive: true });
  return dir;
});

/** Copy a media file into the show's audio folder (reusing an identical copy); returns the relative path. */
ipcMain.handle('ap:importMedia', async (_e, dir: string, src: string) => {
  const audio = path.join(dir, 'audio');
  await fs.promises.mkdir(audio, { recursive: true });
  const size = (await fs.promises.stat(src)).size;
  const ext = path.extname(src);
  const base = path.basename(src, ext);
  for (let n = 0; ; n++) {
    const name = n ? `${base} ${n + 1}${ext}` : `${base}${ext}`;
    const dest = path.join(audio, name);
    try {
      if ((await fs.promises.stat(dest)).size === size) return `audio/${name}`;
    } catch {
      await fs.promises.copyFile(src, dest);
      return `audio/${name}`;
    }
  }
});

/** Write show.json, keeping a timestamped backup of the previous one (the 20 most recent). */
ipcMain.handle('ap:writeShow', async (_e, dir: string, json: string, backup: boolean) => {
  const file = path.join(dir, 'show.json');
  if (backup && fs.existsSync(file)) {
    const bdir = path.join(dir, 'backups');
    await fs.promises.mkdir(bdir, { recursive: true });
    const stamp = new Date().toISOString().replace(/[:T]/g, '-').slice(0, 19);
    await fs.promises.copyFile(file, path.join(bdir, `show ${stamp}.json`));
    const old = (await fs.promises.readdir(bdir)).filter((f) => f.endsWith('.json')).sort();
    for (const f of old.slice(0, Math.max(0, old.length - 20))) await fs.promises.unlink(path.join(bdir, f)).catch(() => undefined);
  }
  const tmp = file + '.tmp';
  await fs.promises.writeFile(tmp, json, 'utf8');
  await fs.promises.rename(tmp, file);
});

ipcMain.on('ap:dirty', (_e, d: boolean) => (dirty = d));
ipcMain.on('ap:busy', (_e, b: boolean) => (busy = b));

// ---- updates ------------------------------------------------------------------------------------------------
ipcMain.handle('ap:update', () => ({ ...updater.state(), auto: prefs.autoUpdate }));
ipcMain.handle('ap:updateCheck', () => updater.check());
ipcMain.handle('ap:updatePage', () => shell.openExternal(updater.state().ready ? `${RELEASES}/tag/v${updater.state().ready}` : `${RELEASES}/latest`));
ipcMain.handle('ap:setAutoUpdate', (_e, v: boolean) => { prefs.autoUpdate = v; savePrefs(); });
/** Quit and install now; the app opens again afterwards. Unsaved changes are asked about as usual. */
ipcMain.handle('ap:updateInstall', () => {
  if (!updater.state().ready) return;
  updateNow = true;
  win?.close();
});
ipcMain.on('ap:title', (_e, t: string) => win?.setTitle(t));
ipcMain.on('ap:closeNow', () => { closing = true; win?.close(); });
ipcMain.handle('ap:confirm', async (_e, message: string, detail: string, buttons: string[]) => (await dialog.showMessageBox(win!, { type: 'question', message, detail, buttons, defaultId: 0, cancelId: buttons.length - 1 })).response);

// ---------------------------------------------------------------------------------------------------------
// Long audio files play from disk through this protocol (with byte ranges, so they can seek and loop).
protocol.registerSchemesAsPrivileged([{ scheme: 'apmedia', privileges: { standard: true, secure: true, stream: true, supportFetchAPI: true, corsEnabled: true } }]);
const MEDIA_TYPES: Record<string, string> = { '.wav': 'audio/wav', '.aif': 'audio/aiff', '.aiff': 'audio/aiff', '.mp3': 'audio/mpeg', '.m4a': 'audio/mp4', '.mp4': 'audio/mp4', '.aac': 'audio/aac', '.flac': 'audio/flac', '.ogg': 'audio/ogg', '.opus': 'audio/ogg', '.webm': 'audio/webm', '.caf': 'audio/x-caf' };
async function serveMedia(req: Request): Promise<Response> {
  const file = decodeURIComponent(new URL(req.url).pathname.replace(/^\//, ''));
  let size: number;
  try { size = (await fs.promises.stat(file)).size; } catch { return new Response('Not found', { status: 404 }); }
  const type = MEDIA_TYPES[path.extname(file).toLowerCase()] ?? 'application/octet-stream';
  const head = { 'Content-Type': type, 'Accept-Ranges': 'bytes', 'Access-Control-Allow-Origin': '*' };
  const m = /bytes=(\d*)-(\d*)/.exec(req.headers.get('range') ?? '');
  const start = m && m[1] ? Number(m[1]) : 0;
  const end = m && m[2] ? Math.min(Number(m[2]), size - 1) : size - 1;
  if (start >= size) return new Response(null, { status: 416, headers: { ...head, 'Content-Range': `bytes */${size}` } });
  const stream = fs.createReadStream(file, { start, end });
  const body = new ReadableStream({
    start(ctl) {
      stream.on('data', (chunk) => ctl.enqueue(new Uint8Array(chunk as Buffer)));
      stream.on('end', () => ctl.close());
      stream.on('error', (e) => ctl.error(e));
    },
    cancel() { stream.destroy(); },
  });
  return new Response(body, { status: m ? 206 : 200, headers: { ...head, 'Content-Length': String(end - start + 1), ...(m ? { 'Content-Range': `bytes ${start}-${end}/${size}` } : {}) } });
}

Menu.setApplicationMenu(null);
// Its own taskbar identity and icon, rather than Electron's.
setAppId('com.neriftafu.audio-player', 'sfx-player');
const ICON = appIcon(path.join(__dirname, '..', '..', 'static'));
if (!app.requestSingleInstanceLock()) app.quit();
else {
  app.on('second-instance', () => { if (win) { if (win.isMinimized()) win.restore(); win.focus(); } });
  void app.whenReady().then(() => {
    // Output device names and choosing an output need the media permission.
    session.defaultSession.setPermissionCheckHandler((_wc, perm) => ['media', 'speaker-selection', 'midi', 'midiSysex'].includes(perm));
    session.defaultSession.setPermissionRequestHandler((_wc, perm, cb) => cb(['media', 'speaker-selection', 'midi', 'midiSysex'].includes(perm)));
    protocol.handle('apmedia', serveMedia);
    loadPrefs();
    updater = new Updater({
      automatic: () => prefs.autoUpdate,
      busy: () => busy,
      changed: (st) => { win?.webContents.send('ap:updateState', { ...st, auto: prefs.autoUpdate }); remote.mirrorPublish('update', JSON.stringify({ ...st, auto: prefs.autoUpdate })); },
      log: (dir, t) => win?.webContents.send('ap:log', t, dir === 'err'),
    }, { testFeedEnv: 'AUDIO_PLAYER_UPDATES' });
    updater.start();
    remote.apply(prefs.remote);
    createWindow();
  });
  app.on('window-all-closed', () => app.quit());
  // Last of all, so nothing is left to do. Not sent when Windows is shutting down.
  app.on('quit', (_e, code) => { if (!code) try { updater?.quit(updateNow); } catch { /* it is still there for next time */ } });
}
