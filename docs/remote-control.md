# Remote control

You can control Audio Player from a phone, Bitfocus Companion, a Stream Deck, a lighting desk, or anything that sends HTTP, OSC or MIDI. Set it up in **Settings → Remote control** and **Settings → MIDI control**.

By default only this PC can connect. To control the app from another device, turn on **Allow other devices on the network**. You can also set a **Passcode**, which other devices must give. This PC never needs it.

The ports are 8140 for HTTP and 53000 for OSC (UDP and TCP). Both can be changed. If a port is in use, Settings says so. QLab also uses port 53000, so don't run both on one PC with the same port.

Cues are named by their **number**, or by their name if no cue has that number. Some words name other cues:

| Word | Means |
|---|---|
| `selected` | The selected cues |
| `playhead` | The standby cue |
| `active` | Every cue that's playing |
| `*` | Every cue |

## In a browser

Open `http://<this PC's address>:8140` in a browser on another computer, tablet or phone. Settings → Remote control lists the addresses.

- **The whole app:** the same screens and options as the app's own window. Editing and running the show from there both work.
- **Audio stays on this PC:** the show PC plays everything; the browser follows it and sends it what you do.
- **Edits:** they're saved to the show on this PC, one undo step each, and every open copy sees them. Each browser has its own selection and its own list on screen.
- **Adding audio:** the browser picks files from this PC's Music, Desktop, Documents and Downloads folders and the folders inside them.
- **Only on the show PC:** opening and making shows, finding missing audio, and changing who can connect.

For a simpler page made for phones, open `/remote` instead. It has:
- GO, with the standby cue and its notes.
- Playhead up and down, Pause all / Resume all, and Panic.
- A Playing list with pause and stop buttons.
- The cue list (tap a cue to put the playhead on it). Carts show as buttons instead.

## HTTP

Send a POST (or a GET) to `http://127.0.0.1:8140/api/...`. The reply is `{"ok":true,"value":...}`, or `{"error":"..."}` saying why something couldn't be done.

Other devices give the passcode in an `X-Passcode` header or as `?code=`. Web pages on other sites can't send commands, so a website can't control your show.

**Show-wide commands:**

| Address | What it does |
|---|---|
| `/api/go` | GO |
| `/api/go/5` | Put the playhead on cue 5 and GO |
| `/api/audition-go` | GO through the audition output |
| `/api/stop` | Stop everything at once |
| `/api/panic` | Fade everything out over the panic time, then stop |
| `/api/panic?time=3` | The same, over 3 seconds |
| `/api/pause`, `/api/resume` | Pause / resume everything |
| `/api/reset` | Stop everything and put every playhead back on its first cue |
| `/api/playhead/next`, `/previous` | Move the playhead one cue |
| `/api/playhead/nextSequence`, `/previousSequence` | Move the playhead one sequence |
| `/api/playhead/5` | Put the playhead on cue 5 |
| `/api/select/5`, `/next`, `/previous` | Select a cue |
| `/api/list/Main cue list` | Show a cue list or cart, by name or position (`/api/list/2`) |
| `/api/alwaysAudition/on`, `/off`, `/toggle` | Always audition |
| `/api/save` | Save the show |

**Commands for a cue:**

| Address | What it does |
|---|---|
| `/api/cue/5/start` | Start cue 5. If it's already playing, it does what its second trigger says. The playhead doesn't move |
| `/stop`, `/hardStop`, `/panic`, `/pause`, `/resume`, `/togglePause` | Stop it (fading out over the stop fade time; a second stop is immediate), stop it at once, fade out over the panic time, pause, resume, or pause/resume it |
| `/preview`, `/audition` | Play it on its own, through the show or audition output |
| `/load`, `/loadAt?time=30` | Load it, or load it to 30 s in |
| `/devamp` | Leave the loop it's in |
| `/next`, `/previous` | Next or previous cue of a playing playlist group |
| `/playhead` | Put the playhead on it |
| `/level/0/0/-6` | Set its main level to -6 dB. `/level/1/2/-6` sets file channel 1 into output 2. Add `/live` to change it only while it plays |

**Reading:**

| Address | What it gives |
|---|---|
| `GET /api/state` | Everything a remote needs, as JSON |
| `GET /api/events` | The same, as Server-Sent Events, sent each time something changes |
| `/api/cue/5/isRunning`, `/name`, `/duration`, `/actionElapsed`, `/notes`, `/armed` … | One thing about a cue. `armed`, `flagged`, `name`, `notes`, `preWait`, `postWait` and `colorName` also take a value to set it |

## OSC

OSC uses QLab's addresses for the common commands, so equipment and software set up for QLab work too. Messages may start with `/workspace/<anything>`, which is ignored. Cue numbers can go in the address (`/cue/5/start`) or as a text argument (`/go "5"`).

| Address | What it does |
|---|---|
| `/go`, `/go "5"` | GO, or GO from cue 5 |
| `/auditionGo` | Audition GO |
| `/stop`, `/hardStop` | Stop everything |
| `/panic`, `/panicInTime 3` | Fade everything out and stop |
| `/pause`, `/resume`, `/reset` | Pause, resume, or reset everything |
| `/playhead/next`, `/previous`, `/nextSequence`, `/previousSequence`, `/playhead/5` | Move the playhead |
| `/select/5`, `/select/next` | Select a cue |
| `/cue/5/start`, `/stop`, `/hardStop`, `/pause`, `/resume`, `/togglePause`, `/panic`, `/preview`, `/load`, `/loadAt 30`, `/devamp` | Control cue 5 |
| `/cue/5/level/0/0 -6` | Set a level (0 is the main row or column). `/cue/5/level/0/0/live -6` changes it only while it plays |
| `/cue/5/armed 0`, `/flagged 1`, `/name "Rain"`, `/colorName "red"` | Change a cue |
| `/cue_id/<id>/…` | The same, by the cue's ID |
| `/alwaysAudition 1` | Always audition on or off |

**Replies:** questions get an answer as `/reply/<address>` with a JSON string: `{"workspace_id":"show","address":"…","status":"ok","data":…}`. Questions are `/version`, `/workspaces`, `/cue/5/isRunning`, `/cue/5/name` and other reads. UDP replies go to port 53001 unless you send `/udpReplyPort 9000`. Over TCP they come back on the same connection.

**Passcode:** a device other than this PC sends `/connect "1234"` first. Over UDP the connection is forgotten after 61 seconds of silence, so send `/forgetMeNot` now and then.

**Events:** send `/listen` to be told when things happen, and `/ignore` to stop. Each one arrives as `/qlab/event/workspace/<event>`. Events about a cue carry its number, name, ID and type.
- `go` and `auditionGo`
- `cue/start` and `cue/stop`
- `playhead`
- `pauseAll`, `resumeAll`, `panicAll`, `hardStopAll` and `resetAll`

TCP uses SLIP framing, as in OSC 1.1.

## MIDI

**Show controls** (Settings → MIDI control): a note, controller or program change can trigger any of these. Click Capture, then press the key on your device.
- GO and Audition GO
- Stop everything, and Panic
- Pause all and Resume all
- Playhead down and Playhead up

**Cue triggers** (a cue's Triggers tab): a MIDI message that starts that one cue. "Letting go counts too" makes the note-off a second trigger.

**MIDI Show Control:** turn it on and set the device ID. 127 (all call) always works.

| MSC | What it does |
|---|---|
| GO | GO. GO with a cue number starts that cue without moving the playhead |
| STOP | Pause all, or pause one cue |
| RESUME | Resume all, or resume one cue |
| LOAD | Load the standby cue, or the given cue |
| ALL_OFF | Panic |
| RESET | Reset |
| STANDBY+ / STANDBY− | Move the playhead down / up one cue |
| SEQUENCE+ / SEQUENCE− | Move the playhead down / up one sequence |

## Timecode

Right-click a cue list and choose **Timecode…** to make it follow incoming timecode: MIDI timecode (MTC) from a MIDI port, or audio timecode (LTC) on one channel of an audio input.
- Cues with a **Timecode** time in their Triggers tab start when timecode runs through that time. Jumping past a time starts nothing.
- You also choose what happens to the cues timecode started when timecode stops for more than a second: keep playing, pause, or stop.
- The status bar shows the timecode while it arrives.

To send LTC, add a **Timecode** cue. It sends from the frame you set, at the frame rate you set, out of one output of a patch, for its duration or until it's stopped. Route it to a spare output, not the PA.

## Time of day

A cue's Triggers tab can start it at a time of day, on chosen days. This only works while the show is open, and it follows this PC's clock.
