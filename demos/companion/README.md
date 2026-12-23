# Companion

Pip is a small robot that lives on an M5Stack device (its body) and thinks
on the laptop (its mind). Here both bodies, a Core2 and a Basic, run as
emulators on the laptop; on the devices themselves, see Real devices.

```sh
bun demos/companion/run.ts    # the hub, two minds, the keeper and two emulator windows
bun demos/companion/story.ts  # the ten beats, headless, checked against the hub
```

The bodies build with PlatformIO (`pio`) and SDL2 (`brew install sdl2`) the
first time either runs. Without `ANTHROPIC_API_KEY` the mind answers from
a script; `story.ts --shots DIR` saves a PNG of each body after each beat,
and `--audio DIR` a WAV file of every line a body played (by default both
go under `.data/story`).

In an emulator window:

| Key or mouse      | Does                                                                          |
| ----------------- | ----------------------------------------------------------------------------- |
| click (Core2)     | touch: the bottom buttons, a list dragged; Talk held talks, as T does         |
| Left, Down, Right | buttons A, B, C: whatever the bottom button above each says                   |
| W                 | wake: the body looks up and dings, and tells the mind at most once a minute   |
| S                 | shake: stops the task the mind is running                                     |
| T (Core2, held)   | talk: records while held, stopping Pip mid-line; the mind hears it on release |

Type in the terminal that runs `run.ts` to talk to Pip from the laptop.
Closing a window kills that body; the conversation moves to the other one
once the hub has ended the child the dead body held or never started, about
three seconds later (its one-second lease, then the two seconds a body
child's work may wait).

A body's standard input takes `listen PATH`: the Core2 sends that WAV file
(16-bit PCM, mono, 16 kHz) as if T had recorded it, a piece at a time as
it plays; the Basic, which has no microphone, says so. What the Core2
records it puts chunked as it records, on a connection of its own, holding
only what it has not yet sent, and prints `heard BLOB SIZE held BYTES`, the
most it held at once.

## The look

Both bodies show Pip as the Clippy panel (`body/lib/Clippy`): Pip on the
left, always there and moving, his line in the speech bubble, a screen or
a gate in the panel's content area beside him, and the buttons A, B and C
along the bottom, each shown only while it does something. On a Core2, B
is Talk (held, it records); a Basic has no microphone, so B closes a
screen, or turns a long list's page when its other two keys choose.
Pressed, a key's button flashes down.

`kLooks` in `body/src/ui.cpp` maps each look to a portrait, and says how
long a look that marks a moment lasts once its line is said; then Pip
rests: asking while a gate or a screen's choice waits, measuring beside a
reading, idle otherwise, and the moment's line goes too unless a screen
is up. A look that lasts 0 is a state, kept until something changes it.
While a line's sound plays Pip is Speaking, his mouth following its
loudness; he lands on the line's look when it ends.

| Look      | Portrait  | Lasts | Bubble, when the body sets it itself | When                                  |
| --------- | --------- | ----- | ------------------------------------ | ------------------------------------- |
| asleep    | Asleep    |       | Zzz...                               | the mind has no body awake            |
| waking    | Surprised | 3 s   | Oh! I'm up.                          | picked up                             |
| idle      | Hello     |       | Hello!                               | at rest                               |
| thinking  | Thinking  |       | Hmm...                               | a turn of the mind's in flight        |
| speaking  | Hello     |       |                                      | a line said with no expression        |
| happy     | Happy     | 3 s   |                                      |                                       |
| proud     | Proud     | 4 s   |                                      | a task finished                       |
| puzzled   | Confused  | 3 s   |                                      | no microphone, not understood         |
| worried   | Worried   | 4 s   |                                      | the hub out of reach                  |
| alarmed   | Alert     | 3 s   | Whoa!                                | shaken                                |
| listening | Listening |       | Listening...                         | talk held                             |
| asking    | Curious   |       |                                      | a gate, or a screen's choice, waits   |
| measuring | Measure   |       |                                      | a screen shows a reading              |
| alone     | Tired     |       |                                      | a device with no Wi-Fi or hub to join |

The Wi-Fi icon in the corner says the link: searching until the hub first
answers, connected while it does, disconnected once it does not.

A screen the mind composes (`show_screen`, `mind/openui.ts`) is drawn with
the library's own widgets, 164 pixels wide:

| Catalogue                   | Widget                                                              |
| --------------------------- | ------------------------------------------------------------------- |
| Text (leading, before more) | the screen's title                                                  |
| Text (alone before Buttons) | Pip's question in the bubble, if it fits there                      |
| Text                        | a label (bold when the catalogue says so)                           |
| BigNumber, Gauge            | an LCD readout with its unit; a Gauge's range in the label under it |
| Bar                         | a progress bar                                                      |
| List                        | rows; dragged on a Core2, paged by Back and More on a Basic         |
| Row of Icon and Text        | a note: the icon beside its text                                    |
| Buttons                     | options with their icons, or the bottom buttons A and C             |
| a gate's question           | a card with the question icon; Allow (the default) on A, Deny on C  |

Pip's line goes in the bubble beside the screen: the screen sits under a
whole bubble (stacked), under a one-line bubble when the line fits one
(compact), or takes the whole area (exclusive, in a frame with its title),
the bubble showing over it only while the line is said. The first of those
that holds all of the screen is taken; a list shows as many rows as fit
and pages the rest. A line too long for the bubble is shown a page at a
time, each for as long as it takes to say; the whole line is still spoken.

A gate answered anywhere else, on the laptop or the other body, is taken
off the body still asking it: the mind cancels its question there once the
answer is recorded. A body that answers ends its own question first and sends the
answer once that has ended, so its question is done, never cancelled.

A body prints a line whenever what it shows changes, which the story
checks: `look LOOK PORTRAIT [A|B|C] TEXT`, with a default button starred and
a disabled one in brackets, and, while a screen or gate is up, its layout
and widgets before the text, as in
`look measuring Measure [Help|Close|Later] exclusive{frame "Desk tilt"; lcd 1.8 deg; label "left to right"} `.

`body/lib/Clippy` is Clippy 1.0.0, copied unedited with its font's licence
(`Arimo-OFL.txt`) from the release snapshot of `~/src/clippy/Clippy`. To
move to another release, copy that folder over it again.

## Sound

Pip speaks with macOS `say`, in the voice `VOICE.name` in `mind/config.ts`
names (Fred; `PIP_VOICE` names another, such as `"Rocko (English (US))"`),
and ffmpeg: the mind turns each sentence into
IMA ADPCM, mono, 16 kHz (about 8 KB a second, in 256-byte blocks of 505
samples) and puts it in run `pip`'s blobs; the body's `say` child is handed
it, reads it in 4 KB ranges and plays it as it arrives (through SDL on
an emulator, the speaker on a device), the bubble showing the line.
Headless, SDL's dummy driver plays it in real time.

A body also has sounds of its own, in `body/sounds` (IMA ADPCM like Pip's
speech, built into the program and read where it holds them), one for each
moment worth one; it prints `sound NAME` as one starts, which the story
checks:

| Moment                                                               | Sound   |
| -------------------------------------------------------------------- | ------- |
| powered on (once a power-on, never on a reconnect)                   | startup |
| woken: picked up after lying still, W, `wake` on stdin               | ding    |
| a gate opens (a Core2 buzzes too)                                    | chimes  |
| a task finished: the mind's proud face, sent at once                 | tada    |
| the hub out of reach, a line or recording that failed, no microphone | chord   |

Speech cuts a sound short and never waits for one; a sound asked for while
Pip speaks plays when the line ends; the talk key cuts everything; a sound
does not play again within 2 s of itself.

What the Core2 hears goes into run `pip` as the person and is turned into
a message to Pip. The run never erases its own values: the keeper
(`mind/keeper.ts`), an operator process holding a credential that may
erase, follows the run and erases each recording, by its blob, once its
transcript is recorded and the run is at rest. Two variables:

- `WHISPER_MODEL`: a whisper.cpp model file (`ggml-*.bin`), run with
  `whisper-cli`. Unset, the mind takes the first `ggml-*.bin` in
  `.data/models` (git-ignored); `run.ts` says at start which it hears
  with. With none, or set empty as the story sets it, the mind understands
  only the recording the story makes of "Can you hear me, Pip?", and for
  any other Pip says the laptop has no speech model.
- `SDL_AUDIODRIVER`: SDL's audio driver for the bodies; the story sets
  `dummy`.

The talk key records from the moment it goes down, so the first words
are kept; held past 400 ms the recording goes to the mind, its first part
first, and let go before that it was a tap: the recording is dropped
unsent (`recording dropped after MS ms: a tap`) and B does what a tap
does. On a Core2 the key going down stops Pip's line, since the one codec
cannot record and play at once.

A body prints `recorded MS ms, rms DB dBFS, peak N, BYTES bytes put` for
each recording, and the mind `heard MS ms, rms DB dBFS, peak N, BYTES
bytes; transcriber KIND` for what it was given, so a quiet or clipped
microphone shows in the logs without the recording leaving them.

## Real devices

The same body runs on an M5Stack Core2 and an M5Stack Basic: one program,
`body/src/device`, holds the entry point and the sound (M5Unified's
speaker, and on a Core2 its microphone); `body/src/emulator` holds the
emulator's; everything else is shared. What a body offers is the build's
(`BODY_TOUCH`, `BODY_MIC`, as on the emulator); what else the board has
(an IMU, a vibration motor) is what M5Unified finds at boot.

|               | Core2 (`core2`)                                   | Basic (`basic`)                                                  |
| ------------- | ------------------------------------------------- | ---------------------------------------------------------------- |
| controls      | touch panel; A and C touch buttons                | three physical buttons A, B and C                                |
| B             | talk, held                                        | the panel's B: Close, or More on a paged list                    |
| microphone    | yes                                               | none                                                             |
| speaker       | I2S amplifier                                     | the ESP32's DAC                                                  |
| IMU, motor    | MPU6886, vibration motor                          | none (a Gray has an IMU, and wakes and shakes)                   |
| RAM           | 520 KB, and 4 MB PSRAM: LVGL's pool there (96 KB) | 520 KB, no PSRAM: LVGL's pool internal (16 KB)                   |
| draw buffers  | 2 of 20 lines (25 KB)                             | 2 of 10 lines (12.5 KB)                                          |
| flash, table  | 16 MB, `default_16MB.csv`                         | 4 MB (16 MB on later ones), `huge_app.csv`: one 3 MB app, no OTA |
| pool, tokens  | `body/core2`: `body-core2`, `person-core2`        | `body/basic`: `body-basic`, `person-basic`                       |
| settings file | `body/device.env`                                 | `body/device.basic.env`                                          |

From `demos/companion/body`, each with its board on its own port:

```sh
pio run -e core2 -t upload --upload-port /dev/cu.usbserial-...
pio run -e basic -t upload --upload-port /dev/cu.usbserial-...
pio device monitor -b 115200 --port /dev/cu.usbserial-...
```

At boot a device tests itself and writes `selftest ...` lines to the
serial port: the board, memory at each step, the display, touch, the IMU,
a tone on the speaker, a second of the microphone, the vibration motor
(each that it has, or `none`) and the image's size. Without Wi-Fi it stays
on its own: Pip asleep, then idle, saying it has no Wi-Fi, answering its
buttons and the IMU.

### Settings

A device's settings are read when it is built, from the environment or,
for a name the environment leaves unset, from the git-ignored settings
file of the build's environment: `body/device.<env>.env` when there is
one (`body/device.basic.env` for `-e basic`), else `body/device.env`
(`NAME=value` lines, readable by you alone). The build says which file it
read, never a value, and writes them into a header under `.pio`:

- `BODY_WIFI_SSID`, `BODY_WIFI_PASSWORD`: the network to join.
- `BODY_HUB`: the hub, `http://ADDRESS:PORT`, the laptop's LAN address.
- `BODY_EXECUTOR_TOKEN`, `BODY_PRINCIPAL_TOKEN`: the body's two tokens,
  `body-<env>` and `person-<env>` in `.data/live/credentials.env`.
- `BODY_RUN`: the mind's run, `pip` unless it names another.

A mind's run that has ended (its model refused the key, say) decides
nothing more: `run.ts` says so and stops. Move `.data/live/hub.db` aside to
start a new conversation; the tokens beside it stay good.

`run.ts` makes the tokens at its first launch and keeps them in
`.data/live/credentials.env` (git-ignored, readable by you alone) for every
later one, so a device is built with them once; it prints which entries a
Core2 needs, never their values. `bun demos/companion/run.ts --new-tokens`
makes new ones for every credential, and the hub refuses the old ones from
then on: build both devices again. `story.ts` makes its own under
`.data/story` at every run and never touches these. To put a board's two
into its settings file without showing them, from `demos/companion`
(`BOARD=core2` and `FILE=body/device.env`, or `BOARD=basic` and
`FILE=body/device.basic.env`, after copying the Wi-Fi and hub lines of
`body/device.env` into it):

```sh
touch "$FILE" && chmod 600 "$FILE"
sed -i '' '/^BODY_EXECUTOR_TOKEN=/d;/^BODY_PRINCIPAL_TOKEN=/d' "$FILE"
sed -n "s/^body-$BOARD=/BODY_EXECUTOR_TOKEN=/p;s/^person-$BOARD=/BODY_PRINCIPAL_TOKEN=/p" \
  .data/live/credentials.env >> "$FILE"
```

### Running with the hub

The hub listens on loopback unless `COMPANION_HOST` says otherwise and on a
port of its own unless `PORT` names one. So: start
`COMPANION_HOST=0.0.0.0 PORT=8787 bun demos/companion/run.ts --without core2 --without basic`
(no emulator for a body whose device takes its pool; leave out only the
`--without` of a board you have not got), and build and flash with
`BODY_HUB=http://<laptop>:8787`. The hub then answers anyone on the LAN,
and the bodies speak plain http: their tokens cross the network readable
until they speak TLS. On Wi-Fi a call now and then waits out a lost packet,
so a device holds its runs' leases for 3 s, not the emulator's 1 s, and
takes the hub for gone only once its calls have failed for 3 s.

A body's ids are made from a nonce it draws at boot (the radio's random
number generator on a device), never from its clock; a device has no time
of its own, so its events carry the hub's, read from the hub's answers.
Every call to the hub is made on the body's link thread, never the one
that draws, each wait on the network bounded (1.5 s to connect or send,
2 s for an answer): a hub that goes away is shown as Pip saying its mind
is out of reach, and the body keeps drawing and answering its buttons
while it tries again. The body's two credentials, the speaker's range
reads and the recording's put share two connections to the hub. A frame
drawn more than 100 ms late prints `stall MS`; a redraw that took 40 ms
or more prints `drawn MS ms: PIXELS px in N flushes, MS ms of them
flushing`, and a loop whose link and panel work took 20 ms or more `ui MS
ms`.

### Memory

A device prints `memory WHEN: ...` at boot, after LVGL, after the audio
buffers, after association, after the link, during each line's first
range, with the hub lost and back, and every minute: internal RAM free,
its largest block and the least it has ever had, PSRAM, what LVGL's pool
holds and the most it was seen holding, and the stack each of the body's
tasks has left (the loop's, `pip-link`, the speaker's fetch and the
recording's put as `pip-io`, `pip-speaker`). The sizes are chosen from
those lines on a Basic, the tighter board: the loop's task 10 KB (it was
seen to use 4), the link's thread 16 KB (10.5 with a gate up), the fetch
and the put 16 KB (12: the line's range, the HTTP client's own and its
receive buffer); a line being said holds about 33 KB more (its thread and
its ring), and a Basic with every kind of screen, a gate and a long line
said kept at least 23 KB of internal RAM free.

### Controls

On a Core2, buttons A and C are the emulator's Left and Right and B held
is T, talk. On a Basic, A, B and C are Left, Down and Right: each does
what the panel's button above it says, and B never talks; a Basic has
no microphone. On a board with an IMU, picking it up after it lay still
for five seconds wakes it (W), and shaking it is S. On a Core2 a gate
buzzes as it opens.
