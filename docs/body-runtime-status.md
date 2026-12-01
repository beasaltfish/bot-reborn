# Body runtime: where it stopped

The body manifest is now the source for the simulator's device lessons. This
file records what a real board still needs, so the next person does not have to
rebuild the context from the diff.

## Working today

- `core/behaviors.js` validates bounded local rules: at most 16, level/edge or
  `everyMs >= 50`, commands only, no returned values.
- `sim/behavior-runtime.js` executes those rules; `sim/bench-io.js` answers
  `pin.write`, `pin.read`, `i2c.read`, `i2c.write`, `adc.read`,
  `device.sample`, `device.measure` and `device.write`.
- Bench bodies in `sim/bodies/`: `button-led`, `bme280-readings`,
  `distance-reader`, `motor-driver-basics`, `status-light-strip`,
  `proximity-servo`, `environment-display`. Their projects are generated from
  `wiring` by `projectFromBody`; moving a pin is one resource and one link.
- Device drivers in the simulator: `bme280`, `hc-sr04`, `tb6612fng`, `ws2812`,
  and the two composed drivers `sonar-servo` and `bme280-display`.
- A `device.write` payload is checked per driver before it is stored:
  `core/device-writes.js` holds the contract for `ws2812` (1..60 `[r, g, b]`
  triples, 0..255) and `tb6612fng` (`direction`, `speed` 0..1, optional
  `load`); the loader refuses a write through a driver with no contract, and
  the bench refuses the same payload before it stores anything; nothing is
  clamped.
- No project uses `simulation: 'sketch-*'`; the firmware drawer lists only
  `body` and `my firmware`; a circuit or a bench body has no firmware drawer.
- The C half of protocol 3 is host-tested, and its host slice is done:
  `proto.c` keeps `configure` whole, parses the six `cmd` op names with their
  shapes, and writes `configured`, `result` and byte-valued `result`;
  `bridge_config.c` turns the configure JSON into a bounded pin/i2c/adc table
  (23-byte names, reserved and duplicate pins refused); `bridge_io.c` holds the
  pin allowlist and restores `safe`; `firmware:test` covers the parse, the
  table, write/read and the full loop. The ESP-IDF app that would use these on
  a board is not written yet.
- Stage 4a's custom display source is done: a body whose `display.anims` is not
  `pet`/`tarot` draws the frames in `frames/` beside its `body.json`, loaded
  with the pet manifest format (`framesForBody` is defined in
  `server/screen/source.js` and called from `server/brain-server.js`). The
  directory is anchored to the plugin's own
  folder, cached per directory; a missing set logs one line and leaves the
  screen blank without falling back to the built-in dog. The admin's Display
  section shows the effective source read-only.
- A plugin body's examples reach the page and are offered on its card. A saved
  body's manifest keeps its examples as `tools.examples`; the loader turns them
  into the body's `actions`, and `/api/bodies` sends them as `examples`
  (`server/admin-api.js`). The Body tab's plugin card then offers **Add its
  examples**, asks the same question a module does, and writes the same
  `adoptModule` patch: the character's body follows the plugin and its own
  actions are merged with the confirmed examples, the rest named and dropped. A
  card's control strip sits beside the radio's label, so the radio is named by
  the body alone, and a plugin with no examples has no button. Because the body
  is written too, a connected board whose resource table changes is refused with
  `body changed; re-pair` (`server/robot.js`). As with a module install, the
  body must be re-paired where relevant. On a real board a plugin body is
  still refused with `bridge` until the bridge app exists (item 1).
- The Body tab's manifest editor is offered for every effective body, templates
  included, and every save writes a **new** body through `/api/bodies/save`; a
  field the form does not edit (constraints, display, behaviors, the note)
  travels back as it came in. A template has no manifest of its own, so its
  `parts` are derived from its ways' non-optional `needs` as simulator ids
  (`board`→`esp32`, `mic`→`inmp441`, `amp`→`max98357a`, `screen`→`ssd1306`,
  `toy`→`toy`, `wand`→`mpu6050`; the tarot's wand is optional and so is not
  counted; `ftdi` and `phone` have no bench part). The
  hidden `dry-run` derives none, so its Save is disabled with a reason. After a
  save the page re-reads `/api/bodies`, switches the character to the new id
  (with `template: id`, and `tools`/`triggers`/`extraConstraints` cleared),
  and says the body must pair again. The character's own display settings are
  left alone: `display: null` would remove the display itself, animation
  included, not just an override.
- The editor's hardware rows cover `gpio` (pin 0..48, direction, and a safe
  level for an output), `i2c` (sda/scl 0..48, address 0..127, optional speed
  and driver — the list is the brain's own decoders) and `adc` (pin, optional
  attenuation); Add picks a kind and Remove deletes
  the row. A new row avoids the `esp32-s3-bot-reborn` profile's reserved pins,
  an ADC takes a pin from its `adcPins`, and i2c prefers the profile's first
  bus (GPIO1/2). Changing a gpio pin moves its `esp:GPIO<n>` wire; moving an
  i2c or adc pin does not rewrite a wire (a shared bus, or a line the table
  must not guess), so the save is refused until that wire is edited in
  `body.json`. Removing a row drops only the wires that row alone needed; a
  shared bus stays wired. The page runs the loader's
  `normalizeManifest`/`manifestProblem` before the POST, so most refusals are a
  sentence without a round trip; the server still decides.
- Still read-only in this slice: a body's `tools.commands` and `tools.triggers`.
  The Actions editor remains the tools editor, and `device` resource rows are
  kept as they came in rather than edited here.
- Stage 3a's brain and simulator work is done. A manifest may declare `i2c` and
  `adc` resources (Task 1); `core/drivers/` is a closed decoder registry whose
  first driver is `bme280`, two reads or three with the humidity calibration
  (Task 2); a protocol-3 body is sent `configure` after hello and its `cmd` ops
  are gated on `configured {ok:true}` (Task 3); the workbench has a fixture i2c
  bus and ADC inputs with a shared decoder (Task 4); `core/protocol.js` accepts
  all six `cmd` shapes the bridge will execute, and `test/protocol-bridge.test.js`
  covers `configure`/`configured` (Task 5).
- `firmware/test/brain-messages.json` carries `configure` (a full table, an
  empty one, and a malformed document) and one valid `cmd` per op
  (`pin.write`, `pin.read`, `pwm`, `i2c.read`, `i2c.write`, `adc.read`) plus
  the structural negatives; `core/protocol.js` and `proto_parse` agree on all
  of them. `configured` is brain-ward, so it is pinned as a body frame in
  `test/firmware-vectors.test.js` and by exact output in `test_proto.c`
  instead. The table's own rules (duplicates, reserved pins, name length) are
  host-tested in `test_bridge_config.c`, not in the shared message file.

## Remaining

### 1. Stage 3b: ESP-IDF bridge app (blocked: no `idf.py`, no board)

The **host slice is done** (the protocol messages and the resource table, all
host-tested). What remains is the app that calls those functions on a board.

- [x] Parse `configure` and the six `cmd` op names in C, keep the resource
      table (`bridge_config`), and write `configured`/`result`.
- [ ] Handle `MSG_CONFIGURE` and `MSG_CMD` in `firmware/main/link.c`/`main.c`:
      parse the table, answer `configured {ok:true|false}` with the table's own
      sentence, send no `cmd` result before the ack, and send
      `proto_hello_version(..., 3)`.
- [ ] A bridge build that does **not** start the body's motors, audio, screen
      or IMU; its GPIO allowlist is the permission slip.
- [ ] Backends behind `bridge_io`: `pin.write`/`pin.read` on `driver/gpio.h`,
      `pwm` on LEDC, then `i2c.read`/`i2c.write` against the resource's bus
      pins and address and `adc.read` against its gpio and `atten` (with the
      one-shot calibration `adc.read` needs). The address and the pins come
      from `configure`, never from the op.
- [ ] Run `core/drivers`' BME280 shape (26-byte calibration, optional 7-byte
      humidity calibration, 8 data bytes) through the same C path, or document
      that the bridge sends raw bytes and the brain decodes them.
- [ ] `link_send_text` (or a dedicated result sender) from
      `firmware/main/link.c`; the app answers every `cmd` with a `result`
      carrying the same id.
- [ ] `bridge_io_release` on `on_lost` / unplug.
- [ ] Firmware release/packaging for the bridge image, and the admin's board
      setup path to flash it (today it flashes `body.bin`).

Until that app exists the shipped firmware still says protocol 2 and has no
`cmd`, so a plugin body is still rejected with `bridge` on a real board.

### 2. Real-board acceptance (blocked: needs 3b and parts)

- [ ] LED module: install, adopt, say "turn on the light"; move the `led`
      resource and confirm the pin follows.
- [ ] Protocol 2 body still falls back to the native templates; a plugin body
      over protocol 2 still gets `bridge`.

### 3. Stage 4: device drivers (custom frames done, 4a)

The custom display source is done and is the 4a slice. What remains in stage 4
(the payload contract is the 4b half; the drivers are not written) is the
WS2812 channel and the `device.*` drivers:

- [x] Custom display source: `display.anims` names the body's own `frames/`
      directory, read in the pet format (stage 4a).
- [ ] WS2812 as a display/output channel on the bridge, beyond the bench's
      `device.write` model.
- [ ] Device drivers for the four device ops: `bme280`, `hc-sr04`,
      `tb6612fng`, `ws2812`, plus the composed `sonar-servo` and
      `bme280-display`. None are in `bridge_io` yet.
- [ ] BME280: `device.sample` returns temperature/humidity/pressure.
- [ ] Sonar: `device.measure` triggers and the distance updates.
- [ ] Servo: the composed `sonar-servo` moves on a distance change.
- [ ] Motor and strip: `device.write` drives the TB6612/WS2812.
- [ ] OLED: the composed `bme280-display` draws the readings.

### 4. Known simulator gaps

- [ ] The live fixture is deliberately one fixed BME280 sample and a constant
      ADC reading (`sim/live-bus.js`), not a sensor model: the part panel's
      environment sliders do not reach an `i2c.read` session yet. A bridge that
      wants live readings must enable a BME280 measurement; the fixture always
      has a fresh one.
- [x] `device.write` payloads are schema-checked per driver
      (`core/device-writes.js`): a malformed motor/strip payload is
      refused at load and by the bench before it reaches a model, and a driver
      with no contract refuses the write. A malformed payload is named, never
      clamped. A third writer costs more than one table entry: its name in
      `DEVICE_DRIVERS`, a `WRITERS` entry (`slot`/`pin`/`field`/`state`) in
      `sim/devices/device-writes.js`, and the exact-key assertion in
      `test/device-writes.test.js`.
- [ ] The BME280 body has a `sample` command but no `actions`; it is a bench
      body (`adoptable: false`) and the part panel reads the device model. If a
      character should ask for a reading, the body needs a character-facing
      action and a brain-side install path (or a module manifest).
- [ ] `proximity-servo` and `environment-display` use composed drivers in the
      simulator. Their real drivers are part of item 1, not separate bodies.
- [ ] `sketch-env-display` and `sketch-sonar-servo` remain in
      `sim/firmware/sketches.js` as reading examples. No project or UI list
      uses them; remove them only together with their registry tests or by
      replacing those tests with a synthetic firmware.

### 5. Cleanup carried from earlier work

- [ ] Rename the voice-only body id `none` to `voice`, keeping `none` as a
      read-only alias and normalising old files in `bodyOf`.
- [x] Saved-body examples travel from `body.json` to `/api/bodies`, and the
      Body tab offers them on the plugin's card through the module flow (see
      "Working today").
- [ ] Browser/visual acceptance of the Body tab, the read-only Simulation view
      and the board-less circuits. `playwright-cli` is not installed and no
      desktop browser is attached to this session; the behaviour is covered by
      unit/project tests, not by a visual pass.
- [ ] The admin Body tab's module copy ("Modules") still reads like a hardware
      shelf; consider "Example body packs" or a stronger "body = data" line.

## Design and plan

The working design and phase plan are local notes, ignored by git:

- `docs/superpowers/specs/2026-11-26-body-single-layer-design.md`
- `docs/superpowers/plans/2026-11-28-body-single-layer-phase1.md`

This file is the tracked summary; keep it current when the bridge lands.
