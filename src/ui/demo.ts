// A demo show, built at startup while developing from the audio in the folder `dev.json` names (see
// docs/development.md). Installed copies never do this.
import { addCue, addList, groupSelected, select, setCue, setList, showLoaded, store } from './store';

/** "Artist - Title.mp3" to "Title", and "Quack Sound Effect.mp3" to "Quack". */
function title(file: string): string {
  const name = file.split(/[\\/]/).pop()!.replace(/\.[^.]+$/, '').replace(/\s*sound ?effect\s*/i, ' ').trim();
  return name.includes(' - ') ? name.slice(name.indexOf(' - ') + 3) : name;
}

export async function loadDemo(): Promise<void> {
  const { songs: files, effects } = await window.ap.demoFiles();
  if (!files.length && !effects.length) return;
  const audio = (file: string, init: Record<string, unknown> = {}) => addCue('audio', [{ file, name: title(file), ...init }])[0].id;
  const fadeOut = (target: string, name: string, duration: number) => {
    const id = addCue('fade', [{ target, duration }])[0].id;
    setCue(id, (k) => { k.fade!.levels.main = null; k.fade!.active = { main: true }; k.fade!.stopWhenDone = true; k.name = name; });
    return id;
  };

  // Act 1: a walk-in playlist, its fade, then the rest as single cues.
  const walkIn = files.slice(0, Math.min(3, files.length)).map((f) => audio(f));
  select(walkIn);
  groupSelected();
  const playlist = store.focus;
  setCue(playlist, { name: 'Walk-in music', mode: 'playlist', color: 'purple', notes: 'Starts when the house opens', playlist: { loop: true, shuffle: false, crossfade: true, crossfadeTime: 3 } });
  const fade = fadeOut(playlist, 'Fade out walk-in', 6);
  setCue(fade, { continueMode: 'continue', postWait: 2 });
  const rest = files.slice(walkIn.length);
  rest.forEach((f, i) => {
    const id = audio(f, i === 0 ? { color: 'blue', fadeIn: 2, notes: 'Standby: house lights to half' } : i === 1 ? { color: 'orange', end: 60, fadeOut: 4 } : {});
    if (i === 1) fadeOut(id, `Fade out ${title(f)}`, 4);
  });
  addCue('memo', [{ name: 'Interval' }]);

  // A cart with the sound effects first, then every song, on buttons.
  addList('cart');
  const cart = store.show.lists[store.show.lists.length - 1];
  const colors = ['blue', 'orange', 'teal', 'red', 'green', 'purple'];
  const buttons = [...effects, ...files].slice(0, 16);
  if (buttons.length) addCue('audio', buttons.map((file, i) => ({ file, name: title(file), color: colors[i % colors.length] as 'blue' })));
  store.show.lists[0].name = 'Act 1';
  cart.name = 'Buttons';
  setList(store.show.lists[0].id);
  showLoaded('Demo show');
}
