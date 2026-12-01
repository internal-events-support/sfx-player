# How QLab 5 works (audio scope)

Notes from reading all 85 pages of the QLab 5 documentation (https://qlab.app/docs/v5/, as updated for 5.6.5), written in our own words as the reference for this app. Video, lighting and other Mac-only parts are summarised in one line each at the end. Where QLab names something, the name is kept so the two can be compared, but this app uses its own names and look (see [design.md](design.md)).

## Workspace

- A **workspace** is the show file. It holds any number of **cue lists** and **cue carts**, plus settings that travel with the file. New workspaces have one list, "Main Cue List".
- **Main window**, top to bottom:
  - **Masthead:** the GO button, the **standby display** (`number • name` of the cue the playhead is on), the standby cue's **notes**, and a toolbar with one button per cue type. It can be collapsed.
  - **Cue list:** one row per cue. Columns are status, type icon, number, name, target, pre-wait, duration, post-wait and continue mode.
  - **Inspector:** tabs for the selected cue(s), under the list. It can be hidden or popped out, and several pinned inspectors can be open at once.
  - **Footer:** Edit/Show mode switch, toggles for the toolbox, masthead, sidebar and inspector, the cue count, the Settings button, and a Warnings button that only shows when something is wrong.
  - **Sidebar (right, optional):** Reset, Pause all, Resume all and Panic buttons, then two tabs:
    - **Lists & Carts:** pick the active list; a list can open in its own window.
    - **Active Cues:** every playing or paused cue with its elapsed and remaining time, a progress bar you can scrub, pause/resume and panic.
- **One list is active** (shown in the main window). GO, the playhead shortcuts and workspace MIDI/OSC act on it. Cue triggers and "all" commands work in every list.
- **Show mode** stops accidental edits: no inspector, no adding, moving or editing cues. Opening, saving and remote control still work. It isn't a security feature.
- **Status icons:** playing, paused, loaded, tailing out (stopped but an effect tail still sounds), broken (with the reason on hover), warning, flagged, crossfading (playlist), auditioning, output overridden.
- **Workspace reset** hard-stops everything, clears temporary changes, puts every playhead on its list's first cue and loads it.

## GO, playhead and transport

- **GO** starts the cue on standby, then moves the playhead to the next cue, or to the next cue after the whole sequence. Space by default.
- **Double-GO protection:** a minimum time between GOs, with the button outlined red while locked out. An option makes the GO key need a key-up before it works again.
- **Lock playhead to selection** (setting): on, selecting a cue moves the playhead; off, they're independent, so you can edit one cue while another stands by.
- **Panic** (Esc): fades everything out over the panic time (a workspace setting), then stops. A second Esc during the fade hard-stops at once. Esc can't be reassigned.
- **Stop** lets effect tails ring out. **Hard stop** cuts them.
- **Pause all** and **Resume all**. Per cue: pause/resume, stop and panic.
- **Preview** (V): plays the selected cue on its own, skipping its pre-wait. It doesn't move the playhead and doesn't run its auto-continue or auto-follow.
- **Load** (L): pre-buffers a cue so it starts instantly. **Load to time** (Ctrl+T) loads the standby cue or sequence at a time (negative counts back from the end) to rehearse from the middle.
- **Audition:** GO and Preview have Audition versions (⌥Space, ⌥V) that send audio to an alternative output patch (such as headphones) instead of the PA. "Always audition" turns GO into a blue Audition button. A normal GO on an auditioning cue moves it to the real outputs.

## Cues

**Every cue has:**

- **Number:** any text, unique in the workspace (`1`, `1.5`, `A`). `1` and `1.0` are different cues. Moving cues doesn't renumber them. An auto-number setting fills gaps (a cue between 2 and 3 becomes 2.5). There is also a Renumber tool (start, increment, prefix, suffix).
- **Name:** any text. If empty, it shows a default in darker text, such as the file name for an audio cue or "fade 3: Rain" for a fade.
- **Pre-wait:** delay before the action starts.
- **Duration:** length of the action. It's read-only for most types; for audio it comes from the trim and loops.
- **Post-wait:** only used with auto-continue. It counts from the cue's start.
- **Continue mode:**
  - **Do not continue** (the default).
  - **Auto-continue:** the next cue starts after the post-wait.
  - **Auto-follow:** the next cue starts when this one ends.
  - A chain of these is a **cue sequence** that one GO runs.
- **Target:** a file (audio) or another cue (fade, start, stop, and so on).
- **Notes:** rich text, shown in the masthead while the cue is on standby.
- **Colour:** 20 choices, plus an optional second colour used once the cue has run.
- **Flags:**
  - **Flagged:** a reminder; listed in Warnings.
  - **Auto-load:** load when the previous cue plays.
  - **Armed:** a disarmed cue does nothing, but its waits and continue still run.
  - **Skip if disarmed:** the cue is treated as if it isn't there.

**Triggers tab** (every cue):

- **Start the cue directly**, without the playhead moving:
  - Hotkey, a MIDI message (with Capture), a wall-clock time with days of the week, or timecode.
  - Any key except Esc, the up and down arrows, a modifier on its own, or keys already used by the workspace.
- **Fade & stop others** when this cue starts, over a time: same level (peers), this list, or all cues.
- **Duck/boost** the other audio in the list by so many dB while this cue plays.
- **Second trigger** (what happens if it's started again while playing): nothing (default), panic, stop, hard stop, hard stop and restart, devamp, or playlist next/previous. **On release:** letting go of the hotkey or MIDI note counts as the second trigger, for hold-to-play.

**Typing values:**

- Times can be typed as seconds, m:ss or h:mm:ss, to the millisecond.
- A dB value typed without a sign is taken as negative; boosts need a `+`.
- A blank level means -inf.

**Batch editing:** select several cues and the inspector shows only what they share. **Paste cue properties** (Ctrl+Shift+V) pastes chosen groups of properties (for example just the levels) from a copied cue.

## Audio cues

**Files:**

- Formats:
  - Recommended: WAV, AIFF and CAF.
  - Fine: AAC, M4A and MP4.
  - Supported but not recommended: MP3. Its decoder adds an unpredictable delay at the start.
- Any sample rate from 8 to 192 kHz is converted on the fly, so files don't need to match each other or the device.
- Up to 24 channels per file.

**Inspector tabs:** Basics, Triggers, I/O, Time & Loops, Levels, Trim and Audio FX (plus Objects, out of scope here).

- **I/O:**
  - The file, with Clear and Show-in-folder buttons.
  - Read-only file format (type, codec, channels, rate).
  - The **audio output patch** menu, including "(unpatched)", which plays nothing. An Edit button opens the patch editor, with the patch's channel count and rate.
- **Time & Loops:**
  - A waveform (all channels summed, or one channel picked from a right-click menu) with zoom.
  - **Start and end time:** drag the handles, type them, or press Shift+I / Shift+O at the play position. Select a range and press both to crop.
  - **Play count**, or loop forever.
  - **Slices:** markers (M to add, at least 0.05 s apart) split the file into sections, each with its own play count. A count of 0 skips the section; a letter loops it forever. Markers stored in WAV and AIFF files are imported.
  - **Rate:** 0.03 to 33×. It changes pitch like tape unless **Preserve pitch** is ticked.
  - **Integrated fade:** an envelope drawn over the waveform, either smooth or linear. It can be locked to the trimmed start and end or to the whole file. Changes take effect on the next start.
  - **Preview** (V) and **Reset** buttons.
- **Levels:** a **matrix mixer**.
  - The top-left cell is the cue's **main** level.
  - The top row is the cue output levels, and the left column is the input (file channel) levels, which can be named.
  - The grid is crosspoints (how much of each input goes to each output).
  - Levels add up in dB.
  - Changes are heard live.
  - **Gangs** link controls so they move together.
  - Buttons: **Set default levels** (from the template) and **Set all silent**.
  - An output that goes nowhere in the patch shows a grey fader handle instead of yellow.
- **Trim:** fixed trims on the main level, each cue output (and objects). Nothing can automate them; they're for correcting a file that's too hot, for example.
- **Audio FX:** a chain of plug-in effects, each with a bypass, an editor and drag-to-reorder. Effect tails are why a cue can be "tailing out" after it stops.

**Broken audio cue:**

- No file, a missing file, a file in the Trash, or a file it can't read.
- No patch, or the patch has a problem.
- A missing effect.
- Every slice set to play 0 times.

**Missing files:** a File Target Search tool looks through a folder you choose and its subfolders to relink them.

## Signal flow and patches

`file channels → cue matrix (Levels) → cue outputs → output patch matrix → device outputs → interface`

- An **audio output patch** belongs to the workspace.
  - It names a device and has a number of **cue outputs** (1 to 128, set per patch).
  - A **routing matrix** connects cue outputs to device outputs: any to any, at any level, with a main level.
  - Cue outputs can be named, and those names label the faders in every cue's Levels tab.
  - Effects can be inserted on cue outputs and on device outputs.
  - Cue outputs and patch outputs can be muted and soloed.
- A blank workspace gets one patch per output device. Patches can be reordered, duplicated, copied between workspaces, and exported or imported.
- Several patches can use the same device with different routing (for example one for the PA, one for headphones to audition with). A patch can follow the system's default output.
- **Sync:** cues on the same patch stay sample-locked to each other. Waits run on the computer clock, so cues started by waits are offset by a constant amount. Different devices drift apart unless they share a word clock.
- **Volume limits** (workspace): a maximum (default +12 dB) and a minimum (default -60 dB, treated as silent; it can be set from -40 down to -180).
- **Hardware** (an app preference): a buffer size per device, 512 samples by default.

## Fade cues

- Targets a cue, a list (it fades everything playing in it) or an output patch. The default duration is 5 s, changeable in the cue template.
- **Levels tab:** a copy of the target's matrix. Only the levels you click are active (shown yellow) and change; the rest are left alone.
  - **Set levels from target** (Ctrl+Shift+T) copies the target's current levels.
  - **Stop target when done** turns it into a fade-out.
  - **Absolute** (the default) or **relative** (add or subtract dB). An absolute fade cancels earlier relative ones.
  - Levels typed at or below the minimum, or as text, become -inf.
- **Curve tab:** separate shapes for rising and falling levels:
  - **S-curve** (the default)
  - **Custom**
  - **Parametric** (with an intensity)
  - **Linear**
- **Audio domain:** slider (like console faders), decibel, or linear. Equal power is parametric in the linear domain; equal gain is linear in the linear domain.
- **Audio FX tab:** fades a whole effect's settings from the target's to the fade's (not single parameters). It can also fade **rate**. Effects on outputs can't be faded.
- Fades on the same target run together as long as they don't touch the same controls. **Revert fade action** (Ctrl+Shift+R) undoes only what that fade changed. **Live fade preview** plays edits to a fade while its target plays.
- **Broken fade:** no target, or nothing set to change.

## Groups, playlists, carts and sequences

**Group cue modes:**

1. **Timeline:** every child starts together, offset by its own pre-wait. A timeline editor lets you drag, trim, slip and nudge children (Alt+arrows: 0.1 s; Shift+Alt+arrows: 0.01 s).
2. **Playlist:** children play one after another.
   - Options: shuffle, loop, and **crossfade** (a duration and separate fade-out and fade-in curves).
   - A second trigger can play the next or previous child.
   - A child shorter than the crossfade breaks the group.
3. **Start first and enter:** only organises the list. GO steps through the children one at a time.
4. **Start first:** GO starts the first child (and anything chained to it), and the playhead skips past the group.
5. **Start random:** plays a random child, without repeating one until all have played.

**Rules:**

- Groups collapse and expand (`<` and `>` for all).
- Creating a group with cues selected puts them in it.
- A group is broken if a child is.

**Carts:**

- A grid of up to 15×15 buttons, with no playhead.
- Every cell fires on its own and can be replayed. No continue modes, so no sequences.
- In edit mode the GO button reads "Preview".
- "Second trigger on release" turns cells into hold-to-play buttons.

**Sequence timing:**

- Pre-wait counts from the start command.
- Post-wait (auto-continue) counts from the cue's own start.
- Auto-follow starts the next cue when this one ends.
- **What moves the playhead:** GO and Audition GO move it past the whole sequence. Hotkey, MIDI, timecode and wall-clock triggers run the sequence without moving it. Preview runs one cue only.

## Other cue types

| Cue | What it does |
|---|---|
| Start | Starts (or resumes) its target. Doesn't move the playhead. Aimed at a list, it acts as that list's GO. |
| Stop / Pause | Stops / pauses its target. |
| Load | Pre-loads its target, optionally to a time (negative counts from the end); the rest of its sequence loads to that time too. |
| Reset | Stops its target and undoes temporary changes: fades, Target-cue changes, second colours, and temporary values set by remote control. |
| Devamp | On an audio cue, at the end of the current looping slice (or the whole cue), leaves the loop. It can also start the next cue at that moment, and optionally stop the target there for a clean handoff. |
| Go To | Moves the playhead to its target. |
| Target | Temporarily changes another cue's target (until reset or reopen). Can't target a Fade. |
| Arm / Disarm | Arms / disarms its target. |
| Wait | Just takes time; used inside sequences. |
| Memo | Does nothing; a note or a divider. |
| Group | See above. |
| Mic | Live input through the same levels and effects as an audio cue, from an input patch, with a channel count and first channel. Runs until stopped unless given a duration. |
| Network / MIDI / Timecode | Send OSC/text/hex, MIDI or MSC, or LTC/MTC timecode out. Out of scope for the first version. |
| Script | Runs AppleScript. Mac-only; no equivalent planned. |

## Remote control

- **OSC** over UDP and TCP on port 53000, with UDP replies to 53001. Plain text on UDP 53535 is read as OSC.
- **Access:** passcodes (four digits) give view, edit and control access separately, and unauthenticated access is off by default.
- **Replies:** JSON with a status of ok, error or denied. UDP clients drop after 61 s without traffic.
- **Addresses:**
  - Workspace: `/go`, `/go/{n}`, `/stop`, `/pause`, `/resume`, `/hardStop`, `/panic`, `/panicInTime`, `/reset`, `/playhead/{n|next|previous|nextSequence|previousSequence}`, `/select/…`, `/new {type}`, `/save`, `/showMode`.
  - Cues: `/cue/{n}/…`, `/cue_id/{id}/…`, `/cue/selected/…`, `/cue/playhead/…`, `/cue/active/…`, plus wildcards.
  - Per cue:
    - Transport: start, stop, hardStop, pause, hardPause, resume, panic, panicInTime, load, loadAt, preview, reset.
    - Settings: name, number, notes, armed, flagged, colour, continueMode, preWait, postWait, duration, startTime, endTime, playCount, infiniteLoop, rate, preservePitch, slice markers, `level/{in}/{out} {dB}`, mute and solo, patch, the fade settings, and secondTriggerAction.
    - Read-only: isRunning, isPaused, isLoaded, isBroken, isTailingOut, actionElapsed, percentActionElapsed, currentFileTime, `liveAverageLevel/{out}`.
- **Temporary changes:** a `/live` suffix makes a change that isn't saved and goes away on reset. `+`/`-` steps a value up or down, or cycles an option.
- **Events out:** clients send `/listen` to receive messages when a cue starts or stops, on GO, when the playhead moves, and on panic, pause, resume or reset.
- **MIDI in:** a workspace MIDI channel. Note/CC/Program messages can be mapped to GO, panic and so on, with Capture. MIDI Show Control: GO, GO n, STOP, RESUME, LOAD, ALL_OFF, STANDBY±, SEQUENCE± and RESET.
- **Timecode in** (LTC or MTC), per list: cues can have timecode triggers, with options for chasing jumps and what happens when timecode stops. Later work for us.
- **Remote tools:** an iOS remote and a Stream Deck plugin both work over this OSC. Collaboration lets other Macs edit a workspace live.

## Workspace settings

| Section | What it holds |
|---|---|
| General | Double-GO time, key-up GO, panic time, cue to run on open or close, auto-number increment, auto-load new cues, lock playhead to selection. |
| Files | Copy media into the project folder, timed backups, a backup before each save, rotating backups. The app sets how often autosave runs (5 to 600 s). |
| Display | Row size (small, medium, large), cart button size, Active Cues sort order. |
| Controls | Remappable keyboard shortcuts; workspace MIDI and MSC; OSC mapping. |
| Audition | Where each kind of output goes while auditioning: unchanged, nothing, or another patch. |
| Templates | Per-type defaults for new cues (for example a 3 s fade), and saved workspace templates. |
| Audio | Output patches, input patches, volume limits. |
| Network | OSC access, passcodes and ports. |

Settings can be exported, imported, and copied between workspaces.

**Saving:** the first save puts the workspace and copies of its media (in `audio/`) into a new project folder, so the folder can be moved to another computer.

## Keyboard (QLab's defaults, Mac keys)

**Transport:**

| Key | Action |
|---|---|
| Space | GO |
| V | Preview |
| L | Load |
| S | Panic selected (twice: hard stop) |
| P | Pause/resume selected |
| [ / ] | Pause all / resume all |
| Esc | Panic all (twice: hard stop) |

**Editing the selected cue:**

| Key | Edits |
|---|---|
| N | Number |
| Q | Name |
| O | Notes |
| T | Target |
| E | Pre-wait |
| D | Duration |
| W | Post-wait |
| C | Continue mode (cycles) |
| F | Flag |

**Making cues:** ⌘0 group, ⌘1 audio, ⌘2 mic, ⌘7 fade, and so on.

**Moving around:**

| Key | Action |
|---|---|
| ⌘↑ / ⌘↓ | Select previous / next |
| ⇧⌘↑ / ⇧⌘↓ | Move the playhead |
| - / = | Previous / next sequence |
| ⌥⌘↑ / ⌥⌘↓ | Move cues |
| ⌘J | Select cue |
| ⌘L | Sidebar |
| ⌘I | Inspector |
| ⇧⌘[ / ⇧⌘] | Edit / Show mode |

**Tools:**

| Key | Action |
|---|---|
| ⌘T | Load to time |
| ⌘R | Renumber |
| ⇧⌘T | Set levels from target |
| ⇧⌘R | Revert fade |
| ⇧⌘A | Always audition |
| ⇧⌘P | Live fade preview |

**Waveform:** ⇧I and ⇧O set the start and end; M adds a slice.

## Left out (not audio)

- **Video, Camera, Text:** video outputs, blend modes and NDI video. A video file's audio track does use the same audio tabs.
- **Lighting:** the light dashboard, light patch, command language and fixture library.
- **Object audio:** audio maps, marks, objects and spread. A possible later feature.
- **Script cues and AppleScript:** Mac only.
- **Licensing tiers**, the Mac setup guide and the macOS primers in the tutorials.
- **The tutorials:** mostly videos and downloadable example workspaces, with little written detail beyond what's above.
