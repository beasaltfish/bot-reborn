import { test } from 'node:test';
import assert from 'node:assert/strict';
import { IoExecutor, RemoteExecutor } from '../../server/body/executor.js';
import { FakeClock } from './fake-clock.js';

function rig(connected = true) {
  const clock = new FakeClock();
  /** @type {any[]} */ const sent = [];
  const ex = new RemoteExecutor((m) => sent.push({ at: clock.t, ...m }),
    { sleep: clock.sleep, now: clock.now, connected });
  return { clock, sent, ex };
}

test('a short move is one bounded order and resolves when it ends', async () => {
  const { clock, sent, ex } = rig();
  let done = false;
  void ex.move([{ drive: 'forward', steer: 'left', duration_ms: 600 }]).then(() => { done = true; });
  await clock.advance(599);
  assert.equal(done, false);
  await clock.advance(1);
  assert.equal(done, true);
  assert.deepEqual(sent, [{ at: 0, type: 'move', drive: 'forward', steer: 'left', ms: 600 }]);
});

test('a long move is renewed early and the renewal covers only what is left', async () => {
  const { clock, sent, ex } = rig();
  void ex.move([{ drive: 'forward', steer: 'straight', duration_ms: 1500 }]);
  await clock.advance(2000);
  assert.deepEqual(sent.map((m) => [m.at, m.ms]), [[0, 1000], [700, 800]]);
});

test('steps run in order', async () => {
  const { clock, sent, ex } = rig();
  void ex.move([
    { drive: 'forward', steer: 'straight', duration_ms: 400 },
    { drive: 'backward', steer: 'right', duration_ms: 300 },
  ]);
  await clock.advance(1000);
  assert.deepEqual(sent.map((m) => [m.at, m.drive, m.ms]), [[0, 'forward', 400], [400, 'backward', 300]]);
});

test('cruise renews every 700 ms until stop, and never orders more than 1000', async () => {
  const { clock, sent, ex } = rig();
  void ex.cruise('forward', 'straight');
  await clock.advance(1500);
  await ex.stop();
  await clock.advance(2000);
  assert.deepEqual(sent.map((m) => [m.at, m.type, m.ms]),
    [[0, 'move', 1000], [700, 'move', 1000], [1400, 'move', 1000], [1500, 'stop', undefined]]);
});

test('motors going away mid-cruise ends the renewals', async () => {
  const { clock, sent, ex } = rig();
  void ex.cruise('forward', 'straight');
  await clock.advance(100);
  ex.connected = false;
  await clock.advance(3000);
  assert.equal(sent.filter((m) => m.type === 'move').length, 1);
  assert.ok(sent.every((m) => m.type !== 'move' || m.ms <= 1000));
});

test('a new move preempts a running one', async () => {
  const { clock, sent, ex } = rig();
  void ex.cruise('forward', 'straight');
  await clock.advance(100);
  void ex.move([{ drive: 'backward', steer: 'left', duration_ms: 300 }]);
  await clock.advance(3000);
  assert.deepEqual(sent.map((m) => [m.at, m.drive]), [[0, 'forward'], [100, 'backward']]);
});

test('nothing is sent while the motors are disconnected', async () => {
  const { clock, sent, ex } = rig(false);
  await Promise.race([ex.move([{ drive: 'forward', steer: 'left', duration_ms: 600 }]), clock.advance(1000)]);
  assert.deepEqual(sent, []);
  assert.equal(ex.connected, false);
});

// --- IO ops ----------------------------------------------------------------
//
// One `cmd` out, one `result` back. The id is what pairs them; the motion
// generation is not (it moves on every order) and the answer may be late.

/**
 * The IO carrier on its own. `IoExecutor` is what the robot's composite builds
 * for a body with commands; `RemoteExecutor` carries motion only, so there is
 * one implementation of an op and one place a `result` is matched.
 */
function ioRig() {
  /** @type {any[]} */ const sent = [];
  const ex = new IoExecutor({ send: (m) => sent.push(m) });
  return { sent, ex };
}

test('io sends one cmd and resolves with the body result', async () => {
  const { sent, ex } = ioRig();
  const p = ex.io({ op: 'pin.write', args: { pin: 5, level: 1 }, safe: 0, timeoutMs: 200 });
  assert.deepEqual(sent, [{
    type: 'cmd', id: 1, op: 'pin.write', args: { pin: 5, level: 1 }, safe: 0, timeoutMs: 200,
  }]);
  ex.onResult({ id: 1, ok: true, value: null });
  assert.equal(await p, null);
});

test('io rejects when the body says no', async () => {
  const { ex } = ioRig();
  const p = ex.io({ op: 'pin.read', args: { pin: 5 }, timeoutMs: 50 });
  ex.onResult({ id: 1, ok: false, error: 'unavailable' });
  await assert.rejects(p, /unavailable/);
});

test('a malformed successful result is an immediate error, not a timeout', async () => {
  const { sent, ex } = ioRig();
  const read = ex.io({ op: 'i2c.read', args: { target: 'env', read: 3 }, timeoutMs: 5000 });
  ex.onResult({ id: sent.at(-1).id, ok: true, value: [1, 2] });
  await assert.rejects(read, /i2c\.read returned 2 bytes, expected 3 bytes/);

  const bytes = ex.io({ op: 'i2c.read', args: { target: 'env', read: 2 }, timeoutMs: 5000 });
  ex.onResult({ id: sent.at(-1).id, ok: true, value: [1, 256] });
  await assert.rejects(bytes, /i2c\.read returned a byte that is not a whole number/);

  const adc = ex.io({ op: 'adc.read', args: { target: 'light' }, timeoutMs: 5000 });
  ex.onResult({ id: sent.at(-1).id, ok: true, value: 12.5 });
  await assert.rejects(adc, /adc\.read returned no millivolt integer/);

  const level = ex.io({ op: 'pin.read', args: { pin: 5 }, timeoutMs: 5000 });
  ex.onResult({ id: sent.at(-1).id, ok: true, value: 2 });
  await assert.rejects(level, /pin\.read returned a level that is not 0 or 1/);

  // A write may answer with nothing: that is not a malformed read.
  const write = ex.io({ op: 'pin.write', args: { pin: 5, level: 1 }, safe: 0, timeoutMs: 5000 });
  ex.onResult({ id: sent.at(-1).id, ok: true, value: null });
  assert.equal(await write, null);
});

test('the sender refuses a frame the bridge cannot parse, before it is sent', async () => {
  const { sent, ex } = ioRig();
  await assert.rejects(ex.io({ op: 'device.sample', args: { device: 'env' }, timeoutMs: 50 }),
    /not on the bridge wire/);
  await assert.rejects(ex.io({ op: 'pwm', args: { pin: 5, us: 20001 }, safe: 0, timeoutMs: 50 }),
    /pwm us must be 0\.\.20000/);
  await assert.rejects(ex.io({ op: 'i2c.read', args: { target: 'env', read: 0 }, timeoutMs: 50 }),
    /read of 1\.\.64/);
  assert.deepEqual(sent, [], 'a refused op must not touch the wire');
});

test('a configure answer is terminal: a later yes cannot reopen a refusal', async () => {
  const { ex } = ioRig();
  // ioRig is configured from the start; make a pending one for this test.
  const pending = new IoExecutor({ send() {} }, { configured: false });
  assert.equal(pending.configureState, 'pending');
  assert.equal(pending.answerConfigured(false), true);
  assert.equal(pending.configureState, 'refused');
  assert.equal(pending.answerConfigured(true), false);
  assert.equal(pending.configureState, 'refused');
  assert.equal(pending.configured, false);
  await assert.rejects(pending.io({ op: 'pin.read', args: { pin: 5 }, timeoutMs: 50 }),
    /bridge is not configured/);
  // The already-ready carrier ignores a late answer too.
  assert.equal(ex.answerConfigured(false), false);
  assert.equal(ex.configured, true);
});

test('io gives up after the op’s own timeout plus slack, and a late answer is ignored', async () => {
  const { sent, ex } = ioRig();
  const p = ex.io({ op: 'pin.read', args: { pin: 5 }, timeoutMs: 10 });
  await assert.rejects(p, /timeout/);
  assert.equal(sent[0].id, 1);
  // The answer arrives after the wait was given up on: normal, not a fault.
  assert.doesNotThrow(() => ex.onResult({ id: 1, ok: true, value: 1 }));
  // And the id is not reused, so the next op cannot be settled by it either.
  const next = ex.io({ op: 'pin.read', args: { pin: 5 }, timeoutMs: 50 });
  ex.onResult({ id: sent[1].id, ok: true, value: 0 });
  assert.equal(await next, 0);
});

test('a read nobody answers rejects at its own timeout, not at the fallback', async () => {
  // The command that asked for the read owns its bound: a `timeoutMs: 50` read
  // must not hold a turn for the carrier's 5 s fallback.
  const { ex } = ioRig();
  const start = Date.now();
  await assert.rejects(ex.io({ op: 'pin.read', args: { pin: 5 }, timeoutMs: 50 }), /timeout/);
  const took = Date.now() - start;
  assert.ok(took >= 40, `gave up before the op's own timeout: ${took} ms`);
  assert.ok(took < 1000, `waited past the op's own timeout: ${took} ms`);
});

test('an id nobody is waiting for settles nothing', async () => {
  const { ex } = ioRig();
  assert.doesNotThrow(() => ex.onResult({ id: 99, ok: true, value: 1 }));
  assert.doesNotThrow(() => ex.onResult({ ok: true }));
});

test('cmd ids wrap at 255, skipping one still in flight, so a late answer cannot land on the wrong call', async () => {
  const { sent, ex } = ioRig();
  // The id is the carrier's, not the pin: every op here targets the same pin
  // so the wrap test exercises the allocator, not the wire bound.
  const op = (/** @type {number} */ _pin) => ({ op: 'pin.write', args: { pin: 5, level: 1 }, safe: 0 });

  // id 1 is left waiting; every id up to 254 is answered at once.
  const first = ex.io(op(0));
  assert.equal(sent.at(-1).id, 1);
  for (let id = 2; id <= 254; id++) {
    const p = ex.io(op(id));
    assert.equal(sent.at(-1).id, id);
    ex.onResult({ id, ok: true, value: id });
    assert.equal(await p, id);
  }
  // id 255 is left waiting too, so the wrap must skip id 1 and take 2.
  const last = ex.io(op(255));
  assert.equal(sent.at(-1).id, 255);
  const wrapped = ex.io(op(256));
  assert.equal(sent.at(-1).id, 2, 'the allocator must wrap, not keep growing');

  // The answer to the FIRST call may only settle the first call.
  let wrappedSettled = false;
  void wrapped.then(() => { wrappedSettled = true; });
  ex.onResult({ id: 1, ok: true, value: 'first' });
  assert.equal(await first, 'first');
  await Promise.resolve();
  assert.equal(wrappedSettled, false, 'a late id-1 result settled the wrapped op');

  ex.onResult({ id: 2, ok: true, value: 'wrapped' });
  assert.equal(await wrapped, 'wrapped');
  ex.onResult({ id: 255, ok: true, value: 'last' });
  assert.equal(await last, 'last');
});

test('with every one of the 255 ids in flight, the next op is refused rather than sharing an id', async () => {
  const { ex } = ioRig();
  /** @type {Promise<unknown>[]} */
  const pending = [];
  for (let i = 0; i < 255; i++) {
    const p = ex.io({ op: 'pin.read', args: { pin: 5 } });
    p.catch(() => {});
    pending.push(p);
  }
  await assert.rejects(ex.io({ op: 'pin.read', args: { pin: 5 } }), /busy/);
  ex.connected = false;
  await Promise.allSettled(pending);
});

test('a lost link is reported before an unconfigured bridge', async () => {
  const ex = new IoExecutor({ send() {} }, { connected: false, configured: false });
  await assert.rejects(ex.io({ op: 'pin.read', args: { pin: 5 }, timeoutMs: 50 }), /disconnected/);
});

test('losing the link rejects every pending io at once, not at its timeout', async () => {
  const { ex } = ioRig();
  const first = assert.rejects(ex.io({ op: 'pin.write', args: { pin: 5, level: 1 }, safe: 0, timeoutMs: 5000 }),
    /disconnected/);
  const second = assert.rejects(ex.io({ op: 'pin.read', args: { pin: 5 } }), /disconnected/);
  ex.connected = false;
  await Promise.all([first, second]);
  // And a disconnected carrier refuses new ops without touching the wire.
  await assert.rejects(ex.io({ op: 'pin.read', args: { pin: 5 } }), /disconnected/);
});

test('a halt abandons pending io, and the next op still works', async () => {
  // `CompositeExecutor.stop()` calls this before it stops the motors: a halt
  // must not leave a turn waiting on an answer the body will never send.
  const { ex } = ioRig();
  const pending = assert.rejects(ex.io({ op: 'pin.read', args: { pin: 5 }, timeoutMs: 5000 }), /disconnected/);
  ex.abort();
  await pending;
  // A halt is not a disconnect: the body is still there for the next command.
  const next = ex.io({ op: 'pin.read', args: { pin: 5 }, timeoutMs: 5000 });
  ex.onResult({ id: 2, ok: true, value: 1 });
  assert.equal(await next, 1);
});

