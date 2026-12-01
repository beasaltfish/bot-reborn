// The one frame a screen gets when a body has nothing to draw. It is a real
// JPEG, not an empty pick: the firmware decodes whatever arrives on the screen
// socket, and leaving the last body's poster up would make a missing source
// look like a working one.

import sharp from 'sharp';

/** @type {Map<string, Promise<Buffer>>} */ const cache = new Map();

/**
 * A solid black JPEG for one `WxH` screen size, made once and reused for every
 * screen of that size. Async because sharp is; the caller sends when it is
 * ready, and a screen that went away in between is dropped.
 * @param {string} size a key from `core/screens.js`, such as `320x240`
 * @returns {Promise<Buffer>}
 */
export function blankFrame(size) {
  const cached = cache.get(size);
  if (cached) return cached;
  const [w, h] = size.split('x').map(Number);
  if (!Number.isInteger(w) || !Number.isInteger(h) || w < 1 || h < 1) {
    return Promise.reject(new Error(`not a screen size: ${size}`));
  }
  const made = sharp({
    create: { width: w, height: h, channels: 3, background: { r: 0, g: 0, b: 0 } },
  }).jpeg({ quality: 80, chromaSubsampling: '4:2:0' }).toBuffer();
  cache.set(size, made);
  return made;
}
