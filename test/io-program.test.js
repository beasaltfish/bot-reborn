import assert from 'node:assert/strict';
import test from 'node:test';
import { IO_OPS, commandProblem, expandCommand } from '../core/io-program.js';
import motorBody from '../sim/bodies/motor-driver-basics/body.json' with { type: 'json' };
import stripBody from '../sim/bodies/status-light-strip/body.json' with { type: 'json' };

const resources = [
  { kind: 'gpio', name: 'sig', gpio: 5, direction: 'output', safe: 0 },
  { kind: 'gpio', name: 'button', gpio: 4, direction: 'input' },
];
const env = { kind: 'i2c', name: 'env', sda: 8, scl: 9, address: 118, speed: 400000, driver: 'bme280' };
const light = { kind: 'adc', name: 'light', gpio: 34, atten: '11db' };
/** An i2c target with no driver: raw bytes, so byte-count tests need no contract. */
const plain = { kind: 'i2c', name: 'plain', sda: 10, scl: 11, address: 119 };
const buses = [...resources, env, light, plain];
const point = {
  name: 'point', timeoutMs: 500,
  args: { type: 'object', required: ['angle'], properties: { angle: { type: 'integer', minimum: 0, maximum: 180 } } },
  run: [{ op: 'pwm', args: { pin: 'sig', value: '$angle', map: { from: [0, 180], to: [500, 2400] } } }],
};

test('the nine ops are the closed set', () => {
  assert.deepEqual([...IO_OPS].sort(),
    ['adc.read','device.measure','device.sample','device.write','i2c.read','i2c.write','pin.read','pin.write','pwm']);
});

test('a command expands to bounded ops with a safe value', () => {
  const { ops, drop } = expandCommand({
    ...point,
    args: { type: 'object', properties: { level: { type: 'integer' } } },
    run: [{ op: 'pin.write', args: { pin: 'sig', level: '$level' } }],
  }, { level: 1 }, resources);
  assert.equal(drop, undefined);
  assert.deepEqual(ops, [{ op: 'pin.write', args: { pin: 5, level: 1 }, safe: 0, timeoutMs: 500 }]);
});

test('a linear map turns an angle into pulse width', () => {
  assert.deepEqual(expandCommand(point, { angle: 90 }, resources).ops,
    [{ op: 'pwm', args: { pin: 5, us: 1450 }, safe: 0, timeoutMs: 500 }]);
});

test('unknown ops, missing pins and non-linear maps are refused with a phrase', () => {
  assert.match(commandProblem({ ...point, run: [{ op: 'servo', args: {} }] }, resources) ?? '',
    /op "servo" is not one of the IO ops/);
  assert.match(commandProblem({ ...point, run: [{ op: 'pin.write', args: { pin: 'nope', level: 1 } }] }, resources) ?? '', /pin "nope" is not declared/);
  assert.match(commandProblem({ ...point, run: [{ op: 'pin.write', args: { pin: 'button', level: 1 } }] }, resources) ?? '', /cannot be written/);
  assert.match(commandProblem({ ...point, run: [{ op: 'pwm', args: { pin: 'sig', value: '$angle', map: { from: [0,180], to: [0,1,2] } } }] }, resources) ?? '', /map/);
  assert.match(commandProblem({ ...point, timeoutMs: 0 }, resources) ?? '', /timeoutMs must be 1\.\.5000/);
});

test('an output without a safe value is refused', () => {
  const led = { kind: 'gpio', name: 'led', gpio: 6, direction: 'output' };
  assert.match(
    commandProblem({ ...point, run: [{ op: 'pin.write', args: { pin: 'led', level: 1 } }] }, [...resources, led]) ?? '',
    /output "led" has no safe value/,
  );
});

test('a safe value that is not 0 or 1 is refused, not rounded to a level', () => {
  // The bench used to read `safe: 2` as 1 and restore a drive on disconnect.
  const led = { kind: 'gpio', name: 'led', gpio: 6, direction: 'output', safe: 2 };
  assert.match(
    commandProblem({ ...point, run: [{ op: 'pin.write', args: { pin: 'led', level: 1 } }] }, [...resources, led]) ?? '',
    /output "led" needs a safe of 0 or 1/,
  );
});

test('pin.write needs a level that is 0, 1 or one argument', () => {
  /** @param {unknown} level */
  const write = (level) => commandProblem(
    /** @type {any} */ ({ ...point, args: undefined, run: [{ op: 'pin.write', args: { pin: 'sig', level } }] }),
    resources,
  ) ?? '';
  assert.match(write(undefined), /level of 0, 1, or \$argument/);
  assert.match(write(7), /level of 0, 1, or \$argument/);
  assert.match(write('high'), /level of 0, 1, or \$argument/);
  assert.equal(write(1), '');
  assert.equal(write('$level'), '');
});

test('a substituted level is checked again: a $level of 7 never reaches the pin', () => {
  const command = {
    ...point,
    args: { type: 'object', properties: { level: { type: 'integer' } } },
    run: [{ op: 'pin.write', args: { pin: 'sig', level: '$level' } }],
  };
  const { ops, drop } = expandCommand(command, { level: 7 }, resources);
  assert.deepEqual(ops, []);
  assert.match(drop ?? '', /level of 0 or 1/);
});

test('a substituted argument is held to the command schema, not just the literal', () => {
  // `actionProblem` judged the literal 999; this is the same bound on a value
  // that only exists at call time.
  const { ops, drop } = expandCommand(point, { angle: 10000 }, resources);
  assert.deepEqual(ops, []);
  assert.match(drop ?? '', /angle must be an integer >= 0 <= 180/);
});

test('a map output is clamped to its to range', () => {
  // The input past `from` is an endpoint, not a pulse width the author never
  // declared: 200° is 2500 µs by extrapolation, outside the map's own `to`.
  const { ops } = expandCommand({ ...point, args: undefined }, { angle: 200 }, resources);
  assert.deepEqual(ops[0].args, { pin: 5, us: 2400 });
  const under = expandCommand({ ...point, args: undefined }, { angle: -20 }, resources);
  assert.deepEqual(under.ops[0].args, { pin: 5, us: 500 });
});

test('an input cannot be written even when it carries a safe value', () => {
  const button = { kind: 'gpio', name: 'button', gpio: 4, direction: 'input', safe: 0 };
  assert.match(
    commandProblem({ ...point, run: [{ op: 'pin.write', args: { pin: 'button', level: 1 } }] }, [...resources, button]) ?? '',
    /input "button" cannot be written/,
  );
});

test('a gpio pin cannot stand in for an i2c or adc target', () => {
  assert.match(
    commandProblem({ ...point, run: [{ op: 'i2c.write', args: { target: 'button', write: [1] } }] }, buses) ?? '',
    /resource "button" is not an i2c device/,
  );
  const nameless = { kind: 'gpio', name: 'spare', direction: 'output', safe: 0 };
  assert.match(
    commandProblem({ ...point, run: [{ op: 'pin.write', args: { pin: 'spare', level: 1 } }] }, [...buses, nameless]) ?? '',
    /resource "spare" is not a gpio pin/,
  );
});

test('a valid i2c command expands to its target and byte count', () => {
  /** @type {import('../core/io-program.js').Command} */
  const command = {
    name: 'env_read', timeoutMs: 400, returns: true,
    run: [
      { op: 'i2c.write', args: { target: 'plain', write: [36, 231] } },
      { op: 'i2c.read', args: { target: 'plain', read: 6 } },
    ],
  };
  assert.equal(commandProblem(command, buses), null);
  assert.deepEqual(expandCommand(command, {}, buses).ops, [
    { op: 'i2c.write', args: { target: 'plain', write: [36, 231] }, timeoutMs: 400 },
    { op: 'i2c.read', args: { target: 'plain', read: 6 }, timeoutMs: 400 },
  ]);
});

test('an i2c read needs a write to the same device first', () => {
  const other = { kind: 'i2c', name: 'other', sda: 8, scl: 9, address: 119 };
  /** @type {import('../core/io-program.js').Command} */
  const bare = { name: 'env_read', timeoutMs: 400, returns: true, run: [{ op: 'i2c.read', args: { target: 'env', read: 6 } }] };
  assert.match(commandProblem(bare, buses) ?? '', /i2c\.read of "env" needs an i2c\.write first/);
  // A write selects the register on one device only: another target does not
  // make the read legal.
  const wrong = {
    ...bare,
    run: [
      { op: 'i2c.write', args: { target: 'other', write: [0x00] } },
      { op: 'i2c.read', args: { target: 'env', read: 6 } },
    ],
  };
  assert.match(commandProblem(wrong, [...buses, other]) ?? '', /i2c\.read of "env" needs an i2c\.write first/);
  // The write-then-read program is still legal, at load and after expansion.
  const valid = {
    ...bare,
    run: [
      { op: 'i2c.write', args: { target: 'plain', write: [0x00] } },
      { op: 'i2c.read', args: { target: 'plain', read: 6 } },
    ],
  };
  assert.equal(commandProblem(valid, buses), null);
  assert.equal(expandCommand(valid, {}, buses).ops.length, 2);
});

test('a program ending in an i2c read reports that resource’s driver', () => {
  /** @type {import('../core/io-program.js').Command} */
  const command = {
    name: 'env_read', timeoutMs: 900, returns: true,
    run: [
      { op: 'i2c.write', args: { target: 'env', write: [0x88] } },
      { op: 'i2c.read', args: { target: 'env', read: 26 } },
      { op: 'i2c.write', args: { target: 'env', write: [0xf7] } },
      { op: 'i2c.read', args: { target: 'env', read: 8 } },
    ],
  };
  assert.equal(expandCommand(command, {}, buses).decode, 'bme280');

  // A resource with no driver returns raw bytes: there is no decoder to name.
  const plain = { kind: 'i2c', name: 'plain', sda: 10, scl: 11, address: 119 };
  const raw = {
    ...command,
    run: [
      { op: 'i2c.write', args: { target: 'plain', write: [0x00] } },
      { op: 'i2c.read', args: { target: 'plain', read: 2 } },
    ],
  };
  assert.equal(expandCommand(raw, {}, [...buses, plain]).decode, undefined);

  // A pin read never names a driver.
  const gpio = { ...command, run: [{ op: 'pin.read', args: { pin: 'button' } }] };
  assert.equal(expandCommand(gpio, {}, buses).decode, undefined);
});

test('adc.read expands to its resource and carries no safe', () => {
  /** @type {import('../core/io-program.js').Command} */
  const command = {
    name: 'light_read', timeoutMs: 200, returns: true,
    run: [{ op: 'adc.read', args: { target: 'light' } }],
  };
  assert.equal(commandProblem(command, buses), null);
  assert.deepEqual(expandCommand(command, {}, buses).ops,
    [{ op: 'adc.read', args: { target: 'light' }, timeoutMs: 200 }]);
});

test('an i2c or adc target must be declared and be the matching kind', () => {
  assert.match(
    commandProblem({ ...point, run: [{ op: 'i2c.read', args: { target: 'nope', read: 6 } }] }, buses) ?? '',
    /target "nope" is not declared/,
  );
  assert.match(
    commandProblem({ ...point, run: [{ op: 'i2c.read', args: { target: 'button', read: 6 } }] }, buses) ?? '',
    /resource "button" is not an i2c device/,
  );
  assert.match(
    commandProblem({ ...point, run: [{ op: 'adc.read', args: { target: 'env' } }] }, buses) ?? '',
    /resource "env" is not an adc input/,
  );
});

test('an i2c or adc op that carries an address or pin is refused', () => {
  for (const step of [
    { op: 'i2c.read', args: { target: 'env', address: 118, read: 6 } },
    { op: 'i2c.write', args: { target: 'env', pin: 8, write: [1] } },
    { op: 'adc.read', args: { target: 'light', address: 118 } },
  ]) {
    const problem = commandProblem({ ...point, run: [step] }, buses) ?? '';
    assert.match(problem, /takes no (address|pin)/, step.op);
  }
});

test('i2c reads and writes stay inside their byte bounds', () => {
  /** @param {unknown} read */
  const read = (read) => commandProblem(/** @type {import('../core/io-program.js').Command} */ ({
    name: 'probe', timeoutMs: 500, returns: true,
    run: [
      { op: 'i2c.write', args: { target: 'plain', write: [0x00] } },
      { op: 'i2c.read', args: { target: 'plain', read } },
    ],
  }), buses) ?? '';
  assert.match(read(0), /i2c\.read needs a read of 1\.\.64 bytes/);
  assert.match(read(65), /i2c\.read needs a read of 1\.\.64 bytes/);
  assert.match(read(6.5), /i2c\.read needs a read of 1\.\.64 bytes/);
  assert.equal(read(64), '');

  /** @param {unknown} write */
  const write = (write) => commandProblem(/** @type {import('../core/io-program.js').Command} */ ({
    name: 'probe', timeoutMs: 500,
    run: [{ op: 'i2c.write', args: { target: 'env', write } }],
  }), buses) ?? '';
  assert.match(write([]), /i2c\.write needs a write of 1\.\.64 bytes/);
  assert.match(write(new Array(65).fill(1)), /i2c\.write needs a write of 1\.\.64 bytes/);
  assert.match(write([256]), /i2c\.write bytes must be whole numbers 0\.\.255/);
  assert.match(write([1.5]), /i2c\.write bytes must be whole numbers 0\.\.255/);
  assert.equal(write([0, 255]), '');
});

test('a substituted i2c read count is checked again after substitution', () => {
  /** @type {import('../core/io-program.js').Command} */
  const command = {
    name: 'env_read', timeoutMs: 500, returns: true,
    run: [
      { op: 'i2c.write', args: { target: 'plain', write: [0x00] } },
      { op: 'i2c.read', args: { target: 'plain', read: '$count' } },
    ],
  };
  assert.equal(commandProblem(command, buses), null);
  assert.deepEqual(expandCommand(command, { count: 6 }, buses).ops, [
    { op: 'i2c.write', args: { target: 'plain', write: [0x00] }, timeoutMs: 500 },
    { op: 'i2c.read', args: { target: 'plain', read: 6 }, timeoutMs: 500 },
  ]);

  for (const count of [0, 65, 6.5, '$evil']) {
    const { ops, drop } = expandCommand(command, { count }, buses);
    assert.deepEqual(ops, [], String(count));
    assert.match(drop ?? '', /i2c\.read needs a read of 1\.\.64 bytes/, String(count));
  }
});

test('a substituted i2c byte list is checked again after substitution', () => {
  /** @type {import('../core/io-program.js').Command} */
  const command = {
    name: 'env_write', timeoutMs: 500,
    run: [{ op: 'i2c.write', args: { target: 'env', write: '$bytes' } }],
  };
  assert.equal(commandProblem(command, buses), null);
  assert.deepEqual(expandCommand(command, { bytes: [36, 231] }, buses).ops,
    [{ op: 'i2c.write', args: { target: 'env', write: [36, 231] }, timeoutMs: 500 }]);

  for (const bytes of [[], new Array(65).fill(1), [256], [1.5], '$evil']) {
    const { ops, drop } = expandCommand(command, { bytes }, buses);
    assert.deepEqual(ops, [], JSON.stringify(bytes));
    assert.match(drop ?? '',
      /i2c\.write needs a write of 1\.\.64 bytes|i2c\.write bytes must be whole numbers 0\.\.255/,
      JSON.stringify(bytes));
  }
});

test('adc.read refuses stray read and write keys', () => {
  for (const key of ['read', 'write']) {
    /** @type {import('../core/io-program.js').Command} */
    const command = {
      name: 'light_read', timeoutMs: 200, returns: true,
      run: [{ op: 'adc.read', args: { target: 'light', [key]: '$evil' } }],
    };
    assert.match(commandProblem(command, buses) ?? '', /adc\.read takes no read or write/, key);
    const { ops, drop } = expandCommand(command, {}, buses);
    assert.deepEqual(ops, [], key);
    assert.match(drop ?? '', /adc\.read takes no read or write/, key);
  }
});

test('a target on a gpio op is still carried, not silently dropped', () => {
  /** @type {import('../core/io-program.js').Command} */
  const command = {
    name: 'led_on', timeoutMs: 500,
    run: [{ op: 'pin.write', args: { pin: 'sig', level: 1, target: 'led' } }],
  };
  assert.deepEqual(expandCommand(command, {}, resources).ops,
    [{ op: 'pin.write', args: { pin: 5, level: 1, target: 'led' }, safe: 0, timeoutMs: 500 }]);
});

test('a target is a static reference, not a data slot', () => {
  /** @type {import('../core/io-program.js').Command} */
  const swapped = {
    name: 'env_read', timeoutMs: 500, returns: true,
    run: [{ op: 'i2c.read', args: { target: '$target', read: 6 } }],
  };
  assert.match(commandProblem(swapped, buses) ?? '', /target "\$target" is not declared/);
});

test('pwm without a map is the raw pulse width', () => {
  const raw = { ...point, run: [{ op: 'pwm', args: { pin: 'sig', value: 90 } }] };
  assert.equal(commandProblem(raw, resources), null);
  assert.deepEqual(expandCommand(raw, { angle: 90 }, resources).ops,
    [{ op: 'pwm', args: { pin: 5, us: 90 }, safe: 0, timeoutMs: 500 }]);

  // No map, and a schema with no upper bound: the number is the pulse width.
  const fromArg = {
    ...point,
    args: { type: 'object', properties: { angle: { type: 'integer' } } },
    run: [{ op: 'pwm', args: { pin: 'sig', value: '$angle' } }],
  };
  assert.deepEqual(expandCommand(fromArg, { angle: 1500 }, resources).ops,
    [{ op: 'pwm', args: { pin: 5, us: 1500 }, safe: 0, timeoutMs: 500 }]);
});

test('reads carry no safe, and carry the command time', () => {
  /** @type {import('../core/io-program.js').Command} */
  const read = { ...point, args: undefined, returns: true, run: [{ op: 'pin.read', args: { pin: 'button' } }] };
  assert.equal(commandProblem(read, resources), null);
  assert.deepEqual(expandCommand(read, {}, resources).ops,
    [{ op: 'pin.read', args: { pin: 4 }, timeoutMs: 500 }]);
});

test('a read is bounded by the command’s timeout, not by the link’s 5 s', () => {
  // The timeout belongs to the command that asked for the read: a command that
  // allows itself 50 ms must not hold the turn for the carrier's fallback.
  /** @type {import('../core/io-program.js').Command} */
  const quick = {
    ...point, args: undefined, timeoutMs: 50, returns: true,
    run: [{ op: 'pin.read', args: { pin: 'button' } }],
  };
  assert.equal(expandCommand(quick, {}, resources).ops[0].timeoutMs, 50);
});

test('returns needs a read at the end, and every read is part of its result', () => {
  // The one legal shape: work first, then the value that comes back.
  /** @type {import('../core/io-program.js').Command} */
  const ok = {
    ...point,
    returns: true,
    run: [
      { op: 'pin.write', args: { pin: 'sig', level: 1 } },
      { op: 'pin.read', args: { pin: 'button' } },
    ],
  };
  assert.equal(commandProblem(ok, resources), null);

  // `returns` with nothing to return.
  assert.match(
    commandProblem({ ...point, returns: true }, resources) ?? '',
    /returns needs a read at the end/,
  );

  // Two reads are one result, in order: a calibration and a measurement for a
  // driver, or the list the model reads without one.
  assert.equal(commandProblem({
    ...point,
    returns: true,
    run: [
      { op: 'pin.read', args: { pin: 'button' } },
      { op: 'pin.read', args: { pin: 'button' } },
    ],
  }, resources), null);

  // A read that is not the last step runs for nothing.
  assert.match(
    commandProblem({
      ...point,
      returns: true,
      run: [
        { op: 'pin.read', args: { pin: 'button' } },
        { op: 'pin.write', args: { pin: 'sig', level: 1 } },
      ],
    }, resources) ?? '',
    /returns needs a read at the end/,
  );

  // The reverse: a read nobody receives is a value silently swallowed.
  assert.match(
    commandProblem({ ...point, run: [{ op: 'pin.read', args: { pin: 'button' } }] }, resources) ?? '',
    /a trailing read needs returns/,
  );
});

test('a driver refuses a program whose reads it can never decode', () => {
  /** @type {import('../core/io-program.js').Command} */
  const six = {
    name: 'env_read', timeoutMs: 400, returns: true,
    run: [
      { op: 'i2c.write', args: { target: 'env', write: [0x88] } },
      { op: 'i2c.read', args: { target: 'env', read: 6 } },
    ],
  };
  assert.match(commandProblem(six, buses) ?? '', /driver "bme280" needs reads of 26\+8 or 26\+7\+8 bytes/);

  // The two accepted shapes load: 26+8, and 26+7+8.
  const two = {
    ...six,
    run: [
      { op: 'i2c.write', args: { target: 'env', write: [0x88] } },
      { op: 'i2c.read', args: { target: 'env', read: 26 } },
      { op: 'i2c.write', args: { target: 'env', write: [0xf7] } },
      { op: 'i2c.read', args: { target: 'env', read: 8 } },
    ],
  };
  assert.equal(commandProblem(two, buses), null);
  const three = {
    ...six,
    run: [
      { op: 'i2c.write', args: { target: 'env', write: [0x88] } },
      { op: 'i2c.read', args: { target: 'env', read: 26 } },
      { op: 'i2c.write', args: { target: 'env', write: [0xe1] } },
      { op: 'i2c.read', args: { target: 'env', read: 7 } },
      { op: 'i2c.write', args: { target: 'env', write: [0xf7] } },
      { op: 'i2c.read', args: { target: 'env', read: 8 } },
    ],
  };
  assert.equal(commandProblem(three, buses), null);

  // A count that only exists after substitution cannot be held to the contract.
  const dynamic = {
    ...two,
    run: [
      { op: 'i2c.write', args: { target: 'env', write: [0x88] } },
      { op: 'i2c.read', args: { target: 'env', read: '$count' } },
      { op: 'i2c.write', args: { target: 'env', write: [0xf7] } },
      { op: 'i2c.read', args: { target: 'env', read: 8 } },
    ],
  };
  assert.match(commandProblem(dynamic, buses) ?? '', /needs fixed read counts/);
});

test('a driver refuses reads from two devices, even when each is valid alone', () => {
  const second = { kind: 'i2c', name: 'second', sda: 12, scl: 13, address: 120, driver: 'bme280' };
  /** @type {import('../core/io-program.js').Command} */
  const mixed = {
    name: 'mixed', timeoutMs: 400, returns: true,
    run: [
      { op: 'i2c.write', args: { target: 'env', write: [0x88] } },
      { op: 'i2c.read', args: { target: 'env', read: 26 } },
      { op: 'i2c.write', args: { target: 'second', write: [0xf7] } },
      { op: 'i2c.read', args: { target: 'second', read: 8 } },
    ],
  };
  assert.match(commandProblem(mixed, [...buses, second]) ?? '',
    /driver "bme280" reads from different devices/);
});

test('a read before a later write is refused instead of silently dropped', () => {
  /** @type {import('../core/io-program.js').Command} */
  const dropped = {
    name: 'light_then_led', timeoutMs: 500,
    run: [
      { op: 'adc.read', args: { target: 'light' } },
      { op: 'pin.write', args: { pin: 'sig', level: 1 } },
    ],
  };
  assert.match(commandProblem(dropped, buses) ?? '',
    /a read is only data for a returning result; add returns and end on a read/);
});

test('pwm past one 50 Hz period is refused after substitution', () => {
  const raw = { ...point, args: undefined, run: [{ op: 'pwm', args: { pin: 'sig', value: 20001 } }] };
  assert.match(expandCommand(raw, {}, resources).drop ?? '', /pwm us must be 0\.\.20000/);
  const mapped = {
    ...point,
    args: undefined,
    run: [{ op: 'pwm', args: { pin: 'sig', value: 180, map: { from: [0, 180], to: [0, 30000] } } }],
  };
  assert.match(expandCommand(mapped, {}, resources).drop ?? '', /pwm us must be 0\.\.20000/);
});

test('a read must target a gpio input', () => {
  assert.match(
    commandProblem({ ...point, run: [{ op: 'pin.read', args: { pin: 'sig' } }] }, resources) ?? '',
    /resource "sig" is not a gpio input/,
  );
});

test('a pin is a static reference, not a data slot', () => {
  const swapped = { ...point, run: [{ op: 'pin.write', args: { pin: '$level', level: 1 } }] };
  assert.match(commandProblem(swapped, resources) ?? '', /pin "\$level" is not declared/);
  assert.match(expandCommand(swapped, { level: 'sig' }, resources).drop ?? '', /is not declared/);
});

test('a map keeps the pin and drops value and map', () => {
  const { ops } = expandCommand(point, { angle: 0 }, resources);
  assert.deepEqual(ops[0].args, { pin: 5, us: 500 });
});

test('a map with a single input point is not a span', () => {
  const flat = { ...point, run: [{ op: 'pwm', args: { pin: 'sig', value: '$angle', map: { from: [90, 90], to: [500, 2400] } } }] };
  assert.equal(commandProblem(flat, resources), null);
  assert.deepEqual(expandCommand(flat, { angle: 90 }, resources).ops[0].args, { pin: 5, us: 500 });
});

test('map is refused on an op that does not map', () => {
  const unsafe = { ...point, run: [{ op: 'pin.write', args: { pin: 'sig', level: 1, map: { from: [0,1], to: [0,1] } } }] };
  assert.match(commandProblem(unsafe, resources) ?? '', /map is only for pwm/);
});

test('pwm without a value is refused, not expanded to NaN', () => {
  const faceless = { ...point, run: [{ op: 'pwm', args: { pin: 'sig', map: { from: [0, 180], to: [500, 2400] } } }] };
  assert.match(commandProblem(faceless, resources) ?? '', /pwm needs a value/);
  assert.equal(expandCommand(faceless, {}, resources).ops.length, 0);

  // A literal that is not a number never becomes one; a substituted value the
  // command's own schema refuses is refused by that schema first.
  const literal = { ...point, run: [{ op: 'pwm', args: { pin: 'sig', value: 'hot' } }] };
  assert.match(expandCommand(literal, {}, resources).drop ?? '', /pwm value must be a finite number/);
  const { ops, drop } = expandCommand(point, { angle: 'hot' }, resources);
  assert.deepEqual(ops, []);
  assert.match(drop ?? '', /angle must be an integer >= 0 <= 180/);
});

test('an unresolved argument is refused, not sent as undefined', () => {
  const { ops, drop } = expandCommand(point, {}, resources);
  assert.deepEqual(ops, []);
  assert.match(drop ?? '', /argument "angle" is missing/);
});

test('a bad command expands to nothing, with the phrase', () => {
  const { ops, drop } = expandCommand({ ...point, run: [{ op: 'servo', args: {} }] }, {}, resources);
  assert.deepEqual(ops, []);
  assert.match(drop ?? '', /not one of the IO ops/);
});

test('malformed data is a phrase, never a throw', () => {
  // Every argument here is deliberately the wrong shape; the casts say "on
  // purpose", so the test still typechecks while asserting the runtime guard.
  assert.match(commandProblem(/** @type {any} */ ({ timeoutMs: 1, run: {} }), resources) ?? '', /run must be an array of steps/);
  assert.match(commandProblem(/** @type {any} */ (null), resources) ?? '', /command must be an object/);
  assert.match(commandProblem(point, /** @type {any} */ (null)) ?? '', /resources must be an array/);
  assert.equal(commandProblem(point, /** @type {any} */ ([null, ...resources])), null);
  assert.match(expandCommand(point, { angle: 90 }, /** @type {any} */ (null)).drop ?? '', /resources must be an array/);
  assert.match(expandCommand(/** @type {any} */ ({ timeoutMs: 1, run: {} }), {}, resources).drop ?? '', /run must be an array of steps/);
});

test('a __proto__ key is copied as data, not as a prototype', () => {
  const args = JSON.parse('{"pin":"sig","level":1,"__proto__":{"polluted":true}}');
  const plain = { ...point, args: undefined };
  const { ops } = expandCommand({ ...plain, run: [{ op: 'pin.write', args }] }, {}, resources);
  assert.deepEqual(ops[0].args.pin, 5);
  assert.equal(Object.getPrototypeOf(ops[0].args), Object.prototype);
  assert.equal(/** @type {any} */ ({}).polluted, undefined);
});

// --- device.write payloads --------------------------------------------------

const strip = { kind: 'device', name: 'strip', driver: 'ws2812', part: 'ws2812-strip', din: 6 };
const motor = { kind: 'device', name: 'motor', driver: 'tb6612fng', part: 'tb6612fng', ain1: 4, ain2: 5, pwma: 6 };
/** A sampled device with no write contract: its payload is not ours to guess. */
const sensor = { kind: 'device', name: 'sensor', driver: 'bme280', part: 'bme280' };
const devices = [...resources, strip, motor, sensor];

/** @param {string} device @param {Record<string, unknown>} args */
const write = (device, args) => /** @type {import('../core/io-program.js').Command} */ ({
  name: 'write', timeoutMs: 500,
  run: [{ op: 'device.write', args: { device, ...args } }],
});

test('a valid device write expands to the payload it was given', () => {
  const pixels = [[0, 160, 40], [10, 20, 30]];
  const frame = write('strip', { pixels });
  assert.equal(commandProblem(frame, devices), null);
  assert.deepEqual(expandCommand(frame, {}, devices).ops, [
    { op: 'device.write', args: { device: 'strip', pixels }, timeoutMs: 500 },
  ]);

  const spin = write('motor', { direction: 'forward', speed: 0.6, load: 'idle' });
  assert.equal(commandProblem(spin, devices), null);
  assert.deepEqual(expandCommand(spin, {}, devices).ops, [
    { op: 'device.write', args: { device: 'motor', direction: 'forward', speed: 0.6, load: 'idle' }, timeoutMs: 500 },
  ]);
});

test('a malformed device write is refused at load and does not expand', () => {
  /** @param {string} device @param {Record<string, unknown>} args @param {RegExp} pattern */
  const refuse = (device, args, pattern) => {
    const command = write(device, args);
    assert.match(commandProblem(command, devices) ?? '', pattern, JSON.stringify(args));
    const { ops, drop } = expandCommand(command, {}, devices);
    assert.deepEqual(ops, [], JSON.stringify(args));
    assert.match(drop ?? '', pattern, JSON.stringify(args));
  };

  refuse('strip', { pixels: Array.from({ length: 61 }, () => [0, 0, 0]) }, /pixels of 1\.\.60/);
  refuse('strip', { pixels: [[0, 160]] }, /whole numbers 0\.\.255/);
  refuse('strip', { pixels: [[0, 160, 256]] }, /whole numbers 0\.\.255/);
  refuse('strip', { pixels: 'green' }, /pixels of 1\.\.60/);
  refuse('strip', {}, /pixels of 1\.\.60/);

  refuse('motor', { direction: 'sideways', speed: 0.5 }, /direction/);
  refuse('motor', { direction: 'forward', speed: 1.1 }, /speed must be a finite number 0\.\.1/);
  refuse('motor', { direction: 'forward', speed: 0.5, load: 'heavy' }, /load must be idle, load or stall/);
});

test('a device write to a driver with no write contract is refused', () => {
  // The same resource still samples: only writing is outside the contract.
  const sample = /** @type {import('../core/io-program.js').Command} */ ({
    name: 'read', timeoutMs: 500, returns: true,
    run: [{ op: 'device.sample', args: { device: 'sensor' } }],
  });
  assert.equal(commandProblem(sample, devices), null);
  assert.match(
    commandProblem(write('sensor', { direction: 'forward' }), devices) ?? '',
    /driver "bme280" has no device\.write contract/,
  );
});

test('a substituted device payload is checked again after substitution', () => {
  const command = write('motor', { direction: '$direction', speed: '$speed' });
  assert.equal(commandProblem(command, devices), null);
  assert.deepEqual(expandCommand(command, { direction: 'forward', speed: 0.5 }, devices).ops, [
    { op: 'device.write', args: { device: 'motor', direction: 'forward', speed: 0.5 }, timeoutMs: 500 },
  ]);

  for (const [given, pattern] of /** @type {[Record<string, unknown>, RegExp][]} */ ([
    [{ direction: 'sideways', speed: 0.5 }, /direction/],
    [{ direction: 'forward', speed: 1.1 }, /speed must be a finite number 0\.\.1/],
    [{ direction: 'forward', speed: 'fast' }, /speed must be a finite number 0\.\.1/],
  ])) {
    const { ops, drop } = expandCommand(command, given, devices);
    assert.deepEqual(ops, [], JSON.stringify(given));
    assert.match(drop ?? '', pattern, JSON.stringify(given));
  }

  // The optional load is judged on the value that arrives, not the reference.
  const loaded = write('motor', { direction: 'forward', speed: 0.5, load: '$load' });
  assert.equal(commandProblem(loaded, devices), null);
  assert.deepEqual(expandCommand(loaded, { load: 'idle' }, devices).ops, [
    { op: 'device.write', args: { device: 'motor', direction: 'forward', speed: 0.5, load: 'idle' }, timeoutMs: 500 },
  ]);
  assert.match(
    expandCommand(loaded, { load: 'heavy' }, devices).drop ?? '',
    /load must be idle, load or stall/,
  );

  // A strip frame supplied whole is held to the same bound after substitution.
  const frame = write('strip', { pixels: '$pixels' });
  assert.equal(commandProblem(frame, devices), null);
  assert.deepEqual(expandCommand(frame, { pixels: [[1, 2, 3]] }, devices).ops, [
    { op: 'device.write', args: { device: 'strip', pixels: [[1, 2, 3]] }, timeoutMs: 500 },
  ]);
  assert.match(
    expandCommand(frame, { pixels: new Array(61).fill([0, 0, 0]) }, devices).drop ?? '',
    /pixels of 1\.\.60/,
  );
});

test('the two shipped write bodies still load and expand', () => {
  /** @type {[any, string][]} */
  const shipped = [[stripBody, 'strip'], [motorBody, 'driver']];
  for (const [body, device] of shipped) {
    const command = /** @type {any} */ (body.commands[0]);
    assert.equal(commandProblem(command, /** @type {any} */ (body.resources)), null, body.id);
    const { ops, drop } = expandCommand(command, {}, /** @type {any} */ (body.resources));
    assert.equal(drop, undefined, body.id);
    assert.deepEqual(ops.map((op) => [op.op, op.args.device]), [['device.write', device]], body.id);
  }
});
