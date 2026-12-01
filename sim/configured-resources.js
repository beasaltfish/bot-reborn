// The resources a protocol-3 body declared in `configure`, kept in a plain
// record so the bench IO can resolve an op's `target` by name.
//
// The table is mutated in place on purpose: the bench IO captures the record
// when it is built, and `configure` arrives after that, on the link. A fresh
// object on every configure would leave the bench holding the old table.
//
// The bench does not decide who owns what here — the brain resolved the body
// and sent its table; this only keeps the last answer, cleared whenever the
// board stops or a new plug-in starts.

/**
 * @typedef {{ name: string, kind?: string, address?: number, gpio?: number }} ConfiguredResource
 */
export function createConfiguredResources() {
  // A null prototype makes `__proto__` and `constructor` ordinary keys; they
  // are still refused below because a resource called either would shadow the
  // table's own object behaviour for every later lookup.
  /** @type {Record<string, ConfiguredResource>} */
  const table = Object.create(null);
  /**
   * Replace the table with the resources from one `configure`. Anything that
   * is not a named object is ignored: the bench refuses an op on a resource it
   * cannot name, rather than trusting a half-parsed entry.
   * @param {unknown} resources
   */
  function set(resources) {
    for (const key of Object.keys(table)) delete table[key];
    for (const resource of Array.isArray(resources) ? resources : []) {
      const name = resource?.name;
      if (typeof name !== 'string') continue;
      if (name === '__proto__' || name === 'constructor' || name === 'prototype') continue;
      table[name] = resource;
    }
  }
  return { table, set };
}
