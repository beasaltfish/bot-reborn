// A minimal register-file BME280 for the live workbench.
//
// The bench is not a sensor simulator: this is one fixed, plausible sample the
// brain's real decoder can read, not a model of the chip. It answers the three
// bursts a BME280 program asks for — 26 bytes of temperature/pressure
// calibration at 0x88, 7 bytes of humidity calibration at 0xE1 and the 8-byte
// data burst at 0xF7 — and every other register as zero. The register pointer
// itself belongs to `sim/bench-io.js`: the preceding `i2c.write` sets it.
//
// The values are the Bosch datasheet's worked examples: 25.08 °C, 1006.53 hPa
// and ~70.36 % relative humidity, so a test can tell a decoded reading from a
// reset chip's 0x80000.

const CALIBRATION = new Array(26).fill(0);
/** @param {number[]} bytes @param {number} at @param {number} value */
function u16le(bytes, at, value) {
  bytes[at] = value & 0xff;
  bytes[at + 1] = (value >> 8) & 0xff;
}
u16le(CALIBRATION, 0, 27504); // dig_T1
u16le(CALIBRATION, 2, 26435); // dig_T2
u16le(CALIBRATION, 4, -1000); // dig_T3
u16le(CALIBRATION, 6, 36477); // dig_P1
u16le(CALIBRATION, 8, -10685); // dig_P2
u16le(CALIBRATION, 10, 3024); // dig_P3
u16le(CALIBRATION, 12, 2855); // dig_P4
u16le(CALIBRATION, 14, 140); // dig_P5
u16le(CALIBRATION, 16, -7); // dig_P6
u16le(CALIBRATION, 18, 15500); // dig_P7
u16le(CALIBRATION, 20, -14600); // dig_P8
u16le(CALIBRATION, 22, 6000); // dig_P9
CALIBRATION[25] = 75; // dig_H1

const HUMIDITY_CALIBRATION = new Array(7).fill(0);
u16le(HUMIDITY_CALIBRATION, 0, 362); // dig_H2, LSB first
HUMIDITY_CALIBRATION[2] = 0; // dig_H3
HUMIDITY_CALIBRATION[3] = 313 >> 4; // dig_H4 msb
HUMIDITY_CALIBRATION[4] = ((50 & 0x0f) << 4) | (313 & 0x0f); // H5 lsb | H4 lsb
HUMIDITY_CALIBRATION[5] = 50 >> 4; // dig_H5 msb
HUMIDITY_CALIBRATION[6] = 30; // dig_H6

/** The 0xF7..0xFE burst: pressure, temperature and humidity. */
const DATA = (() => {
  const pressure = 415148;
  const temperature = 519888;
  const humidity = 32768;
  return [
    (pressure >> 12) & 0xff,
    (pressure >> 4) & 0xff,
    (pressure & 0x0f) << 4,
    (temperature >> 12) & 0xff,
    (temperature >> 4) & 0xff,
    (temperature & 0x0f) << 4,
    (humidity >> 8) & 0xff,
    humidity & 0xff,
  ];
})();

/** @type {[number, number[]][]} */
const BLOCKS = [
  [0x88, CALIBRATION],
  [0xe1, HUMIDITY_CALIBRATION],
  [0xf7, DATA],
];
/** @type {Map<number, number>} */
const REGISTERS = new Map();
for (const [base, block] of BLOCKS) {
  for (const [offset, byte] of block.entries()) REGISTERS.set(base + offset, byte);
}

/**
 * One BME280 register file. `read` starts at the register the bench IO says
 * and returns exactly `n` bytes; `write` is a no-op because the register
 * pointer is the bench's, not the fixture's.
 * @returns {{ read(reg: number, n: number): number[], write(reg: number, bytes: number[]): void }}
 */
export function createBme280Fixture() {
  return {
    read(reg, n) {
      return Array.from({ length: n }, (_, offset) => REGISTERS.get((reg + offset) & 0xff) ?? 0);
    },
    write() {},
  };
}
