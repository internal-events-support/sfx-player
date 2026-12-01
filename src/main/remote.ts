// Remote control: an HTTP API with a live event stream (for Companion and the phone remote), the phone remote's
// page, and OSC over UDP and TCP that accepts a subset of QLab's addresses. Commands are carried out by the window;
// this only receives, checks and replies.
import dgram from 'dgram';
import fs from 'fs';
import http from 'http';
import net from 'net';
import os from 'os';
import path from 'path';
import { decode, encode, slipEncode, SlipDecoder, type OscArg } from './osc';

export interface RemotePrefs {
  enabled: boolean;
  /** Listen on the network; otherwise only this PC can connect. */
  allowOthers: boolean;
  httpPort: number;
  oscPort: number;
  /** Other devices must give this (empty = no passcode). This PC never needs it. */
  passcode: string;
}
export const defaultRemote = (): RemotePrefs => ({ enabled: true, allowOthers: false, httpPort: 8140, oscPort: 53000, passcode: '' });

export interface RemoteStatus { http: string; osc: string; addresses: string[] }

interface Hooks {
  /** Carry out a command (e.g. ['cue', '5', 'start']); resolves to a value for queries. */
  command: (path: string[], args: unknown[]) => Promise<unknown>;
  version: string;
  showName: () => string;
  log: (text: string, bad?: boolean) => void;
  staticDir: string;
  /** App-level requests from the browser copy of the app (updates, remote settings, browsing for files). */
  app: (path: string[], args: unknown[], local: boolean) => Promise<unknown>;
}

const isLocal = (addr: string | undefined) => !!addr && (addr === '127.0.0.1' || addr === '::1' || addr === '::ffff:127.0.0.1');

const MIME: Record<string, string> = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.json': 'application/json', '.png': 'image/png', '.ico': 'image/x-icon' };

export class Remote {
  private prefs: RemotePrefs = defaultRemote();
  private http: http.Server | null = null;
  private udp: dgram.Socket | null = null;
  private tcp: net.Server | null = null;
  private sse = new Set<http.ServerResponse>();
  private state = '{}';
  private st: RemoteStatus = { http: 'off', osc: 'off', addresses: [] };
  /** OSC clients that gave the passcode (UDP: until 61 s of silence). */
  private authed = new Map<string, number>();
  private replyPorts = new Map<string, number>();
  /** OSC clients listening for events (/listen). */
  private listeners = new Map<string, { send: (b: Buffer) => void; seen: number; tcp: boolean }>();
  /** The browser copy of the app: the latest show, live state and media info, and the browsers following them. */
  private mirror = { show: '', live: '', media: new Map<string, string>() };
  private mirrorSse = new Set<http.ServerResponse>();

  constructor(private h: Hooks) {}

  status(): RemoteStatus {
    return { ...this.st, addresses: this.addresses() };
  }

  private addresses(): string[] {
    if (!this.prefs.allowOthers) return [`http://127.0.0.1:${this.prefs.httpPort}`];
    const out: string[] = [];
    for (const list of Object.values(os.networkInterfaces())) for (const a of list ?? []) if (a.family === 'IPv4' && !a.internal) out.push(`http://${a.address}:${this.prefs.httpPort}`);
    return out.length ? out : [`http://127.0.0.1:${this.prefs.httpPort}`];
  }

  /** (Re)start with new settings. */
  apply(p: RemotePrefs): void {
    this.stop();
    this.prefs = p;
    if (!p.enabled) { this.st = { http: 'off', osc: 'off', addresses: [] }; return; }
    const host = p.allowOthers ? '0.0.0.0' : '127.0.0.1';
    this.st = { http: 'starting', osc: 'starting', addresses: [] };
    this.http = http.createServer((req, res) => void this.onHttp(req, res));
    this.http.on('error', (e: NodeJS.ErrnoException) => { this.st.http = e.code === 'EADDRINUSE' ? `Port ${p.httpPort} is already in use` : String(e.message); this.h.log(`Remote control (HTTP): ${this.st.http}`, true); });
    this.http.listen(p.httpPort, host, () => { this.st.http = 'listening'; });
    this.udp = dgram.createSocket({ type: 'udp4', reuseAddr: false });
    this.udp.on('error', (e: NodeJS.ErrnoException) => { this.st.osc = e.code === 'EADDRINUSE' ? `Port ${p.oscPort} is already in use (is QLab or another copy running?)` : String(e.message); this.h.log(`Remote control (OSC): ${this.st.osc}`, true); });
    this.udp.on('message', (msg, rinfo) => {
      const key = `${rinfo.address}:${rinfo.port}`;
      const reply = (b: Buffer) => this.udp?.send(b, this.replyPorts.get(rinfo.address) ?? 53001, rinfo.address);
      for (const m of safeDecode(msg)) void this.onOsc(m.address, m.args, { key, ip: rinfo.address, reply, tcp: false });
    });
    this.udp.bind(p.oscPort, host, () => { this.st.osc = 'listening'; });
    this.tcp = net.createServer((sock) => {
      const slip = new SlipDecoder();
      const key = `tcp:${sock.remoteAddress}:${sock.remotePort}`;
      const reply = (b: Buffer) => { if (!sock.destroyed) sock.write(slipEncode(b)); };
      sock.on('data', (d) => { for (const pkt of slip.push(d)) for (const m of safeDecode(pkt)) void this.onOsc(m.address, m.args, { key, ip: sock.remoteAddress ?? '', reply, tcp: true }); });
      sock.on('close', () => { this.authed.delete(key); this.listeners.delete(key); });
      sock.on('error', () => undefined);
    });
    this.tcp.on('error', () => undefined);
    this.tcp.listen(p.oscPort, host);
  }

  stop(): void {
    for (const r of this.sse) r.end();
    this.sse.clear();
    for (const r of this.mirrorSse) r.end();
    this.mirrorSse.clear();
    this.http?.close();
    this.http = null;
    try { this.udp?.close(); } catch { /* closed */ }
    this.udp = null;
    this.tcp?.close();
    this.tcp = null;
    this.authed.clear();
    this.listeners.clear();
  }

  /** From the app's window, for the browser copies: 'show' (the whole show), 'live' (what's playing), 'media', 'log', 'update'. */
  mirrorPublish(type: string, json: string, key = ''): void {
    if (type === 'show') this.mirror.show = json;
    else if (type === 'live') this.mirror.live = json;
    else if (type === 'media') this.mirror.media.set(key, json);
    for (const r of this.mirrorSse) r.write(`event: ${type}\ndata: ${json}\n\n`);
  }

  /** The window's latest state, for /api/state and the event stream. */
  setState(json: string): void {
    if (json === this.state) return;
    this.state = json;
    for (const r of this.sse) r.write(`data: ${json}\n\n`);
  }

  /** Something happened in the show (go, cue start/stop, playhead...): tell OSC listeners. */
  event(name: string, cue?: { number: string; name: string; id: string; type: string }): void {
    const now = Date.now();
    for (const [key, l] of this.listeners) {
      if (!l.tcp && now - l.seen > 61_000) { this.listeners.delete(key); continue; }
      l.send(encode(`/qlab/event/workspace/${name}`, cue ? [cue.number, cue.name, cue.id, cue.type] : []));
    }
  }

  // ---- HTTP -----------------------------------------------------------------------------------------------
  private passcodeOk(req: http.IncomingMessage, url: URL): boolean {
    if (!this.prefs.passcode || isLocal(req.socket.remoteAddress)) return true;
    const given = (req.headers['x-passcode'] as string | undefined) ?? url.searchParams.get('code') ?? /(?:^|;\s*)ap_code=([^;]+)/.exec(req.headers.cookie ?? '')?.[1];
    return given === this.prefs.passcode;
  }

  private async onHttp(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
    const url = new URL(req.url ?? '/', 'http://x');
    const json = (code: number, body: unknown) => {
      res.writeHead(code, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
      res.end(JSON.stringify(body));
    };
    // Pages: the app itself at /, the simple phone remote at /remote.
    if (!url.pathname.startsWith('/api/')) {
      const st = this.h.staticDir;
      const dist = path.join(st, '..', 'dist');
      const p = url.pathname;
      const routes: [RegExp, (m: RegExpExecArray) => string][] = [
        [/^\/$/, () => path.join(st, 'web', 'index.html')],
        [/^\/remote\/?$/, () => path.join(st, 'remote', 'index.html')],
        [/^\/(icon\.(?:svg|png))$/, (m) => path.join(st, m[1])],
        [/^\/favicon\.ico$/, () => path.join(st, 'icon.ico')],
        [/^\/(remote\.(?:js|css))$/, (m) => path.join(st, 'remote', m[1])],
        [/^\/css\/([\w-]+\.css)$/, (m) => path.join(st, 'css', m[1])],
        [/^\/web\/([\w-]+\.css)$/, (m) => path.join(st, 'web', m[1])],
        [/^\/ui\/app\.js$/, () => path.join(dist, 'ui', 'app.js')],
        [/^\/web\/bridge\.js$/, () => path.join(dist, 'web', 'bridge.js')],
      ];
      let target = '';
      for (const [re, fn] of routes) { const m = re.exec(p); if (m) { target = fn(m); break; } }
      if (!target) return json(404, { error: 'Not found' });
      fs.readFile(target, (err, data) => {
        if (err) return json(404, { error: 'Not found' });
        res.writeHead(200, { 'Content-Type': MIME[path.extname(target)] ?? 'application/octet-stream', 'Cache-Control': 'no-cache' });
        res.end(data);
      });
      return;
    }
    // A web page on another site can't control the show.
    const origin = req.headers.origin;
    if (origin && origin !== `http://${req.headers.host}`) return json(403, { error: 'Not allowed from another web page' });
    if (!this.passcodeOk(req, url)) return json(401, { error: 'Passcode needed' });
    const parts = url.pathname.slice(5).split('/').filter(Boolean).map(decodeURIComponent);
    if (parts[0] === 'mirror') {
      res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store', Connection: 'keep-alive' });
      res.write(`event: hello\ndata: ${JSON.stringify({ local: isLocal(req.socket.remoteAddress) })}\n\n`);
      for (const m of this.mirror.media.values()) res.write(`event: media\ndata: ${m}\n\n`);
      if (this.mirror.show) res.write(`event: show\ndata: ${this.mirror.show}\n\n`);
      if (this.mirror.live) res.write(`event: live\ndata: ${this.mirror.live}\n\n`);
      this.mirrorSse.add(res);
      const ping = setInterval(() => res.write(': ping\n\n'), 15_000);
      req.on('close', () => { clearInterval(ping); this.mirrorSse.delete(res); });
      return;
    }
    if (parts[0] === 'state') { res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }); res.end(this.state); return; }
    if (parts[0] === 'events') {
      res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store', Connection: 'keep-alive' });
      res.write(`data: ${this.state}\n\n`);
      this.sse.add(res);
      const ping = setInterval(() => res.write(': ping\n\n'), 15_000);
      req.on('close', () => { clearInterval(ping); this.sse.delete(res); });
      return;
    }
    let args: unknown[] = [];
    if (req.method === 'POST') {
      const body = await new Promise<string>((ok) => { let b = ''; req.on('data', (c) => (b += c)); req.on('end', () => ok(b)); });
      if (body.trim()) { try { const v = JSON.parse(body) as unknown; args = Array.isArray(v) ? v : [v]; } catch { return json(400, { error: 'The body isn’t JSON' }); } }
    }
    for (const [k, v] of url.searchParams) if (k !== 'code') args.push(v === '' ? k : v);
    try {
      const value = parts[0] === 'app' ? await this.h.app(parts.slice(1), args, isLocal(req.socket.remoteAddress)) : await this.h.command(parts, args);
      json(200, { ok: true, value: value ?? null });
    } catch (e) {
      json(400, { error: (e as Error).message });
    }
  }

  // ---- OSC ------------------------------------------------------------------------------------------------
  private async onOsc(address: string, args: OscArg[], from: { key: string; ip: string; reply: (b: Buffer) => void; tcp: boolean }): Promise<void> {
    const a = address.replace(/^\/workspace\/[^/]+/, '') || '/';
    const sendReply = (status: 'ok' | 'error' | 'denied', data?: unknown) =>
      from.reply(encode(`/reply${address}`, [JSON.stringify({ workspace_id: 'show', address, status, ...(data === undefined ? {} : { data }) })]));
    const local = isLocal(from.ip);
    const now = Date.now();
    // Client housekeeping.
    if (a === '/version') return sendReply('ok', this.h.version);
    if (a === '/workspaces') return sendReply('ok', [{ uniqueID: 'show', displayName: this.h.showName(), hasPasscode: !!this.prefs.passcode, version: this.h.version, port: this.prefs.oscPort, udpReplyPort: 53001 }]);
    if (a === '/udpReplyPort' && typeof args[0] === 'number') { this.replyPorts.set(from.ip, args[0]); return; }
    if (a === '/forgetMeNot' || a === '/udpKeepAlive' || a === '/thump') {
      if (this.authed.has(from.key)) this.authed.set(from.key, now);
      const l = this.listeners.get(from.key); if (l) l.seen = now;
      return a === '/thump' ? sendReply('ok', 'thump') : undefined;
    }
    if (a === '/connect') {
      const ok = !this.prefs.passcode || local || String(args[0] ?? '') === this.prefs.passcode;
      if (ok) this.authed.set(from.key, now);
      return sendReply(ok ? 'ok' : 'denied', ok ? 'ok' : 'badpass');
    }
    // Passcode: this PC never needs it; others connect first.
    if (this.prefs.passcode && !local) {
      const t = this.authed.get(from.key);
      if (t === undefined || (!from.tcp && now - t > 61_000)) return sendReply('denied');
      this.authed.set(from.key, now);
    }
    if (a === '/listen' || a.startsWith('/listen/')) { this.listeners.set(from.key, { send: from.reply, seen: now, tcp: from.tcp }); return; }
    if (a === '/ignore' || a.startsWith('/ignore/')) { this.listeners.delete(from.key); return; }
    if (a === '/updates') return;
    const parts = oscToCommand(a, args);
    if (!parts) return sendReply('error', 'Unknown address');
    try {
      const value = await this.h.command(parts.path, parts.args);
      if (value !== undefined && value !== null) sendReply('ok', value);
    } catch (e) {
      sendReply('error', (e as Error).message);
    }
  }
}

function safeDecode(b: Buffer) {
  try { return decode(b); } catch { return []; }
}

/** QLab-style addresses to the app's commands. Cue numbers are text: /go "5" and /cue/5/start both work. */
export function oscToCommand(address: string, args: OscArg[]): { path: string[]; args: unknown[] } | null {
  const seg = address.split('/').filter(Boolean);
  if (!seg.length) return null;
  const head = seg[0];
  const lower = head.toLowerCase();
  const simple: Record<string, string> = { stop: 'stop', hardstop: 'hardstop', panic: 'panic', pause: 'pause', resume: 'resume', reset: 'reset', save: 'save', auditiongo: 'audition-go', panicintime: 'panic' };
  if (lower === 'go') return { path: seg.length > 1 ? ['go', seg[1]] : args.length ? ['go', String(args[0])] : ['go'], args: [] };
  if (lower in simple && seg.length === 1) return { path: [simple[lower]], args };
  if (lower === 'playhead' || lower === 'playbackposition') return seg[1] ? { path: ['playhead', seg[1]], args: [] } : args.length ? { path: ['playhead', String(args[0])], args: [] } : null;
  if (lower === 'select') return seg[1] ? { path: ['select', seg[1]], args: [] } : args.length ? { path: ['select', String(args[0])], args: [] } : null;
  if (lower === 'alwaysaudition') return { path: ['alwaysaudition', args.length ? (args[0] === 'toggle' ? 'toggle' : args[0] ? 'on' : 'off') : 'toggle'], args: [] };
  if (lower === 'cue' || lower === 'cue_id') {
    if (!seg[1] || !seg[2]) return null;
    return { path: [lower === 'cue' ? 'cue' : 'cueid', seg[1], ...seg.slice(2)], args };
  }
  if (lower === 'cuelist' || lower === 'list') return seg[1] ? { path: ['list', seg[1]], args: [] } : null;
  if (lower === 'cuelists' || lower === 'selectedcues' || lower === 'runningcues' || lower === 'runningorpausedcues') return { path: [lower], args: [] };
  if (lower === 'showmode') return { path: ['showmode', seg[1] ?? (args.length ? String(args[0] === 'toggle' ? 'toggle' : args[0] ? 1 : 0) : '')], args: [] };
  if (lower === 'toggleeditshowmode') return { path: ['showmode', 'toggle'], args: [] };
  if (lower === 'new') return { path: ['new', seg[1] ?? String(args[0] ?? '')], args: [] };
  if (lower === 'pauseall' || lower === 'resumeall' || lower === 'stopall' || lower === 'panicall' || lower === 'resetall') return { path: [lower.replace('all', '')], args };
  // Workspace settings QLab has and this app doesn't: accepted, so senders don't see errors.
  if (lower === 'livefadepreview' || lower === 'overrides' || lower === 'fullscreen') return { path: ['state'], args: [] };
  return null;
}
