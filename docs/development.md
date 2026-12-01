# Development

Everything a contributor needs that a builder does not. The project overview,
and how to build one, are in the [README](../README.md).

The design spec is a private working document and is not in this repo, so the
`§` references in the code and in `docs/hardware.md` point at something you
cannot open. `docs/hardware.md` is the published record: everything in it was
measured on the actual hardware.

## Reading the code

About 8000 lines of product code (the brain, the phone and the admin page), 1000 of instruments and 8000 of tests. Read it in this
order — it follows the safety argument the design is built around, not the
order the data flows.

**Start with the test names, not the code.** `npm test` prints all of them
and they are written as sentences, so the output is a behaviour inventory you
can read in fifteen minutes. It is the cheapest map of the codebase there is.

The code is in three places. `core/` is what the brain and a body share — the
protocol, the voice chain, the strings. `server/` is the brain: it runs on a
computer, serves the admin page and the phone's page, and holds every key.
`phone/` is the body: the page the phone opens, which hears, plays, drives and
shows a face. `admin/` is the admin page (React). `test/layout.test.js` holds
the three apart: `core/` imports only `core/`, and the brain and the phone
never import each other.

1. **`phone/ftdi.js` + `phone/executor.js`** — the only code here that moves a
   physical object. `buildStream()` appends the stop byte *inside* the same
   buffer as the drive bytes, so the car stops even if the JS that was driving
   it dies; the renewal loops in `#renew()` and `#holdUntil()` exist to keep
   that guarantee bounded. If you read one thing, read these.
2. **`core/protocol.js`, `phone/body-link.js`, `server/link.js`** — the wire
   between a body and the brain, and the watchdog on each end: a body that
   hears nothing for a second stops the car by itself.
   `server/fake-body.js` is the reference a new body (the ESP32) copies.
3. **`core/brain.js`** — one conversational turn, start to finish: tool
   definitions, the system prompt, the validator that only ever accepts or
   discards (it never silently rewrites what the model asked for), then
   `handle()`.
4. **`core/audio/session.js`** — the state machine, and the only file allowed
   to make a decision. Start at `wantedSubscriptions()`, which is spec §5.3's
   table written as a table.
5. **`core/reflex.js` + `core/reflex-presets.js`** — the shortcut in front of
   the LLM. The question and what each answer does are the character's data,
   not code; the presets are only starting points. Every way the judge can fail
   ends in "ask the LLM as usual", and a fired answer's actions go through the
   same validator and the same body limits as the LLM's.
6. **`server/robot.js` and `phone/app.js`** — how each side is wired together.
   Every decision in them was made somewhere else.

`phone/dev.html`, `phone/dev.js` and `phone/panels/` are instruments rather than product; read
`docs/instruments.md` before changing them, and skip them until you need them.

## Bodies: capabilities, IO ops, commands, actions

Four layers; only the last two are a person's to write.

- **Capabilities** are what the body has: `hear`, `speak`, `show`, `move`
  (`CAPABILITIES` in `core/bodies.js`). They describe hardware, not behaviour.
- **IO ops** are the closed set of nine primitives the hardware can be told to
  perform: `pin.write`, `pin.read`, `pwm`, `i2c.read`, `i2c.write`, `adc.read`,
  `device.sample`, `device.measure`, `device.write` (`IO_OPS` in
  `core/io-program.js`). One op is one wire message, never a sequence. A
  `device` op names a resource with a known driver (`bme280`, `hc-sr04`,
  `tb6612fng`, `ws2812` today): `sample` returns telemetry, `measure` triggers a
  reading, `write` sends an actuator payload (see “A `device.write` payload”
  below for the two shapes a driver accepts). The raw `i2c`/`adc` ops are
  runnable too: they name a resource, and its address, bus pins and gain live
  on the resource (see “Resources, drivers and the configure handshake”).
- **Verbs** are the closed set of five things a body can be told to do as a
  whole: `drive`, `halt`, `voice`, `pose`, `draw` (`core/verbs.js`). Each one
  names the capability it needs (`needs`), the arguments it takes, and the
  sentence that bounds it (`bounded`) — a bound written only in a comment drifts
  away from the code that enforces it.
- **Commands** are a plugin's named IO programs: a name, an argument schema, a
  `timeoutMs`, and `run` — a list of ops whose `$name` slots are filled from the
  call. `commandProblem` checks one once at load; `expandCommand` turns one call
  into the ops to send, after checking the substituted values against the
  command's own schema. A command that ends in a read says `returns: true`, and
  hands back the last read's value, or the list of reads when the program reads
  more than once (a driver decodes that list).
- **Actions** are the model's vocabulary: a name, the `say` text that teaches
  when to call it, an optional args schema, and a `run` program of verb steps
  and command steps (`core/actions.js` checks the shape; `expand` fills an
  argument into each step and drops one that does not fit). `toolsOf(body)` in
  `core/brain.js` turns a body's actions into tools, then appends the fixed
  tools the template names in `fixedTools`: only `set_reply_language` exists,
  and `pet` and `tarot` name none.

A **body** is a template (`TEMPLATES` in `core/bodies.js`): its capabilities, its
ways (the source and the parts each one costs), its channels (`audio-in`,
`audio-out`, `screen`), its actions (`tools` on disk), its constraints, and an
optional display. There are five — `none`, `pet`, `tarot`, `toy`, and a hidden
`dry-run` (open the admin with `?bench`). It carries no persona, no reply mode
and no firmware: who the character is and how its answer is carried live in the
character file. `resolveBody(id, patch)` copies a template into the body a
character uses: a patch that carries its own `tools` is a body of its own, one
that does not follows `template ?? id` (`tools: null` is the explicit "inherit"
the admin writes), and an id with neither falls back to `none`. A character
written before the setting has no `body` key and stays `toy` (`bodyOf` in
`core/config.js`).

A **plugin body** is a `body.json` under `~/.bot-reborn/bodies/<id>/`, read once
at startup by `server/plugin-bodies.js` and registered with `registerPlugins`.
The file is the same four sections a saved body has — `hardware` (capabilities,
ways, channels, resources), `tools` (examples, commands, triggers), `display`,
and `constraints` — plus what a person reads (`parts`, `wiring`, `note`). A
manifest that names no hardware reads as the voice-only template; one that says
`capabilities: ["hear", "speak", "show"]` gets the channels those abilities
need even when the v1 flat file never named them. A refused manifest is one line
in the log, never a reason not to start. The format and an example are in
[`docs/hardware/plugin-example.md`](hardware/plugin-example.md); a plugin is
**simulator-only** until the bridge firmware exists.

`bodyProblem()` (`core/bodies.js`) is the single check on any body, template or
hand-written: it refuses an action that needs a capability the body lacks, a
trigger naming an action that is not there, a capability with no matching
channel, a malformed constraints list, and a body that both poses and draws (one
screen, one surface). `test/bodies.test.js` runs it on every template.

The dry run is in the table but not in the picker (`?bench` shows it). As far
as the model can tell it is the toy — the same prompt and the same four actions
— but every verb is only written to the brain's log, and no frame reaches the
screen. It is how the orders are read back with nothing to drive.

### Resources, drivers and the configure handshake

A resource is the only hardware a command may name, and the table is the whole
permission slip. Four kinds are accepted:

- `gpio`: `{ kind, name, gpio, direction, safe? }` — a plain pin. `safe` is the
  level (0 or 1) an output returns to on disconnect.
- `i2c`: `{ kind, name, sda, scl, address, speed?, driver? }` — a device on a
  bus. `address` is 0..127, `sda !== scl`, and `driver` is optional.
- `adc`: `{ kind, name, gpio, atten? }` — an input pin, with a gain from
  `0db`, `2.5db`, `6db`, `11db`.
- `device`: a semantic device (`bme280`, `hc-sr04`, `tb6612fng`, `ws2812`, plus
  the composed `sonar-servo`/`bme280-display`) for the `device.*` ops. These
  remain simulator-only and are **stage 4**, beyond the stage-3 bridge work; a
  hand-written plugin reaches hardware through `gpio`, `i2c` and `adc`.

**The address and the pins live on the resource, never on an op.** The ops
`i2c.read` (`{ target, read }`), `i2c.write` (`{ target, write }`) and
`adc.read` (`{ target }`) carry only the resource's name; `read` is 1..64
bytes, `write` is 1..64 whole bytes 0..255. `core/plugin-manifest.js` refuses a
manifest whose i2c address or pins are malformed, `core/io-program.js` refuses
an op that carries `address` or `pin`, and `core/protocol.js` refuses the same
op on the wire. A name that was never declared is refused at load and by the
bench; a bridge will hold the same table `configure` gave it.
`i2c.read` has no register argument: the register pointer is what the preceding
`i2c.write` to that device set, so a program that reads must write first.

The **driver registry** is `core/drivers/index.js`: a closed table of decoders
(`DRIVERS`, `bme280` today) that turns a returning program's raw read values
into a value the model can use. An `i2c` resource may name one; the loader
refuses a name the registry does not have, so a manifest cannot point at a
decoder that does not exist. `expandCommand` returns the name as `decode`;
`core/actions.js` attaches it to the last io step and the brain strips it
before the wire, then decodes the values the body sends back. Without a driver
the model gets the list of raw reads, which is honest rather than guessed.

`bme280` is the first decoder and sets the shape a device driver has to fit.
Its program is either two reads — the 26-byte temperature/pressure calibration
at register `0x88`, then the 8-byte data burst at `0xF7` — or three, with the
7-byte humidity calibration at `0xE1` between them, because the two calibration
blocks are not contiguous on the chip. The two-read form reports
`{ temperatureC, pressureHpa, humidityPct: null }`: a humidity reading computed
without H2..H6 would be invented. The three-read form fills `humidityPct`.
Calibration fields are little-endian; a wrong block length is refused with a
sentence, not decoded partially.

A command with `"returns": true` must have **at least one read and end on a
read** — that is its answer. One read is the whole value; more than one is the
list of reads, which a driver decodes (a BME280's two calibration blocks plus
its data). A trailing read without `returns` is refused, because its value
would be silently dropped.

A **`device.write` payload** is not pins and levels either: a strip frame or a
motor command is the driver's own language, so it has its own table,
`core/device-writes.js` (`DEVICE_WRITES`), and that table is the only copy of
it. Two drivers can be written to today:

- `ws2812`: `pixels` is 1..60 `[r, g, b]` triples, each channel a whole number
  0..255; sixty is the strip the bench models.
- `tb6612fng`: `direction` is `forward`, `reverse`, `coast` or `brake`,
  `speed` is a finite number 0..1, and the optional `load` is `idle`, `load` or
  `stall` — an idle shaft is not a stalled one, and the bench draws a
  different current for each.

A driver with no entry in that table has no write contract at all, so a write
through it is refused rather than guessed: `bme280` and `hc-sr04` only ever
answer a read, so they have no output to write. The contract checks the fields
it names and ignores the rest: an extra key is neither refused nor stored, so a
payload with a stray `standby` still runs and the bench's writer keeps only its
own fields. A misspelt extra key is therefore the same as not writing it:
`standbyy` is ignored exactly like `standby`. Nothing is clamped or rounded: a
frame of 61 pixels or a speed of 1.1 is a value the author did not mean, not one
to bend into a value they did.
The loader checks a literal payload at load (`commandProblem`) and checks the
payload a `$argument` produced again in `expandCommand`, which drops the whole
call with the driver's sentence. The simulator asks the same function before it
stores anything: `benchDeviceWrite` throws `bad-args: <sentence>`, so the bench
and a hand-written manifest refuse the same payload for the same reason. All of
this is **simulator-only**: a `device.*` op is refused on the bridge wire by
`core/protocol.js`, and the stage-4 drivers that would carry these writes to
hardware are not written yet.

A protocol-3 body is told what it owns before it is sent any op. Right after
`hello` the brain sends one `configure`:

```json
{ "type": "configure", "capabilities": ["hear"], "channels": ["audio-in"],
  "resources": [{ "kind": "i2c", "name": "env", "sda": 21, "scl": 22, "address": 118 }] }
```

`driver` and `part` are stripped: they are the brain's and the simulator's to
read, not the bridge's. So is every `device` resource: the bridge vocabulary is
gpio/i2c/adc, and sending a device would make `bridge_config` refuse the whole
table. The shapes are flat arrays and flat objects, so a
microcontroller can walk them without allocating. The body answers
`{ "type": "configured", "ok": true }`, or `ok: false` with a phrase the brain
logs once and does not retry. **Only `ok: true` opens the gate**: before it
arrives an op is refused with `bridge is not configured`, and the turn's trace
says so. A protocol-2 body never sees a `configure` and is ready as before.
The shared C vectors in `firmware/test/brain-messages.json` now carry
`configure` and the six `cmd` shapes, and the two parsers agree on every one.
`configure` is carried raw: only a truncated or over-4095-byte text is no
message, because the C table does not know a resource's shape; the
capability/channel/resource array types are `core/protocol.js`'s check before
the frame is sent, and `bridge_config.c` repeats the resource half as it builds
the table. The resource table is a second, host-tested step:
`bridge_config.c` turns the whole `configure` JSON into a bounded pin/i2c/adc
table and refuses one bad entry whole (`test_bridge_config.c`).
`configured` is brain-ward, so it is pinned as a body frame in
`test/firmware-vectors.test.js` and by exact output in `test_proto.c`. What is
still pending is the ESP-IDF app slice: handling `configure`/`cmd` in
`link.c`/`main.c`, the pwm/i2c/adc backends, flashing and real-board
acceptance.

Known parser differences, all pre-existing and deliberate:

- The C parser reads the length-limited prefix and ignores anything after the
  first JSON value, so trailing bytes after a valid frame still parse
  (`parses_only_len_bytes` pins the prefix hand-off); `core/protocol.js`
  requires the whole string.
- An unknown op name, and every `device.*` op, is carried by the C parser and
  refused on the wire by `core/protocol.js`. The bridge decides what it
  executes, so these are never brain-sent ops.
- `configured` is brain-ward, so it cannot live in the brain→body vector file;
  the writer test in `test_proto.c` and the body-frame test in
  `test/firmware-vectors.test.js` cover it.

The simulator answers both: the board runtime (`sim/firmware/runtime.js`)
installs the table and then acks `configure`, `sim/main.js` stores the table it
carried, `sim/bus.js` is a fixture bus keyed by `(sda, scl, address)` plus
named ADC inputs, and `sim/bench-io.js` resolves a `target` against that table
before asking the bus. `sim/live-bus.js` gives a live session the smallest
fixture: a placed BME280 on the declared pins answers one fixed sample, and
every declared ADC input a constant. A device that is not at that endpoint
answers `unavailable`, never zeros, and an undeclared input or address is
refused the same way. The fake bus and the real path share `core/drivers`, so
the bench and a bridge cannot decode the same bytes two different ways.

### Demos are bodies

Every demo that builds a robot names the body it builds: `sim/recipes.js` says
Audio only is `none`, Audio + screen is `pet`, and Audio + toy robot is `toy`;
`sim/projects.js` gives the tarot build its own `tarot`. The project panel reads
that id and offers the one step that settles the paired character
(`sim/body-next-step.js`). A built-in template counts as installed; only a
module can be missing. A demo that never names the ESP32 — the LED loop and the
power rail — is built without one (`planUsesBoard` in `sim/plan.js`), so the
controller only sits on a bench that actually wires it. Switching to a template
is `switchBody` in
`core/body-switch.js`: it writes `tools: null` so the template's own actions
apply, keeps a person's own actions that the new body can run, and names the
rest. Pairing is not gated on that answer — pairing chooses the character, and
the body question follows it.

Some demos are not character bodies at all. A **bench body** lives in
`sim/bodies/<id>/body.json` with the same manifest shape plus `behaviors`, and
the workbench runs it with no firmware and no character. `button-led` is the
first: its behavior says the button reading low runs `led_on`, and its project
is generated from the same `wiring` (`projectFromBody`), so moving the LED is
one resource and one link. Behaviors are bounded — at most 16, level/edge or
`everyMs >= 50`, commands only, no returned values — and validated by
`core/behaviors.js`; `sim/behavior-runtime.js` executes them. A bench body has
`adoptable: false`, so it never appears as a character to switch to.

The device lessons are bench bodies too: `bme280-readings`,
`distance-reader`, `proximity-servo`, `environment-display`,
`motor-driver-basics` and `status-light-strip`. Their manifests use `device`
resources and the `device.sample`/`measure`/`write` ops (`bme280`, `hc-sr04`,
`sonar-servo`, `bme280-display`, `tb6612fng`, `ws2812`); `projectFromBody`
generates their wiring. No project names a `sketch-*` any more. The two
composite sketches that remain in `sim/firmware/sketches.js` are reading
examples for the firmware studio, not a project's program.

The UI keeps the three apart: the firmware drawer lists only flashable
programs (`body` and `my firmware`); a project that runs a `sketch-*` shows a
read-only **Simulation model** view with no Flash/Download/Copy; a bench body
or a circuit with no controller has no firmware drawer at all. `sim/main.js`
decides the drawer's visibility from `planUsesBoard`/`activeProject`, and
`sim/ui/firmware-studio.js` renders the read-only simulation state. In the
data, a sketch is `simulation: 'sketch-*'` with `firmware: null`; `planSteps`
therefore has no flash step, and `startPlan` sets the board's model state
without flashing anything.

A character file has no version number. An older brain reading a file written by
a newer one silently drops the keys it does not know — a body's `tools`, for
instance — so a hand-written body comes back as its template with nothing said.
Keep the brain and the characters together; there is no migration to run when
going back a version.

### Adding an action

No code and no firmware. In the admin's Body tab, open **Actions** and edit the
JSON: copy the template's actions first ("Copy this template"), then change one
or add one. The editor validates the edit with `bodyProblem` and shows the
sentence when it refuses; a whole edit is saved and takes effect the next time
the body connects.

An action is `{ name, label, say, args?, run, returns?, rules? }`:

- `name` is what the model calls — lowercase, digits and `_`, and not
  `set_reply_language`, which is reserved.
- `say` is the only thing that teaches the model *when* to call it.
- `run` is a list of steps, each `{ verb, args?, each? }` or
  `{ command, args? }`. `args` values written as `$name` are filled from the
  call's arguments; inside an `each` step, `$each.field` is the current element.
  Only the five verbs and the body's own commands may appear, and a step is one
  or the other — a line carrying both is refused.
- Everything it asks for has to exist: a `pose` name in `core/poses.js` or a
  `voice` clip in `core/audio/sfx.js` written literally is checked now, and a
  command name no body carries is refused by name.
- `returns: true` is only for a single step that produces a value: a `draw` step,
  or a command whose last op is a read (`"returns": true` on the command). That
  is the one result the model is asked again with — a card, or a pin level. A
  `draw` or a returning command used without it is refused, because the brain
  would resolve it and drop the value where the model never sees it.
- `rules` is a paragraph appended to the system prompt after the body's own.

### Adding a verb

This one is hardware. A verb is only real if the firmware can be told to do it,
so the work is three places and a test:

1. A message or frame the firmware already answers — `move`, `stop` and `hush`
   on the body socket (`core/protocol.js`), or a screen frame over
   `server/screen-link.js`. A new one means new firmware; the shared cases in
   `firmware/test/brain-messages.json` are judged by both parsers
   (`test/firmware-vectors.test.js` and `firmware/test/test_proto.c`), so add
   one there.
2. A row in `VERBS` (`core/verbs.js`) with `needs`, `args` and `bounded`.
3. A carrier for it in `makeExecutor`/`CompositeExecutor` (`server/robot.js`),
   which is where each verb is handed to the motors, the screen, or the log.
4. `test/verbs.test.js` pins the five names and what each one needs; it has to
   change with the table. Nothing compares that list to the firmware sources, so
   keeping the two in step is a review duty, not a test.

Adding an action never needs a verb. A verb that no firmware or brain implements
would be a promise with nothing behind it, which is why the layer is closed.

### The prompt

`buildSystemPrompt()` (`core/brain.js`) assembles the prompt from the character
and the body, not from an id: the persona (the admin's, else the preset seed —
`presetPersona` in `core/bodies.js`, which also has the reply-aware variants),
then the body's `constraints` in the order it keeps them, then the rules the
character's `reply` adds (`tts` says the answer is read aloud; `clips` says not
to write words), then each action's `rules` in `actions` order, then — for a
body that answers in `tts` and has a recorded preference — the line naming the
reply language. A body that answers in clips gets no such line. There is no
`prompts.voice` or `prompts.rules` any more: a preset's old voice is its persona
seed and its old rules are its constraints, and a legacy character file is
normalized on read (`core/config.js`). `test/prompts-golden.js` freezes the
prompts of the toy, the voice-only body, the pet and the tarot reader byte for
byte, so a change to any of those strings is a decision, not a snapshot update.
The dry run has no prompt of its own: it carries the toy's.

### The screen and the caption

A body with the `show` capability opens a second WebSocket, and only JPEG
frames cross it (`server/screen-link.js`): the handshake is the body link's,
and each frame is already sized for the panel that asked for it. Two animators
produce those frames, the pet's and the tarot reader's, in `server/robot.js`.

**Where the frames come from.** `display.anims` names the source. `pet` and
`tarot` are built in (`server/pet/frames/`, `server/tarot/cards/`), loaded once
at startup and shared by every character. Any other name is a body's own source,
read from the `frames/` directory inside that body's directory — beside its
`body.json` (`~/.bot-reborn/bodies/<dir>/frames/`; `<dir>` is the directory
entry the loader read, which may differ from the body's id). `server/plugin-bodies.js`
records the path on the body (`framesDir`) after finding the directory itself,
never from a path a manifest wrote, so a custom name cannot point the brain at
another body's files. The path is recorded even when the plugin's default
`display.anims` is a built-in, so a character can override the source to the
plugin's own frames; the resolver ignores it while the effective anims is
`pet` or `tarot`. A custom source is drawn by the pet animator because the
directory is in the pet's format:

```
frames/
  manifest.json
  160x128/<anim>/000.jpg …
  240x240/<anim>/000.jpg …
  320x240/<anim>/000.jpg …
```

`manifest.json` lists the panel `sizes` and the `anims` map; each animation names
`fps`, `frames` (the count) and `loop`. The pet animator asks for the three
rests (`rest-lie`, `rest-sit`, `rest-stand`), the transitions between them
(`lie-sit`, `sit-lie`, `lie-stand`, `stand-lie`, `sit-stand`, `stand-sit`) and
the two tricks (`shake`, `spin`); a custom body can carry all of them or fewer.
An animation is loaded only when every frame exists at every size the manifest
lists, because half an animation would stutter — a missing file leaves that
animation out with one line, and the rest still load.

A custom frame set is author-written data, so the loader treats every name as a
path segment: a size key must look like `320x240`, an animation name like
`rest-lie`, and a frame like `000.jpg`. The real frames root is resolved once,
and every size directory, animation directory and frame is walked against it
with `lstat`/`realpath`: a symlink at any component, a path outside the root,
or anything that is not a regular file is refused. The manifest may list at most
32 sizes. The read happens on the connection that first needs the source,
synchronously, with a total budget of 200 directory/file lookups and 8 MB per
set; a set over that is refused with one line rather than stalling the brain or
logging without bound. The repository's built-in dog is trusted art loaded at
boot and has a higher ceiling of its own.

A missing custom frame set is not a crash: the body connects and answers, the
pet animator simply never starts, the screen is kept blank with a solid JPEG
(repeated about once a second, so a backpressured or late screen still gets it)
and one line says why (`screen: no frames directory for <name> — the screen will stay
blank`, the manifest loader's sentence, or `… has no animations …`). The answer
is cached with the body's frames, so a reconnect does not repeat the line, and a
missing source never falls back to the built-in dog. The cache is not evicted in
this slice: after replacing a frame set that loaded or failed, restart the brain
to read the new files. `pet` and `tarot` are the only
display art committed to this repository; a plugin brings its own `frames/`, and
no custom frame set ships here. The admin shows the effective source and where
those files go and offers no upload — the page cannot write the `frames/`
directory; the art is filesystem-only.

A **caption** is the reply written across the bottom of that frame. It is
opt-in per character: `display.caption` is `{ lines, maxChars }`, the templates
carry only `anims` (`core/bodies.js`), and `server/robot.js` builds a caption
layer only for a connected body that has both a `screen` channel and a caption.
A body with neither never builds the layer and never draws a band.

The layer is built before the animator because the animator feeds it: every
animation frame becomes the caption's new base (`nextBase`), and the screen is
sent the frame directly only while no caption is up — otherwise the band would
flicker between a bare frame and a captioned one. `Brain` writes the turn's
final reply into the caption before it returns (so a body that answers in
sounds still shows its words), and clears it as the next turn starts: the last
reply must not stay up while the robot is thinking about something else.

The band is static, so the layer redraws at 2 fps (`FPS` in
`server/screen/caption-layer.js`); the picture under it is what moves. A
caption expires after 8 s (`TTL_MS`) and sends the latest animation frame once,
so a reply nobody answers gives the screen back on its own; when a size has no
animation frame, a cached dark fallback is sent instead, and `stop()` sends one
of the two back to a screen socket that outlived its body. The TTL is renewed
when the first reply audio is queued, because synthesis can take longer than
8 s. At most one render batch is in flight: a second text waits for the first
to finish and only the latest is drawn, so a frame that is late is a frame of
the wrong thing. A frame sharp cannot draw is logged once and clears the band.

`server/screen/caption.js` holds the two halves. `wrapCaption(text, limits)`
wraps to the panel's cell budget — an ASCII code point counts half a cell and
every other one counts one, so CJK breaks anywhere while Latin words keep
together unless one alone is wider than a line — and text past the last line
ends in `…`.
`createCaptionRenderer().render(base, size, lines)` then composites an SVG band
over the base JPEG with **sharp**, a runtime dependency installed with the rest
of `npm install`. Sharp is imported lazily inside `render`, so a brain without
it still boots, animates and speaks; only the caption fails, and the preview
route answers 501 with the loader's sentence instead of taking the boot down
with it. A line too wide for its panel is shortened to fit and logged once per
reply, and a round panel budgets the chord of its disc rather than the square's
corners.

The text is drawn from a system font stack, not a font shipped in this repo:
`'PingFang SC', 'Noto Sans CJK SC', 'Helvetica', 'Arial', sans-serif`. macOS
has PingFang SC. On Linux install Noto Sans CJK (`fonts-noto-cjk` on Debian and
Ubuntu); a host with no CJK font still sends frames, with tofu where the
Chinese should be.

`POST /api/screen/preview` (`server/admin-api.js`) draws what a caption will
look like before the body is online: the same wrapper and the same renderer
over the dark plate a frame with no picture gets. It takes
`{ text, lines, maxChars, size? }` — a non-empty string of at most 1000
characters, 1–4 lines, 10–200 cells, a size from `frameSizes()` — and answers a
JPEG, or one sentence naming the field that is wrong. It is the route the
admin's Display editor calls.

The board has not changed for any of this: it still receives a JPEG on the
screen socket and decodes it. Nothing under `firmware/` knows a caption exists.

Two habits that pay off here. **The comments carry the argument, not a
description of the code** — where one says why some other approach was rejected,
that rejection is usually load-bearing. And when you want to know what a guard
is for, **delete it and run the tests**: the three nastiest defects found so far
were all found exactly that way.

## Running it

```bash
npm install
npm run setup            # once: models, a Node check, one build — says what is missing
npm start                # the brain on :8787, and the admin page in your browser
npm run dev              # the same, for changing the pages: edits show without a build
```

Tested on Node 24.13.1; the floor is what the locked Vite accepts, `^20.19.0 || >=22.12.0`. `npm run setup` is a check, not
an installer: it fetches the two models and builds the pages, and it names the
next step for anything else it finds.

The admin page is at `http://localhost:8787/` and opens only on that machine,
as does the wiring simulator at `/sim/`. The phone's page is at
`http://<this machine>:8787/phone/`; a phone needs Chrome's
`unsafely-treat-insecure-origin-as-secure` flag set to that origin before it
may use USB or the microphone there (the README has the steps).
`server/fake-body.js` drives the whole brain from a WAV file, with no phone.

All three pages are one Vite build (`vite.config.js`, into `dist/`).
`npm start` runs it when any page, `core/` or the config is newer than
`dist/`, and does not start if it fails: the phone runs the built pages, and
an old build would hand it a `core/` the brain no longer speaks.
`npm run build` runs it by hand. `npm run dev` skips it: Vite runs inside the
brain, on the same address and port, so a phone keeps its flag. A saved page
file reloads the page (admin's React components update in place, keeping
their state); a saved file under `server/` or `core/` restarts the brain, and
a connected body reconnects. Which addresses the network may open, in either
mode, is the table in `server/pages.js`.

```bash
npm test             # node --test and the admin page's vitest — no browser
npm run typecheck    # tsc --noEmit, strict, over core/, server/, phone/, sim/, test/ and admin/
```

## Simulator device pack

`sim/parts.js` owns physical pins and seating, `sim/devices/catalog.js` owns
capabilities, properties and the future firmware contract, and
`sim/electrical/evaluate.js` resolves bounded source/regulator/load networks.
Device-specific evaluators (`digital-inputs.js`, `servo.js`, `motor-driver.js`,
`ws2812.js`, `ssd1306.js`, `bme280-evaluate.js`) add state without guessing
firmware pin modes. `sim/lessons/` holds bilingual lesson content and
`sim/projects.js` the guided projects.

To add a device: add a checked-in note under `docs/hardware/`, a `PartDef`, a
catalogue row with properties/firmware contract, a procedural visual, a
capability evaluator and tests, a five-stage lesson and at least one project.
Keep unsupported networks explicitly unsupported; do not treat a missing model
as a working circuit. Solver limits are listed in each hardware note: no SPICE,
no thermal or timing simulation, no charging chemistry, no arbitrary resistor
networks.

The hardware notes are the source of truth for selected variants:
`sim-power-sources.md`, `sim-digital-inputs.md`, `sim-ssd1306.md`,
`sim-sg90.md`, `sim-tb6612-motor.md` and `sim-ws2812.md`.

### Trying Volcengine (`豆包语音`) with a real key

The Volcengine adapters (`server/providers/stt-volcengine.js`,
`server/providers/tts-volcengine.js`) were written from the docs and tested
against fakes. A few things only a real API key (new console, one `X-Api-Key`)
can settle. STT uses `一句话识别` (one-shot recognition) on the 2.0 model, so
first enable **`豆包流式语音识别模型 2.0（小时版）`** in the Volcengine console for
that key. Those are console product names, kept verbatim because that is what the
console shows.
Pick "Volcengine 火山引擎" for STT and TTS on a character, then:

- [ ] **STT Test button** on the admin page shows the check clip's words. If it
      fails, the error names Volcengine's status code. A 401 or 403 straight
      away usually means the 2.0 resource is not enabled for the key.
- [ ] **TTS Test button** plays `小何`, the preset voice, in the browser. Also note whether the last
      line of the answer carries code `20000000`. The docs only describe `0`, and
      the adapter lets `20000000` through just in case; if it never appears, that
      exception can go.
- [ ] **Voices outside the list.** Under "Other", try one 1.0 voice (`…_mars_bigtts`)
      and one `ICL_…` voice. Write down in the preset comment whether each one
      works on `seed-tts-2.0`.
- [ ] **A real turn on the robot.** Speak, hear the answer from the robot's
      speaker, and interrupt it mid-sentence. Check the brain log for `[stt]` and
      `[tts]` faults.

`stt.prompt` is not sent to Volcengine. Sending the robot's last reply as the
recogniser's `context` is planned separately.

## Tarot card pictures

The pictures the tarot screen shows are committed in `server/tarot/cards/`, so running the brain needs nothing below. You only need it to change how they look:

```
node tools/tarot/fetch.js   # once: 78 public-domain Rider-Waite-Smith scans from Wikimedia Commons into tools/tarot/source/, and Noto Sans SC into tools/tarot/fonts/
npm run tarot:render        # redraws every picture for each screen size
```

The scans and the 17 MB font file are git-ignored; the font's licence (SIL OFL) is `tools/tarot/fonts/OFL.txt`. Card names are drawn in Noto Sans SC, never a system font. Commons throttles fast clients, so `fetch.js` may stop part way: run it again, it keeps what it has.

## Security

**Your API keys live on the computer that runs the brain**, in one JSON file
per character under `~/.bot-reborn/characters/`, readable only by your user.
They are sent only to the providers you configured. Anything that can read
your files can read them.

The admin page, which shows keys and tokens, answers only requests from that
machine. The phone's page is open to your network and holds no key; a body is
let in only with a character's token, which the QR code carries in the part of
the URL that is never sent to a server. Anyone on your Wi-Fi who has the token
can be that character's body — replace the token on the admin page if it
leaks.

## Browser support

WebUSB is available in Chromium-based browsers (Chrome, Edge, Opera) only.
Firefox and Safari do not implement it.
