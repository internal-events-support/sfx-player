# SFX Player

An app for playing sound at events and in theatre, on Windows and Linux. It works like the audio side of QLab: a cue list with GO, groups and playlists, fades, loops, carts of buttons, and timecode. Audio comes from files on this PC and goes out of any sound card the system can use, on up to 64 outputs.

You can run it from the app, the keyboard, a browser, a phone on the same network, MIDI, [Companion](https://github.com/internal-events-support/companion-module-neriftafu-sfxplayer), or [over HTTP and OSC](docs/remote-control.md). A lighting desk or Stream Deck that's set up for QLab can control it too.

![The Edit view of a planetarium show, with the walk-in playlist playing, the fade out next, and the waveform of the Jupiter cue](docs/images/app.png)

**Download: [Windows installer](https://github.com/internal-events-support/sfx-player/releases/latest/download/SFX-Player-Setup.exe) · [Linux AppImage](https://github.com/internal-events-support/sfx-player/releases/latest/download/SFX-Player-x86_64.AppImage) · [Linux .deb](https://github.com/internal-events-support/sfx-player/releases/latest)**

## Installing

You need:

- 64-bit Windows 10 or 11, or 64-bit Linux
- a sound card. Multichannel interfaces show all their outputs

On Windows, run the installer. It doesn't need an administrator. Windows SmartScreen may warn you because the installer isn't code-signed.

On Linux, use the AppImage, which updates itself, or install the .deb. The AppImage needs FUSE: on Ubuntu 24.04 and later that's `sudo apt install libfuse2t64`. Without it, the .deb works as it is. On Linux the sound cards are the ones PipeWire or PulseAudio offers.

Up to 1.0 the app was called Audio Player. It updates to SFX Player by itself, and your settings are copied across the first time it starts.

To remove the app use Settings → Apps in Windows, or your package manager on Linux. Your shows aren't touched, and the app's own settings are left in `%APPDATA%\SFX Player` (`~/.config/SFX Player` on Linux).

### Updates

The app looks for updates when it starts and every six hours, but not while anything is playing. It downloads them in the background and installs them when you quit. To install one sooner, press Update in the top bar, and the app closes and reopens in a few seconds.

It never updates by itself while it's running, or as it starts, so if you have to reopen it during a show you get the same version. You can turn automatic updates off in Settings → Updates.

## Using it

Build the show in Edit. Drop audio files on the list or add cues from the toolbar, and set each one up in the inspector on the right. Run it in Show, where the playhead can't be moved by accident and nothing can be edited.

![Show mode with the walk-in playlist fading out to stop and Mars fading in](docs/images/show.png)

Space is GO. It starts the cue on standby, marked NEXT, and moves the playhead on. Cues that are playing turn green, with PLAY or PAUSE and a progress line. A cue can wait before it starts (pre-wait), and then start the next cue itself, either straight away (auto-continue) or when it finishes (auto-follow). The Playing list on the left has pause and stop for everything that's running. Stopping a cue fades it out over 2 seconds (Settings → Playback), and stopping it again cuts it at once. Panic fades everything out.

Open and save shows from the File menu. The first save makes a show folder and copies the audio into it, so the folder can be moved to another PC as it is. If a file goes missing the app says so, and finds it again if it was only moved.

### Cues

| Cue | Does |
|---|---|
| Audio | Plays a file. It can be trimmed, looped, cut into slices that loop, sped up or slowed down, and faded in and out |
| Fade | Fades another cue's levels, and can stop it at the end. It can change the playback rate too |
| Group | Holds other cues. It can start them all at once (a timeline), start the first, go into them one by one, or play them as a playlist. Starting a cue in a playlist plays the playlist from that cue |
| Start, Stop, Pause, Load, Reset | Do that to another cue |
| Go to | Moves the playhead |
| Devamp | Lets a looping cue carry on to its end, or to the next cue |
| Timecode | Sends audio timecode |
| Memo | A note in the list |

A fade can follow an S-curve, a straight line in dB, equal power, or a curve you draw yourself in its Curve tab.

### Outputs and levels

![The patch editor, with a Main PA patch and the level of each of its outputs](docs/images/outputs.png)

A patch is a sound card and the outputs you use on it. Every cue has a level for each output, and a matrix from the file's channels to those outputs. A second patch can be used to audition cues on headphones while the show plays.

Files longer than ten minutes play from disk instead of being loaded into memory. You can change that in Settings → Playback.

### Carts

![A cart of space sound effects and planet tracks in Show mode, with three of them playing](docs/images/cart.png)

A cart is a grid of buttons, for sounds you don't play in order. Click one to play it. Clicking it again while it plays can stop it, restart it or fade it out, which you set in its Triggers tab. Buttons can have hotkeys and MIDI notes, and can play only while they're held down.

## Remote control and Companion

Settings → Remote control has the HTTP and OSC ports (8140 and 53000) and an optional passcode. Only this PC can connect until you turn on "Allow other devices on the network" there.

OSC uses QLab's addresses, such as `/go`, `/cue/5/start` and `/panic`, so most things set up for QLab work without changes. Everything is listed in [docs/remote-control.md](docs/remote-control.md).

The [Companion module](https://github.com/internal-events-support/companion-module-neriftafu-sfxplayer) has buttons for GO, the playhead and every cue, with feedback for what's playing and the time left.

## Browsers, phones and tablets

<img src="docs/images/phone.png" width="260" alt="The phone page, with a cart's buttons and what's playing">

The whole app also works in a browser on the same network, at the address in Settings → Remote control. The sound always comes from the show PC, and edits made in a browser are saved to the show there.

For a simpler page made for phones, add `/remote` to the address. It has GO, the playhead, Pause all and Panic, what's playing, and the cue list or cart.

The connection isn't encrypted, so use it on a network you trust.

## Timecode

A cue list can follow timecode: MIDI timecode, or audio timecode (LTC) on an input of the sound card. Right-click the list and choose Timecode…, then give each cue the time it starts at in its Triggers tab.

To send LTC to a lighting desk or video server, add a Timecode cue and route it to a spare output.

Cues can also start on a MIDI message, MIDI Show Control, a hotkey or a time of day.

## Keyboard shortcuts

The full list is in Settings → Keyboard.

| Keys | Does |
|---|---|
| Space | GO |
| Esc | Panic. Twice stops everything at once |
| [ / ] | Pause all / resume all |
| V | Preview the selected cue |
| P / S / L | Pause / stop / load the selected cue |
| Ctrl+Shift+↑ / ↓ | Move the playhead |
| Ctrl+Alt+↑ / ↓ | Move the selected cues |
| Ctrl+1 / Ctrl+7 / Ctrl+0 | New audio / fade / group cue |
| N / Q / O | Edit the number / name / notes |
| T / E / D / W | Edit the target / pre-wait / duration / post-wait |
| C | Change how it continues |
| Ctrl+Shift+[ / ] | Edit / Show |
| Ctrl+Z / Ctrl+Shift+Z | Undo / redo |
| Ctrl+S / Ctrl+O / Ctrl+N | Save / open / new show |

## Development

Building from source, how it works and cutting a release are in [docs/development.md](docs/development.md).
