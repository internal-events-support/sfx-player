// In the app's window: publishes the show, what's playing and the media info to the browser copies of the app.
import { walk } from '../shared/types';
import * as P from './engine/player';
import { midiInputs, midiProblem, tc } from './engine/triggers';
import { on, store } from './store';

let lastEditFrom = '';
/** Which browser the last edit came from, so it can ignore its own change coming back. */
export function markEditFrom(id: string): void {
  lastEditFrom = id;
}

function publishShow(): void {
  window.ap.mirror('show', JSON.stringify({ show: store.show, name: store.name, dir: store.dir, dirty: store.dirty, from: lastEditFrom }));
  lastEditFrom = '';
}

/** What's playing and everything else that changes without the show changing. */
export function liveState() {
  const runs = [...P.runs.values()].filter((r) => r.state !== 'done').map((r) => {
    const d = r.voice ? r.voice.duration : r.duration;
    return {
      id: r.cue.id,
      state: r.state,
      paused: r.paused,
      audition: r.audition,
      elapsed: P.actionElapsed(r),
      runElapsed: P.runElapsed(r),
      duration: Number.isFinite(d) ? d : null,
      filePos: r.voice ? r.voice.filePosition() : null,
      index: r.index ?? null,
      fade: P.fadeOf(r),
    };
  });
  const heads: Record<string, string> = {};
  for (const l of store.show.lists) heads[l.id] = P.playhead(l);
  const loaded: Record<string, number> = {};
  for (const l of store.show.lists) for (const c of walk(l.cues)) { const t = P.loadedTime(c); if (t !== undefined) loaded[c.id] = t; }
  const channels: Record<string, number> = {};
  for (const p of store.show.patches) channels[p.id] = P.deviceChannels(p);
  return {
    t: Date.now(),
    runs,
    heads,
    loaded,
    alwaysAudition: P.alwaysAudition,
    warnings: [...store.warnings.entries()],
    missing: [...store.missing],
    devices: P.outputDevices().map((d) => ({ deviceId: d.deviceId, label: d.label })),
    channels,
    midiInputs,
    midiProblem: midiProblem(),
    tc: { ...tc },
    name: store.name,
    dirty: store.dirty,
  };
}

let liveTimer = 0;
let lastLive = '';
function publishLive(): void {
  if (liveTimer) return;
  liveTimer = window.setTimeout(() => {
    liveTimer = 0;
    const json = JSON.stringify(liveState());
    if (json.slice(json.indexOf(',')) === lastLive.slice(lastLive.indexOf(','))) return; // only the time changed
    lastLive = json;
    window.ap.mirror('live', json);
  }, 40);
}

const sentMedia = new Set<string>();
function publishMedia(): void {
  for (const [path, info] of store.media) {
    if (sentMedia.has(path)) continue;
    sentMedia.add(path);
    // The waveform at a lower resolution is plenty for a browser.
    const step = Math.max(1, Math.floor(info.peaks.length / 800));
    const peaks: number[] = [];
    for (let i = 0; i < info.peaks.length; i += step) peaks.push(Math.round(info.peaks[i] * 1000) / 1000);
    window.ap.mirror('media', JSON.stringify({ path, info: { channels: info.channels, duration: info.duration, sampleRate: info.sampleRate, peaks } }), path);
  }
}

export function startMirror(): void {
  let showTimer = 0;
  const show = () => { if (!showTimer) showTimer = window.setTimeout(() => { showTimer = 0; publishShow(); }, 60); };
  on('show', show);
  on('saved', show);
  for (const ev of ['runs', 'warnings', 'show', 'saved', 'mode'] as const) on(ev, publishLive);
  on('media', publishMedia);
  on('log', () => { const l = store.log[store.log.length - 1]; if (l) window.ap.mirror('log', JSON.stringify(l)); });
  // Times move while cues play.
  setInterval(() => { if (P.runs.size) { lastLive = ''; publishLive(); } }, 250);
  publishShow();
  publishLive();
  publishMedia();
}
