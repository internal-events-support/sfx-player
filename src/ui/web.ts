// The same interface runs in two places: the app's own window (which plays the audio) and browsers (copies that
// follow it). In a browser, every action is sent to the app, and the show and what's playing come back from it.

/** True in a browser copy of the app. */
export const WEB = !!(window as unknown as { __apWeb?: boolean }).__apWeb;

/** This browser, so it can ignore its own edits coming back. */
export const clientId = WEB ? Math.random().toString(36).slice(2, 10) : 'app';

/** Send a command to the app (the same vocabulary as the HTTP API). Failures are logged and shown. */
export async function webCommand(path: (string | number)[], args: unknown[] = []): Promise<unknown> {
  const r = await fetch('/api/' + path.map((p) => encodeURIComponent(String(p))).join('/'), {
    method: 'POST',
    credentials: 'same-origin',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(args),
  });
  const data = (await r.json().catch(() => ({}))) as { value?: unknown; error?: string };
  if (!r.ok) throw new Error(data.error ?? `Not done (${r.status})`);
  return data.value;
}

/** Fire and forget, with problems reported. */
export function send(path: (string | number)[], args: unknown[] = []): void {
  webCommand(path, args).catch((e: Error) => webProblem(e.message));
}

let problemHandler: (text: string) => void = (t) => console.warn(t);
export function onWebProblem(fn: (text: string) => void): void {
  problemHandler = fn;
}
export function webProblem(text: string): void {
  problemHandler(text);
}

type MirrorFn = (data: unknown) => void;
const handlers = new Map<string, MirrorFn[]>();
/** Messages from the app: 'hello', 'show', 'live', 'media', 'log', 'update'. */
export function onMirror(type: string, fn: MirrorFn): void {
  if (!handlers.has(type)) handlers.set(type, []);
  handlers.get(type)!.push(fn);
}
if (WEB) window.ap.onMirror?.((type, data) => handlers.get(type)?.forEach((fn) => { try { fn(data); } catch (e) { console.error(e); } }));

/** What the app said when this browser connected. */
export const webInfo = { local: false };
onMirror('hello', (d) => Object.assign(webInfo, d));
