# ESP32-S3 body

Firmware that makes an ESP32-S3 a body for the brain (`npm start`): it streams
its microphone up, plays what the brain sends down, runs timed `move`s on the
car's motor driver inputs, and stops the car within a second of losing the
brain. Design: `docs/superpowers/specs/2026-10-20-esp32-body-firmware-design.md`.

## Wiring

No hardware yet, or want a practice run first? Run `npm start` and open
http://localhost:8787/sim/ to wire it on a virtual bench and talk to a character
(English). Wire the mic to 5V there and it burns a virtual part, not a real one.

Pins live in `main/board.h` and nowhere else. Defaults:

![The ESP32-S3 DevKitC clone, pin labels up](../docs/media/esp32-s3-board.jpg)

| Signal | GPIO | To |
|---|---|---|
| drive A / B | 4 / 5 | U3 inputs (were FT232H D4 / D5) |
| steer A / B | 6 / 7 | U5 **inputs**, never the coil (were D6 / D7) |
| I2S BCLK | 12 | INMP441 SCK + MAX98357A BCLK |
| I2S WS | 13 | INMP441 WS + MAX98357A LRC |
| I2S out | 14 | MAX98357A DIN |
| I2S in | 15 | INMP441 SD (its L/R pin to GND) |
| status LED | 21 | LED + resistor to GND |

![The audio half on a breadboard](../docs/media/esp32-breadboard.jpg)

### Audio, pin by pin

The two audio chips share one I2S bus: BCLK and WS go to both, so put each on
a breadboard row and fan out from there. On the usual ESP32-S3 DevKitC clone
(two USB-C ports) GPIO 4–7 and 12–15 are all on the header that also carries
3V3, 5V and GND.

| INMP441 (mic) | ESP32-S3 |
|---|---|
| VDD | 3V3 (not 5V: the mic is rated 3.6 V max) |
| GND | GND |
| SCK | GPIO 12 |
| WS | GPIO 13 |
| SD | GPIO 15 |
| L/R | GND: the mic then talks in the left slot, which is the one the firmware reads |

| MAX98357A (amp) | ESP32-S3 |
|---|---|
| Vin | 5V (3V3 works too, quieter) |
| GND | GND |
| BCLK | GPIO 12 |
| LRC | GPIO 13 |
| DIN | GPIO 14 |
| GAIN | unconnected (9 dB) |
| SD | unconnected (on, both channels mixed) |
| + / − | the speaker, through the screw terminal |

If the recording comes back wrong, two things already bit this build and are
fixed in `audio.c`, in case you port it:

- **Twice the length, or every other sample silent.** On the S3 a mono I2S rx
  channel still reads both slots unless told `I2S_STD_SLOT_LEFT`.
- **Clicks and hiss with the level otherwise right.** BCLK/WS at full drive
  ring on jumper wires and the mic counts one clock edge twice; the firmware
  drops both pins to the weakest drive. Shorter wires help too.

To check a recording without your ears, `rec out.wav 5` on the fake brain
(below) and look at the numbers: 5 s long at 16 kHz, speech around −30…−20
dBFS RMS, no samples at ±32767 (clipping), and no jump of more than half the
range between neighbouring samples (a glitch).

Before the car board: measure `docs/hardware.md` ③ (pull-downs on the motor
inputs — if none, solder 10 kΩ from each to GND; the ESP32's own pull-downs
only exist once the firmware runs) and ④ (the board's logic threshold — if
3.3 V is not enough, add a level shifter such as a 74HCT245).

### The screen (pet)

A 2.8" 320x240 IPS panel, SKU MSP2834, controller **ILI9341V** — not the
ST7789 the design assumed, so the firmware uses `esp_lcd_ili9341` (the IDF
ships a ST7789 driver only). 14 pins on each side of the module, the same
signals mirrored; read the label beside the pin you use, not the position.

| Screen | GPIO | Note |
|---|---|---|
| SCK | 11 | |
| MOSI / SDI | 10 | |
| CS / LCD_CS | 9 | |
| RS / LCD_RS | 8 | this is DC |
| RST / LCD_RST | 18 | |
| VCC | **5V** | the module has its own LDO; 3V3 browns the panel out |
| GND | GND | common with the amp and the mic |
| LED | **a rail, never a GPIO** | see below |
| SD_CS | 3V3 | keeps the card slot off the shared SPI bus |
| MISO / SDO | — | the panel is write-only |
| CTP_SCL / CTP_SDA / CTP_INT / CTP_RST | — | FT6336G capacitive touch, I2C, not used yet |

**The backlight.** The module's `LED` pin feeds four white LEDs at 80 mA. A
GPIO may source 20 mA and dies at 40, so `LED` goes to a rail and stays on:
there is no backlight pin in `board.h` and none is planned. Which rail is a
measurement, not a guess — with the module unpowered, measure `LED` to `GND`:

| Reading | Meaning | LED goes to |
|---|---|---|
| 0.5-5 ohm | a driver transistor sits on the module | 3V3 |
| ~20-40 ohm | bare resistors sized for 5 V | 5V |
| 100 ohm or more | resistors sized for 3.3 V | 3V3 |
| open | no path — the LEDs are fed elsewhere | try 3V3 first |

When it is unclear, put a 100 ohm resistor in series with the rail: every
answer under that limit is safe to look at, and nothing burns while you
decide.

You can also pick the panel in the admin page's board setup, which writes the
same `screen <id>` command for you; the picker lists only models somebody has
lit on real glass, so the console stays the way to try a new one. Either way the
choice takes effect at the next boot: `screen` lists the models, `screen <id>`
picks one, `screen off` removes it, then `reboot`.

**First light.** `screen_start()` runs a red / green / blue test, one second
each, on a task below the audio tasks. `monitor` prints
`screen: ILI9341 320x240 up, colour test`. Then:

| What you see | What it means |
|---|---|
| three colours, red first | wired and initialised correctly |
| nothing at all, no glow | the backlight has no power |
| backlit white, no image | the panel is not being initialised — check CS/RS/RST and the log line |
| colours but wrong ones (red looks cyan) | `esp_lcd_panel_invert_color` — flip it |
| image mirrored or rotated | `esp_lcd_panel_swap_xy` / `esp_lcd_panel_mirror` in `screen.c` |
| torn or noisy picture | lower `LCD_PCLK_HZ` (20 MHz today; 40 is the target) |

The first `idf.py build` downloads `espressif/esp_lcd_ili9341` from the
component registry, so it needs the network once.

## Build and flash

Once per machine: ESP-IDF, `./install.sh esp32s3`. Developed on v5.4.1; v6.1
builds the same tree (the only thing 6.x broke was cJSON, which this tree now
takes from the component registry, so either version works).

```sh
. ~/esp/esp-idf/export.sh
cd firmware
idf.py set-target esp32s3     # once
idf.py build flash monitor    # Ctrl-] leaves the monitor
```

## Set up from the admin page

No ESP-IDF needed. Run `npm start`, open the admin page in **Chrome or Edge**,
connect the board by USB (the port marked **USB**, not UART) and click
**Set up a board**. "First time" writes the firmware (bundled in
`firmware/release/`) and then the Wi-Fi and the character's token; "Change
settings" does only the second, in seconds, without reflashing. The board
finds the brain on the network by itself (mDNS: the brain advertises
`_beasaltfish._tcp`, host `beasaltfish-brain.local`), so there is no URL to
type and a new IP for the computer changes nothing. Some routers and phone
hotspots block mDNS; then type the URL below.

The chip has 16 MB of flash. `partitions.csv` gives it two 4 MB app slots
(`ota_0`, `ota_1`, room for over-the-air updates later) and keeps `nvs` where
it always was, so reflashing keeps the Wi-Fi and token. If you build by hand
after pulling this, `rm firmware/sdkconfig` once so the new defaults apply.

After a firmware change that should ship, `idf.py build` and
`npm run firmware:pack` refresh `firmware/release/` (about 1 MB of binaries
per release).

## Set up over serial

The same thing by hand, for development. In `idf.py monitor`, type:

```
wifi "My Home" mypassword
token 0123456789abcdef0123456789abcdef
url ws://192.168.3.79:8787/body
reboot
```

`url` is optional: with none set the board looks for the brain on the network,
and `url auto` clears one again. A typed `url` always wins.

The token is the character's, from the admin page. `npm start` prints the
body URL. Then calibrate, drive first (a car wired backwards turns the wrong
way while you watch it): `cal drive` if it went backwards, then `cal steer` if
it turned the wrong way. `cal` shows both; `help` lists everything.

In the admin page, give this character **Body: Toy on wheels** — the card
badged **Flashed to a board**; the phone is not offered as a body — and turn
**Barge-in off**: there is no echo cancellation on this body, and with barge-in
on the robot would hear itself and interrupt itself.

## Status light

| Light | Means |
|---|---|
| fast blink | no Wi-Fi |
| short blink each second | looking for the brain |
| slow on/off (1 s) | the brain refused it; the reason is on serial; fix it and `reboot` |

`busy` alone is retried for 15 s first: it is usually the brain still holding
the connection a Wi-Fi blip broke. Busy for longer means another body is using
this character's token.
| a blip every 3 s | sleeping |
| steady | listening or speaking |
| quick flicker | hearing you |
| even blink | thinking |

## Bench without the brain

```sh
node server/tools/fake-brain.js --token <hex>
```

Type `move forward left 600`, `stop`, `hush`, `state THINKING`, `tone 1000`,
`say file.wav`, `rec out.wav 5`, `status`. While the body streams, a line a
second shows bytes and level: speech should read −35…−15 dBFS; quieter, lower
`MIC_SHIFT` in `board.h` (14 = ×4) and flash again.

## When something is wrong

[`docs/esp32-lessons.md`](../docs/esp32-lessons.md) lists the faults this board has
actually had (speaker crackle with the screen wired, stripes on the panel,
"Invalid head of packet" while flashing, the board dialling an old address)
as symptom, cause and fix.

## Bridge (protocol 3)

`components/body_logic` carries the C half of the bridge contract, and its
host slice is done: `proto_parse` keeps one `configure` whole and reads the six
`cmd` op names and their args; `proto_configured`, `proto_result_value`,
`proto_result_error` and `proto_result_bytes` write the answers;
`bridge_config_parse` turns the configure JSON into a bounded pin/i2c/adc
table (23-byte names, reserved and duplicate pins refused whole); `bridge_io`
keeps the small pin allowlist and restores each output's `safe` on disconnect.
It is host-tested in `test_proto`, `test_bridge_config`, `test_bridge_io` and
`test_bridge_loop`, and `test/brain-messages.json` is judged by
`core/protocol.js` too.

`bridge_io` still executes the pin ops only. The simulator's `device.sample`,
`device.measure` and `device.write` are not in `bridge_io`, and they are stage
4; a real bridge would need a driver table for `bme280`, `hc-sr04`,
`tb6612fng` and `ws2812`.

What is not written is the ESP-IDF app that connects those calls to
`driver/gpio.h`, the LEDC pwm, the i2c/adc drivers, Wi-Fi and the WebSocket
link: `link.c`/`main.c` do not handle `configure`/`cmd` yet. The shipped body
firmware still says protocol 2 and has no `cmd`, so a plugin body is still
rejected with `bridge` on a real board. A bridge app must not initialise the
body's motors, audio or screen: its GPIO allowlist is the permission slip, and
a pin it does not name is refused.

## Tests

`npm run firmware:test` builds `components/body_logic` (everything that does
not touch hardware) on this computer and runs its tests. The protocol cases
in `test/brain-messages.json` are checked against `core/protocol.js` too.
