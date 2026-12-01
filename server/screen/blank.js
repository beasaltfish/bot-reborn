// The one frame a screen gets when a body has nothing to draw. It is a real
// JPEG, not an empty pick: the firmware decodes whatever arrives on the screen
// socket, and leaving the last body's poster up would make a missing source
// look like a working one.

import sharp from 'sharp';
import { frameSizes, sizeKey } from '../../core/screens.js';

/** The sizes this repository actually renders; only these are worth caching. */
const KNOWN = new Set(frameSizes().map(sizeKey));
/** A small cap even for known sizes, so the map cannot grow with clients. */
const MAX_CACHE = 8;

/** @type {Map<string, Promise<Buffer>>} */ const cache = new Map();

/**
 * A solid black JPEG for one `WxH` screen size. A known panel size is made once
 * and reused (with a tiny LRU); any other client-advertised size is rendered
 * fresh and not retained, so a body cannot make the brain cache thousands of
 * one-off images. Async because sharp is; the caller sends when it is ready.
 * @param {string} size a key from `core/screens.js`, such as `320x240`
 * @returns {Promise<Buffer>}
 */
export function blankFrame(size) {
  const known = KNOWN.has(size);
  if (known) {
    const cached = cache.get(size);
    if (cached) {
      // Refresh the LRU position: the most recently asked size evicts last.
      cache.delete(size);
      cache.set(size, cached);
      return cached;
    }
  }
  const [w, h] = size.split('x').map(Number);
  if (!Number.isInteger(w) || !Number.isInteger(h) || w < 1 || h < 1) {
    return Promise.reject(new Error(`not a screen size: ${size}`));
  }
  const made = sharp({
    create: { width: w, height: h, channels: 3, background: { r: 0, g: 0, b: 0 } },
  }).jpeg({ quality: 80, chromaSubsampling: '4:2:0' }).toBuffer();
  if (known) {
    cache.set(size, made);
    while (cache.size > MAX_CACHE) {
      const oldest = cache.keys().next().value;
      if (oldest === undefined) break;
      cache.delete(oldest);
    }
    // A failed render must not poison the cache forever.
    made.catch(() => cache.delete(size));
  }
  return made;
}
