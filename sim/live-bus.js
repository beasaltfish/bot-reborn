// What the live workbench puts on its fixture bus: one BME280 for a placed
// sensor on a declared i2c resource, and a constant millivolt source for every
// declared adc input.
//
// This is the smallest honest fixture, not a device model. A resource with no
// placed, powered sensor wired to the same pins has no device and refuses; the
// bench must never answer zeros for hardware the body did not show up with.
// The values are fixed so a session is reproducible; the part panel's
// environment sliders still drive the `device.*` lesson model.

import { createBus } from './bus.js';
import { nets } from './netlist.js';
import { bme280Wiring } from './devices/bme280-wiring.js';
import { createBme280Fixture } from './devices/bme280-fixture.js';

/** One declared adc input's constant reading, in millivolts. */
export const ADC_MILLIVOLTS = 1500;

/** @param {unknown} resources @returns {any[]} */
function listOf(resources) {
  if (Array.isArray(resources)) return resources;
  if (resources instanceof Map) return [...resources.values()];
  if (resources && typeof resources === 'object') return Object.values(resources);
  return [];
}

/**
 * The devices a body's declared resources can reach on this bench.
 * @param {{ bench: import('./bench.js').Bench, resources: unknown }} o
 * @returns {{ devices: Array<{ sda?: number, scl?: number, address: number,
 *   device: ReturnType<typeof createBme280Fixture> }>, adc: Record<string, number> }}
 */
export function liveBenchDevices({ bench, resources }) {
  const list = listOf(resources);
  const network = nets(bench);
  const sensors = bench.placed.filter((part) => part.part === 'bme280-i2c' && !part.burnt);
  const devices = [];
  /** @type {Record<string, number>} */
  const adc = {};
  for (const resource of list) {
    if (!resource || typeof resource !== 'object') continue;
    if (resource.kind === 'adc' && Number.isInteger(resource.gpio)) {
      adc[String(resource.gpio)] = ADC_MILLIVOLTS;
      continue;
    }
    if (resource.kind !== 'i2c' || !Number.isInteger(resource.address)) continue;
    // The breakout answers at 0x76 or 0x77; the minimal fixture does not model
    // the SDO jumper, so either address finds a placed sensor.
    if (resource.address !== 0x76 && resource.address !== 0x77) continue;
    const sensor = sensors.find((part) => {
      const wiring = bme280Wiring(bench, part.id);
      if (!wiring.supported) return false;
      // The address alone is not the device: the declared pins must be the
      // pins the sensor is actually wired to. A resource that names another
      // bus is a different device, even at the same address.
      if (!Number.isInteger(resource.sda) || !Number.isInteger(resource.scl)) return true;
      return network.same(`${part.id}:SDI`, `esp:GPIO${resource.sda}`)
        && network.same(`${part.id}:SCK`, `esp:GPIO${resource.scl}`);
    });
    if (!sensor) continue;
    devices.push({
      sda: resource.sda,
      scl: resource.scl,
      address: resource.address,
      device: createBme280Fixture(),
    });
  }
  return { devices, adc };
}

/**
 * The bench bus for these resources: a declared device resolves, anything else
 * (an undeclared target, an address no placed part carries) refuses.
 * @param {{ bench: import('./bench.js').Bench, resources: unknown }} o
 */
export function createLiveBus({ bench, resources }) {
  const { devices, adc } = liveBenchDevices({ bench, resources });
  return createBus({ devices, adc });
}
