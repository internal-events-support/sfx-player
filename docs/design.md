# SFX Player design

A Windows cue-based audio playback app for events and theatre. It works the way QLab's audio side works ([qlab-reference.md](qlab-reference.md)), but in the look of our other apps (CasparCG Advanced Client, Google Meet ISO, Presentation Player). It uses our own name, icons and wording, and nothing copied from QLab's branding.

## Layout

Same shell as the other apps: a top bar that is also the title bar, a sidebar, the main area and a status bar. Settings is a modal dialog.

```
┌───────────────────────────────────────────────────────────────────────────────┐
│ SFX Player          ( Edit | Show )                       ⚠ 2  ⚙ Settings ─□×│ top bar
├──────────────┬───────────────────────────────────────────┬────────────────────┤
│ Lists        │ ┌──────┐ 12 • Storm builds                │ Inspector          │
│ ▸ Main  ●    │ │  GO  │ Notes: wait for the door slam     │ Basics Triggers    │
│   Pre-show   │ └──────┘                    ⏸ All ▶ All ⏹ │ Time Levels Trim   │
│ Carts        ├───────────────────────────────────────────┤                    │
│   SFX pad    │ ▶ 10  Rain loop     rain.wav   0  ∞    ↓  │ waveform           │
│              │   11  Fade rain     → 10       0  5.0     │ start / end        │
│ Active  (2)  │ ● 12  Storm builds  storm.wav  2  0:48 ↓  │ level matrix       │
│ 10 Rain 1:12 │   13  Thunder       thunder.wav 0  0:06   │                    │
│ ████████░░   │   …                                       │                    │
├──────────────┴───────────────────────────────────────────┴────────────────────┤
│ ● Main PA  ● Headphones                               Saved 12:41      v0.1.0 │ status bar
└───────────────────────────────────────────────────────────────────────────────┘
```

**Top bar:**

- The app name, then the **Edit / Show** tabs (as in CasparCG).
- On the right:
  - A warnings pill (orange, only when something is broken), which opens Settings → Activity.
  - Update and Restart-to-apply pills, as in the other apps.
  - Settings.
  - The window buttons.
- Show is the same screen as Edit, with editing locked, the inspector swapped for Active Cues, and bigger rows and times (like CasparCG's Show tab).

**Sidebar (268px, Presentation Player style):** cue lists and carts, with a + for each. Under them, **Active cues**: every playing or paused cue with its colour, time left and a progress bar you can scrub, plus pause and stop buttons for each.

**Main area:**

- **Masthead:**
  - A big **GO** button. It is green-bordered when ready, red while double-GO protection holds it, and blue when Always Audition is on.
  - The standby cue's number and name in large type, with its notes underneath.
  - Pause all, Resume all and Panic on the right.
- **Cue list:** CasparCG rundown-style rows.
  - Columns: status, colour stripe, number, name, target, pre-wait, duration, post-wait, continue icon.
  - A running cue shows a progress bar across its row, with the time left in large type in Show.
  - Groups indent with a coloured left border by mode.
  - Row size is small, medium or large.
- **Carts:** a grid of large buttons, with time left and progress on each.

**Inspector (right, as CasparCG's):** tabs for the selected cue(s), built from our grouped-row controls:

- Basics, Triggers, Time & Loops (waveform), Levels (matrix), Trim and Effects.
- For a fade: Levels and Curve.
- For a group: Mode / Playlist.

**Status bar:**

- A pill for each output patch, showing whether its device is connected.
- Remote-control status.
- Save state, and the version.

**Activity (a page of Settings):** Warnings (broken cues, missing devices, with "Go to cue"), then the log (cue starts, OSC and MIDI in and out), as in CasparCG.

**Settings dialog:** General, Files, Display, Keyboard, Audio outputs (the patch list and patch editor), Audition, Cue templates, Remote control (OSC and HTTP, passcodes), MIDI, Activity, and Updates.

## Keyboard (Windows)

Same keys as QLab, with Ctrl in place of ⌘.

**Transport:**

| Key | Action |
|---|---|
| Space | GO |
| V | Preview |
| L | Load |
| P | Pause/resume selected |
| S | Panic selected |
| [ / ] | Pause all / resume all |
| Esc | Panic all (twice: hard stop) |
| Alt+Space / Alt+V | Audition |

**Editing:** N, Q, O, T, E, D, W, C and F edit the selected cue's fields.

**Menu shortcuts:**

| Key | Action |
|---|---|
| Ctrl+1 / Ctrl+7 / Ctrl+0 | New audio / fade / group cue |
| Ctrl+T | Load to time |
| Ctrl+R | Renumber |
| Ctrl+Shift+T | Set levels from target |
| Ctrl+, | Settings |

Every key can be remapped except Esc.

## Audio engine

Electron with Web Audio. Phase 1 runs the engine (`src/ui/engine/`) in the main window: Web Audio renders on its own thread and fades are scheduled ahead on it, so only the timers for waits share the UI thread. If heavy UI work ever delays waits, the engine moves to a hidden window behind the same interface.

- **One `AudioContext` per output patch**, opened on that patch's device with `setSinkId`. Its destination is set to the device's channel count with discrete channels.
  - Everything on one patch shares a clock, so cues on it stay sample-locked, as in QLab.
- **Per cue:** a source, then input gains, a crosspoint matrix (a `ChannelSplitter`, gain nodes and a `ChannelMerger`), then the cue output gains, a main gain and a trim, then the patch.
- **Per patch:** a routing matrix from cue outputs to device outputs, a main gain, and mute and solo.
- **Starts are scheduled on the audio clock** (`start(when)`), so cues started together start on the same sample. Waits use a timer, the same compromise QLab makes.
- **Fades:** gain automation (`setValueCurveAtTime`) along the curve shapes. Levels in dB are converted to gain with the workspace's minimum treated as silence.
- **Loops and slices:** buffer loop points for the simple case. A small scheduler queues the slices for play counts.

**Risks to try first, before building on this:**

1. **Channel counts.** Chromium uses WASAPI shared mode. We need to confirm how many channels it opens on real interfaces and on Dante Virtual Soundcard: 8 is likely, more is uncertain. There's no ASIO. If this falls short, the fallback is a native output module (for example PortAudio with ASIO) under the same engine interface.
2. **Memory.** `decodeAudioData` decodes whole files into memory as float32. Ten minutes of stereo at 48 kHz is about 230 MB. Long or multichannel files will need streaming decoding (a decoder in a worker feeding an `AudioWorklet`). Version 1 decodes whole files and warns on very large ones.
3. **Preserve pitch** needs a time-stretch library in an `AudioWorklet`. Plug-in effects (VST3) need a native host. Both are later work.

## Show file

- A folder holding `show.json` (lists, cues, patches, settings) and an `audio/` folder of copied media, so it can be moved as one, as QLab's project folder can.
- Autosave, a backup before each save, and rotating backups.
- Cue IDs are UUIDs; numbers are text.

## Remote control

- HTTP API with a live event stream (port 8140), a phone remote served from the same port, and OSC over UDP and TCP (port 53000).
- OSC accepts QLab's addresses for the common commands (`/go`, `/cue/{n}/start`, `/cue/{n}/level/0/0 -6`, `/panic`…), so equipment set up for QLab works too. It's a subset, not the whole of QLab's dictionary.
- Only this PC can connect until "Allow other devices" is on; other devices can be asked for a passcode.
- Companion module: [companion-module-neriftafu-sfxplayer](https://github.com/internal-events-support/companion-module-neriftafu-sfxplayer).
- Details: [remote-control.md](remote-control.md).

## Phases

1. **Core playback:**
   - Show file, lists, and the audio cue (file, start and end, play count, levels matrix, trim).
   - Fade (levels, curves, stop-when-done, absolute or relative).
   - Start, Stop, Pause, Load, Reset, Go To, Wait and Memo cues.
   - Groups: timeline, start first, start first and enter, and playlist with crossfade.
   - Continue modes; GO, playhead, preview, panic, pause and resume all; Active Cues; Edit and Show modes.
   - Output patches with routing; settings; keyboard; warnings.
2. **Operator tools:**
   - Carts, triggers (hotkey, fade and stop others, duck, second triggers), slices and Devamp, integrated fade, audition patch, load to time.
   - Find, renumber, paste cue properties, relink missing files, cue templates.
3. **Remote and show control:** OSC and HTTP with passcodes, the web remote, Companion, MIDI and MSC in, wall-clock triggers, timecode triggers.
4. **Later:** mic cues, built-in effects (EQ, compressor, delay), preserve pitch, streaming decode, ASIO, object audio.
