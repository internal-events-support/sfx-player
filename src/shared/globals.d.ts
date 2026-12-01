declare const __APP_VERSION__: string;

interface AudioPlayerApi {
  pickFiles(): Promise<string[]>;
  /** While developing: the audio files for the demo show, or none. */
  demoFiles(): Promise<{ songs: string[]; effects: string[] }>;
  readFile(p: string): Promise<Uint8Array>;
  exists(ps: string[]): Promise<boolean[]>;
  reveal(p: string): Promise<void>;
  open(): Promise<{ dir: string; json: string } | null>;
  saveAs(name: string): Promise<string | null>;
  importMedia(dir: string, src: string): Promise<string>;
  writeShow(dir: string, json: string, backup: boolean): Promise<void>;
  confirm(message: string, detail: string, buttons: string[]): Promise<number>;
  setDirty(d: boolean): void;
  setTitle(t: string): void;
  closeNow(): void;
  onSaveAndClose(cb: () => void): void;
  pathForFile(f: File): string;
  setBusy(b: boolean): void;
  pickFolder(): Promise<string | null>;
  onRemote(cb: (id: number, path: string[], args: unknown[]) => void): void;
  remoteReply(id: number, value: unknown, error: string | null): void;
  remoteState(json: string, name: string): void;
  remoteEvent(name: string, cue?: { number: string; name: string; id: string; type: string }): void;
  /** The app's window publishes the show to its browser copies. */
  mirror(type: string, json: string, key?: string): void;
  /** In a browser copy: the show, live state, media, log and update messages from the app. */
  onMirror?(cb: (type: string, data: unknown) => void): void;
  remotePrefs(): Promise<RemoteInfo>;
  setRemotePrefs(p: Partial<RemoteInfo['prefs']>): Promise<RemoteInfo>;
  findFiles(dir: string, names: string[]): Promise<Record<string, string>>;
  update(): Promise<import('./types').UpdateState & { auto: boolean }>;
  updateCheck(): Promise<void>;
  updatePage(): Promise<void>;
  updateInstall(): Promise<void>;
  setAutoUpdate(v: boolean): Promise<void>;
  onUpdate(cb: (s: import('./types').UpdateState & { auto: boolean }) => void): void;
  onLog(cb: (text: string, bad: boolean) => void): void;
}
interface RemoteInfo {
  prefs: { enabled: boolean; allowOthers: boolean; httpPort: number; oscPort: number; passcode: string };
  status: { http: string; osc: string; addresses: string[] };
}
interface Window {
  ap: AudioPlayerApi;
}
interface AudioContextOptions {
  sinkId?: string;
}
