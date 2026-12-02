# Development

You need [Node.js](https://nodejs.org/) 22 or later. To build and run:

```bash
npm ci
npm start
```

`npm run typecheck` checks the TypeScript, and `npm run dist` builds the installer into `release/`. The icon is drawn in `static/icon.svg`; after changing it, `npm run icons` makes `static/icon.png`, `static/icon.ico` and the sizes in `static/icons/`.

To have it open with a demo show each time, made from a folder of songs, put a `dev.json` next to `package.json` (it isn't committed), or set the environment variable `AUDIO_PLAYER_DEMO` to the folder:

```json
{ "demo": "C:\\Users\\you\\Music\\Test Songs" }
```

The demo show has a walk-in playlist, fades and single cues in a cue list, and a cart with every song. Files with "sound effect" in their name, and anything in a `Sound effects` folder inside it, go on the cart first instead. Installed copies never load it.

## The shared core

The design system (`tokens.css`, `settings.css`, `window.css`), the UI kit, file paths, the platform layer and the updater come from [@neriftafu/app-core](https://github.com/internal-events-support/neriftafu-app-core), which every neriftafu app uses. Change them there, not here. The build copies the stylesheets into `static/css/`, so those three aren't committed.

It's installed from a tagged version on GitHub, named in `package.json`. To change the core and this app together, clone the core next to this folder, point `package.json` at `file:../neriftafu-app-core` while you work, and put the new tag back once the core is released.

## Windows and Linux

The app does the same on both. `npm run dist` builds the Windows installer and `npm run dist:linux` builds an AppImage and a .deb, each on its own system. Anything that has to differ between the two goes in the core's platform layer, so there are no `process.platform` checks in this app.

## Where things are

| File | What's in it |
|---|---|
| `src/main/main.ts` | The window, files, settings, and serving long audio files to the window |
| `src/main/remote.ts` | HTTP, OSC and the web interface's server |
| `src/main/osc.ts` | Reading and writing OSC, and SLIP for TCP |
| `src/shared/types.ts` | The show file: cues, lists, patches and settings |
| `src/ui/store.ts` | The open show, editing, undo and saving |
| `src/ui/engine/player.ts` | Running cues: GO, waits, continues, groups and fades |
| `src/ui/engine/voice.ts` | One playing file and its levels |
| `src/ui/engine/audio.ts` | Sound cards, decoding and fade curves |
| `src/ui/engine/triggers.ts` | Hotkeys, MIDI, MSC and incoming timecode |
| `src/ui/remote.ts` | What each remote command does |
| `src/ui/mirror.ts`, `src/web/` | The app in a browser |
| `static/worklets/` | The LTC reader and generator, which run on the audio thread |
| `static/remote/` | The phone page |
| `src/ui/` | The interface, built from the core's kit and tokens |

Audio runs in the window with Web Audio, with one AudioContext per patch opened on its sound card. Files longer than the limit in Settings → Playback play through an audio element, from the `apmedia://` protocol, instead of being decoded into memory.

[qlab-reference.md](qlab-reference.md) is what was taken from QLab's documentation, and [design.md](design.md) is how the interface matches the other apps.

## Cutting a release

```bash
npm version <patch|minor|major|x.y.z>
git push --follow-tags
```

The Release workflow builds a tag like `v1.2.3` and adds these to its release a few minutes later:

- `SFX-Player-Setup.exe`, the installer
- its `.blockmap`, so installed copies only download what's changed
- `latest.yml`, where they look for updates

A release goes to every installed copy as soon as `latest.yml` is there. Pre-releases (`v1.2.3-beta.1`) aren't offered as updates. Running the workflow by hand without a tag makes a trial build, which is kept on the run.

To try an update without releasing, run `npm run dist`, serve `release/` over HTTP, and start an older installed copy with the environment variable `AUDIO_PLAYER_UPDATES` set to its address.
