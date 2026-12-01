# Body plugin example: a servo

A body plugin is a body the brain reads from disk: one directory per body under
`~/.bot-reborn/bodies/` (or `$BOT_REBORN_HOME/bodies/`), with one required file,
`body.json`. A body that draws its own animation also has a `frames/` directory
beside it (see [Your own frames](#your-own-frames)); anything else in the
directory is ignored.

**A plugin is simulator-only for now.** The workbench answers `pin.write` and
`pin.read` and carries `i2c.read`, `i2c.write` and `adc.read` to its fixture
bus; `pwm` is expanded by the brain but has no pulse model on the bench yet.
The bench's i2c devices and ADC inputs are fixtures (`sim/bus.js`,
`sim/live-bus.js`), not sensors: a placed BME280 gives a fixed plausible sample
on the declared pins, and an ADC input a constant; an address, pin or input
nobody declared is refused rather than answered with zeros. The `device.*` ops
and their drivers are stage 4, beyond this bridge work. On the firmware side the
protocol 3 contract exists and is host-tested for pins: `body_logic` parses
`cmd` and writes `result`, and `bridge_io` keeps the pin allowlist and restores
each output's `safe` (`test_proto`, `test_bridge_io`, `test_bridge_loop`).
What is missing is the ESP-IDF bridge app that carries those calls to
`driver/gpio.h` and executes the i2c/adc ops in C, so the shipped body firmware
still speaks protocol 2 and the brain turns a plugin body away from it with
`bridge`.

## Install

Create `~/.bot-reborn/bodies/my-servo/body.json`:

```json
{
  "id": "my-servo",
  "label": { "en": "Servo arm", "zh": "舵机摆臂" },
  "parts": ["esp32", "sg90"],
  "hardware": {
    "capabilities": ["hear", "speak"],
    "ways": [{ "source": "board", "needs": [{ "part": "board" }, { "part": "mic" }, { "part": "amp" }] }],
    "channels": ["audio-in", "audio-out"],
    "resources": [
      { "kind": "gpio", "name": "sig", "gpio": 5, "direction": "output", "safe": 0 }
    ]
  },
  "tools": {
    "commands": [
      {
        "name": "point",
        "args": {
          "type": "object",
          "required": ["angle"],
          "properties": { "angle": { "type": "integer", "minimum": 0, "maximum": 180 } }
        },
        "timeoutMs": 500,
        "run": [{
          "op": "pwm",
          "args": { "pin": "sig", "value": "$angle", "map": { "from": [0, 180], "to": [500, 2400] } }
        }]
      }
    ],
    "examples": [{
      "name": "point_at",
      "label": { "en": "Point the arm", "zh": "转动摆臂" },
      "say": "Point the servo arm at an angle in degrees.",
      "args": {
        "type": "object", "required": ["angle"],
        "properties": { "angle": { "type": "integer", "minimum": 0, "maximum": 180 } }
      },
      "run": [{ "command": "point", "args": { "angle": "$angle" } }]
    }]
  },
  "constraints": ["You cannot move; do not offer to go anywhere."]
}
```

Then restart the brain: plugins are read once, at startup. The `my-servo` card
appears in the **Body** tab, and its `point` command can be called
from an action of your own.

## The fields

- `id` names the body: it must start with a lowercase letter, then lowercase
  `a-z`, digits, `_` or `-`. It may not be one of the five templates (`none`,
  `pet`, `tarot`, `toy`, `dry-run`), nor a plugin that is already loaded. A
  character that picks this body stores the id in `body.template`.
- `label` is the card's name in English and Chinese; both are required.
- `parts` lists the devices the body expects (`esp32`, `sg90`,
  `button-module`, …). The loader requires a non-empty list of names; the
  workbench does not seat them from here yet.
- `hardware` is the body's physical half. `capabilities` is any of `hear`,
  `speak`, `show` and `move`; `ways` says how the body is reached and which
  parts that costs; `channels` is the streams those abilities need
  (`audio-in`, `audio-out`, `screen`). The three default to the voice-only
  template when the file names none, and a file that names capabilities but no
  channels gets the channels those capabilities imply. `resources` is the
  permission slip: the only hardware a command may name. Three kinds are
  runnable, and each carries its own address and pins:

  | kind | fields | used by |
  | --- | --- | --- |
  | `gpio` | `name`, `gpio`, `direction`, `safe` (outputs) | `pin.write`, `pin.read`, `pwm` |
  | `i2c` | `name`, `sda`, `scl`, `address` 0–127, optional `speed`, optional `driver` | `i2c.write`, `i2c.read` |
  | `adc` | `name`, `gpio` 0–48, optional `atten` (`0db`, `2.5db`, `6db`, `11db`) | `adc.read` |

  `direction` is `input` or `output`; an output also needs `safe`, the level
  (0 or 1) the pin returns to when the body disconnects. An `i2c` resource needs
  different `sda` and `scl` pins; its `driver` names a brain-side decoder
  (`bme280` today) and must be one the brain knows. The address and the pins
  live **on the resource, never on an op**: a command names the resource by
  `target`, and the loader refuses an op that also carries `address` or `pin`.
  A `device` resource is the older semantic kind for the `device.*` ops; those
  and their drivers are **stage 4**, not part of this bridge work, so a
  hand-written plugin should reach hardware through `gpio`, `i2c` and `adc`.
- `tools.commands` are named IO programs. `args` is the schema of the values the
  caller supplies, `timeoutMs` is required (1–5000 ms), and `run` holds the ops
  in order. `$angle` (any other `$name`) is replaced by that argument, and the
  substituted value is checked against `args` before any op is built. A `pwm`
  step may carry one linear `map`, whose output is clamped to its `to` range. A
  command that ends in a read must also say `"returns": true`; it then has **at
  least one read and ends on a read**. One read is the value the model reads
  back; when the program reads more than once, the model gets the list of reads,
  and a driver decodes that list (a BME280's calibration blocks plus its data).
- `tools.examples` are the model's tools: the action list the character may
  adopt at install. `tools.triggers` maps a physical event (`shake`, `button`)
  to one of those actions.
- `display` needs `show` and the `screen` channel, and has two parts: `anims`
  names the animation source — `pet`/`tarot` for the built-in renderers, or your
  own name (see [Your own frames](#your-own-frames)) — and `caption` —
  `{ "lines": 2, "maxChars": 40 }` — is the optional text layer the brain draws
  over it. A body with no `caption` shows no reply text. `"caption": null` is
  the removal sentinel: it clears a caption an override added without touching
  `anims`, while `display: null` removes the whole display, animation included.
  `displayProblem` refuses a caption that is not an object of two positive whole
  numbers. `constraints` are the hardware facts the model must keep, one string
  each.

### Your own frames

A body that shows its own art names it in `display.anims` and puts the frames in
`frames/` beside its `body.json`:

```json
{
  "id": "my-dog",
  "label": { "en": "My dog", "zh": "我的狗" },
  "parts": ["esp32", "screen-st7789-240"],
  "hardware": {
    "capabilities": ["hear", "speak", "show"],
    "ways": [{ "source": "board", "needs": [{ "part": "board" }, { "part": "mic" }, { "part": "amp" }, { "part": "screen" }] }],
    "channels": ["audio-in", "audio-out", "screen"],
    "resources": []
  },
  "display": { "anims": "my-dog" },
  "tools": {
    "examples": [{
      "name": "sit_down",
      "label": { "en": "Sit", "zh": "坐下" },
      "say": "Sit down.",
      "args": { "type": "object", "properties": {} },
      "run": [{ "verb": "pose", "args": { "pose": "sit" } }]
    }],
    "commands": [],
    "triggers": []
  },
  "constraints": ["You cannot move; do not offer to go anywhere."]
}
```

The directory is the pet's format, not a second one:

```
bodies/my-dog/
  body.json
  frames/
    manifest.json
    160x128/rest-lie/000.jpg …   # `frames` files, numbered from 000
    240x240/rest-lie/000.jpg …
    320x240/rest-lie/000.jpg …
```

`manifest.json` lists the panel sizes and each animation's `fps`, frame count
and whether it loops:

```json
{
  "sizes": ["320x240", "240x240", "160x128"],
  "anims": {
    "rest-lie": { "fps": 8, "loop": true, "frames": 3 },
    "lie-sit": { "fps": 10, "loop": false, "frames": 2 },
    "rest-sit": { "fps": 8, "loop": true, "frames": 3 },
    "shake": { "fps": 10, "loop": false, "frames": 2 }
  }
}
```

The pet animator asks for `rest-lie`, `rest-sit`, `rest-stand`, the transitions
between them (`lie-sit`, `sit-lie`, `lie-stand`, `stand-lie`, `sit-stand`,
`stand-sit`), and the tricks `shake` and `spin`; a custom body may carry all of
them or fewer. An animation is used only if every frame exists at every size the
manifest lists — a half animation would stutter, so it is left out with one log
line. The `<w>x<h>` directory must be one of the panel sizes in `sizes`, and the
file names are `000.jpg`, `001.jpg`, … up to `count - 1`. Every name is a path
segment: a size that is not `<w>x<h>`, an animation name that is not lowercase
letters, digits and dashes, a symlink at any directory or frame component, or a
directory where a JPEG belongs is refused rather than read. At most 32 sizes may
be listed. The whole set is read synchronously on first use and capped at 200
directory and file lookups (including frames that are missing) and 8 MB; a
larger set is refused with one line and the screen stays blank. The brain keeps
the loaded (or failed) set until it restarts, so restart it after changing a
`frames/` directory.

The name in `display.anims` is informational: it does not have to match the body
id, the directory, or a filename. No custom `frames/` ships in this repository —
the built-in `pet` frames and tarot cards are the only display art committed —
and the admin shows the effective source alongside where these files go, with no
upload control. If the directory or its manifest is missing, the body still
connects and answers, the screen stays blank, and the brain logs one line saying
why.

### The nine ops

| op | args | on | notes |
| --- | --- | --- | --- |
| `pin.write` | `pin`, `level` | a gpio output | `level` is `0`, `1`, or `$argument` resolving to one of those. The op carries the output's `safe`. |
| `pin.read` | `pin` | a gpio input | one level, `0` or `1`. |
| `pwm` | `pin`, `value`, optional `map: { from: [a, b], to: [c, d] }` | a gpio output | `value` is a finite number or `$argument`; with a map the result is `us`, clamped to the `to` range. The wire `us` must be 0–20000 (one 50 Hz period), so keep a map's `to` inside that. The op carries the output's `safe`. The bench answers `unavailable` — no pulse model yet. |
| `i2c.write` | `target`, `write`: 1–64 bytes | an `i2c` resource | writes `[register, ...data]`; the first byte becomes the register the next read starts from. No `safe`: a bus write is not a level to restore. |
| `i2c.read` | `target`, `read`: 1–64 | an `i2c` resource | reads that many bytes from the register the last `i2c.write` to this device set. A program that reads without writing first is refused at load. |
| `adc.read` | `target` | an `adc` resource | one raw reading, in millivolts on the bench. The gain (`atten`) is the resource's. |
| `device.sample` | `device` | a `device` resource with a known driver | returns the driver's telemetry; `bme280`, `hc-sr04` and `sonar-servo` today. A real board needs the bridge's driver. |
| `device.measure` | `device` | an input or composed device | triggers a reading; the sonar, and the composed `sonar-servo`/`bme280-display` refresh. A behavior can call it on a timer. |
| `device.write` | `device`, driver payload | an output device | writes a motor command or a strip frame; `tb6612fng` and `ws2812` today. |

A `pin` is the resource's `name`, never a `$argument`: the target is a static
reference, checked once at load, not a value the model chooses.

An action calls a command by name, and lives under `tools.examples`:

```json
[{
  "name": "point_at",
  "label": { "en": "Point the arm", "zh": "转动摆臂" },
  "say": "Point the servo arm at an angle in degrees.",
  "args": {
    "type": "object", "required": ["angle"],
    "properties": { "angle": { "type": "integer", "minimum": 0, "maximum": 180 } }
  },
  "run": [{ "command": "point", "args": { "angle": "$angle" } }]
}]
```

Paste it into the body's **Actions** box. A plugin may declare its own hardware,
tools, display and constraints, but it carries no firmware of its own: the same
bridge image runs every body.

To read a value back, the command ends in a read and says `"returns": true`, and
the action that calls it says `returns: true` too:

```json
{
  "name": "is_pressed",
  "args": { "type": "object", "properties": {} },
  "timeoutMs": 100,
  "returns": true,
  "run": [{ "op": "pin.read", "args": { "pin": "button" } }]
}
```

with the button declared as an input:

```json
{ "kind": "gpio", "name": "button", "gpio": 4, "direction": "input" }
```

An action `{ "run": [{ "command": "is_pressed" }], "returns": true }` then gets
`0` or `1` back as its tool result, and the model is asked again with it — the
same path a tarot body's `draw_card` takes. A read that fails (a timeout, a body
that refuses the op) is text the model reads, not a failed turn.

### An i2c sensor

An `i2c` resource names its bus pins, its address and — optionally — a driver.
A BME280 on the default address is `0x76` (118), and its driver turns the raw
reads into a reading:

```json
{ "kind": "i2c", "name": "env", "sda": 21, "scl": 22, "address": 118, "driver": "bme280" }
```

The register is chosen by a write, not carried by the read: each `i2c.write`
sends the register as its first byte, then `i2c.read` takes that many bytes
back. A whole BME280 sample is three
reads, because its humidity calibration is not next to the temperature and
pressure one:

```json
{
  "name": "read_environment",
  "args": { "type": "object", "properties": {} },
  "timeoutMs": 500,
  "returns": true,
  "run": [
    { "op": "i2c.write", "args": { "target": "env", "write": [136] } },
    { "op": "i2c.read", "args": { "target": "env", "read": 26 } },
    { "op": "i2c.write", "args": { "target": "env", "write": [225] } },
    { "op": "i2c.read", "args": { "target": "env", "read": 7 } },
    { "op": "i2c.write", "args": { "target": "env", "write": [247] } },
    { "op": "i2c.read", "args": { "target": "env", "read": 8 } }
  ]
}
```

`136`, `225` and `247` are `0x88`, `0xE1` and `0xF7`. The last read's resource
names the driver, so all three reads reach `bme280` and the tool result is
`{ "temperatureC": 21.4, "pressureHpa": 1008.2, "humidityPct": 46.1 }`. Drop the
`0xE1` pair and the same driver returns `humidityPct: null` rather than
inventing one. Leave `driver` off entirely and the model gets the three raw
byte lists — honest, but not something it can answer with.

A real BME280 must be put into forced or normal measurement mode first: until
it is, the data registers read `0x80000` and the driver refuses the sample
("no measurement; enable measurement") instead of reporting a reset chip as
weather. The workbench fixture always has a fresh sample.

An `adc` input is simpler: the resource names the pin and its gain, and the
command returns millivolts.

```json
{ "kind": "adc", "name": "light", "gpio": 34, "atten": "11db" }
```

```json
{
  "name": "read_light",
  "args": { "type": "object", "properties": {} },
  "timeoutMs": 100,
  "returns": true,
  "run": [{ "op": "adc.read", "args": { "target": "light" } }]
}
```

## What runs today

- The loader, the admin card, an action that writes a pin, an action that reads
  one, and a returning i2c/adc command all work — reads and the bus only on the
  workbench, which is the only body that answers `cmd` today.
- On the workbench, `pin.write` and `pin.read` answer, and the i2c/adc ops are
  carried as far as the live fixture bus (`sim/live-bus.js`): a placed BME280 on
  the declared pins answers the three bursts, and a declared adc input answers
  a constant. A target or address with no placed part still refuses. A
  fixture's readings are the bench's, not a sensor's. `pwm` is expanded by the
  brain (a map included) but the bench has no pulse model, so it answers
  `unavailable`; this example loads and appears, and `point` does not move the
  servo.
- A protocol-3 body is sent `configure` (its capabilities, channels and
  resources) before any op, and the brain gates `cmd` on `configured {ok:true}`.
  The workbench acks it; a bridge that never does receives no ops.
- No shipped board runs plugins. The C side of protocol 3 (parse `cmd`, write
  `result`, the pin allowlist and `safe`) is host-tested, but the ESP-IDF bridge
  app that uses it is not built; it also has no C implementation of
  `configure` or of the i2c/adc ops yet. The body firmware still speaks protocol
  2 and the brain rejects a plugin body over it with `bridge`.

A refused plugin is one line in the brain's log at startup:
`plugin <directory>: <what is wrong>`.

## Modules

The repository also ships modules: a plugin manifest plus the parts and links
that make its pins true, in `modules/<id>/module.json`. An install writes the
whole normalized manifest — `hardware`, `tools`, `display`, `constraints`, plus
`wiring` and `note` — into `bodies/<id>/body.json`, so an installed body keeps
every section it declared and still knows the bench it came from. Install one from the
admin under **Body → Modules** — no restart, the body is registered
as it installs. Then open `/sim/`, pick the module's project (the LED module is
in the **Demo builds** group), and wire it as the steps say; the project starts
from the Audio only bench and adds only the module's own parts. Plug in USB to
pair, say "turn on the light", and the bench LED lights. Only the LED module
ships today, and like a hand-written plugin it runs on the bench only.

The example actions are offered at install, never written into a character
without that confirmation.
