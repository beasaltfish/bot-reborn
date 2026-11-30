// Caption text for a body's screen (body manifest v2 spec §5.6, §5.8, §5.11):
// wrap the model's reply to the panel's cell budget, then draw it as a bottom
// band over the animation frame the screen is already showing. Pure text and
// JPEG composition, so the layer that owns timers and frames stays elsewhere.

/**
 * The image library, loaded when the first frame is drawn rather than when the
 * module is imported. A brain without sharp must still boot, animate and speak;
 * only the caption needs it.
 * @type {Promise<any> | null}
 */
let sharpPromise = null;

/** @returns {Promise<any>} */
function importSharp() {
  sharpPromise ??= import('sharp')
    .then((module) => module.default ?? module)
    .catch((error) => {
      // Not cached as a failure: a later install should be able to work without
      // restarting the brain.
      sharpPromise = null;
      throw error;
    });
  return sharpPromise;
}

/**
 * The font stack, not a binary: the brain runs on the same machine as the
 * screen, and shipping a ~10 MB CJK font to an open-source repo is not worth
 * it. macOS has PingFang SC; Linux needs Noto Sans CJK installed.
 */
export const FONT_STACK = "'PingFang SC', 'Noto Sans CJK SC', 'Helvetica', 'Arial', sans-serif";
/** Pet frames use 78; a caption band is mostly flat colour, so it costs little. */
const QUALITY = 78;
/** Below this the text is unreadable at any panel distance; shorten it instead. */
const MIN_FONT = 6;
/** The base for a frame with no picture: the caption still needs a dark plate. */
const SOLID = '#0b0d10';
const BAND = '#000000';
const BAND_OPACITY = 0.62;
const TEXT = '#ffffff';

/**
 * @typedef {{ lines: number, maxChars: number }} CaptionLimits
 * @typedef {{ w: number, h: number, round?: boolean }} FrameSize
 * @typedef {{ text: string, space: boolean }} Token
 */

/**
 * Code points that occupy a full cell and may break between any two of them.
 * Emoji are included: they are one cell and never part of a Latin word.
 * @type {readonly [number, number][]}
 */
const WIDE = [
  [0x1100, 0x115f], // Hangul Jamo
  [0x2e80, 0x303e], // CJK radicals, Kangxi, CJK punctuation
  [0x3041, 0x33ff], // kana, Bopomofo, compatibility
  [0x3400, 0x4dbf], // CJK extension A
  [0x4e00, 0x9fff], // CJK unified ideographs
  [0xa000, 0xa4cf], // Yi
  [0xac00, 0xd7a3], // Hangul syllables
  [0xf900, 0xfaff], // CJK compatibility ideographs
  [0xfe30, 0xfe4f], // CJK compatibility forms
  [0xff00, 0xff60], // fullwidth forms
  [0xffe0, 0xffe6], // fullwidth signs
  [0x1f300, 0x1faff], // emoji
  [0x20000, 0x3fffd], // CJK extensions B and beyond
];

/** @param {number} cp */
function isWide(cp) {
  return WIDE.some(([from, to]) => cp >= from && cp <= to);
}

/**
 * A display cell, as the code counts it: an ASCII code point (`< 0x80`) is 0.5
 * and every other one is 1 — CJK and fullwidth, but also accented Latin and
 * emoji, because the branch is ASCII versus not and nothing finer. That is the
 * safe direction: it may wrap earlier than a proportional font would, never
 * later than the panel. This is `wrapCaption`'s budget; fitting the SVG uses
 * the wider estimate below, because 0.5 cell is narrower than a capital Latin
 * glyph really is.
 * @param {string} text
 * @returns {number}
 */
function cellLength(text) {
  let cells = 0;
  for (const ch of text) cells += (ch.codePointAt(0) ?? 0) < 0x80 ? 0.5 : 1;
  return cells;
}

/**
 * The width one ASCII code point is *drawn* at, in em. A single 0.6 figure was
 * too optimistic: `W` and `M` reach ~0.95 em, and librsvg draws the real glyph
 * width whatever `textLength` says, so a wide line ran under the round clip
 * instead of being shortened. This is a deliberately conservative table, used
 * for the font fit and the fit/truncation check only.
 * @param {string} ch
 * @returns {number}
 */
function asciiEm(ch) {
  if (ch === 'W' || ch === 'M' || ch === '@' || ch === '%') return 0.95;
  if (ch === 'w' || ch === 'm') return 0.92;
  if (ch >= 'A' && ch <= 'Z') return 0.75;
  if (ch >= '0' && ch <= '9') return 0.62;
  return 0.6;
}

/**
 * The width a line is *drawn* at, in em: the ASCII table above, everything
 * else at 1. Used for the font fit and the truncation check, so a wide Latin
 * line is shortened before the panel's edge can clip it.
 * @param {string} text
 * @returns {number}
 */
function fitLength(text) {
  let width = 0;
  for (const ch of text) width += (ch.codePointAt(0) ?? 0) < 0x80 ? asciiEm(ch) : 1;
  return width;
}

/**
 * Split text into tokens a line may break between: Latin words keep together,
 * every wide character is its own token so CJK wraps anywhere. `space` says a
 * gap in the source separated this token from the previous one.
 * @param {string} text
 * @returns {Token[]}
 */
function tokenize(text) {
  /** @type {Token[]} */ const tokens = [];
  let word = '';
  let space = false;
  const flush = () => {
    if (!word) return;
    tokens.push({ text: word, space });
    word = '';
    space = false;
  };
  for (const ch of text) {
    const cp = ch.codePointAt(0) ?? 0;
    if (/\s/.test(ch)) {
      flush();
      space = true;
    } else if (isWide(cp)) {
      flush();
      tokens.push({ text: ch, space });
      space = false;
    } else {
      word += ch;
    }
  }
  flush();
  return tokens;
}

/**
 * Cut a word that alone is wider than a line into line-sized pieces.
 * @param {string} text
 * @param {number} budget
 * @returns {string[]}
 */
function splitByCells(text, budget) {
  /** @type {string[]} */ const pieces = [];
  let piece = '';
  let width = 0;
  for (const ch of text) {
    const w = cellLength(ch);
    if (piece && width + w > budget + 1e-9) {
      pieces.push(piece);
      piece = '';
      width = 0;
    }
    piece += ch;
    width += w;
  }
  if (piece) pieces.push(piece);
  return pieces;
}

/**
 * Shorten a line to make room for the ellipsis, never past the cell budget.
 * @param {string} line
 * @param {number} budget
 * @returns {string}
 */
function ellipsize(line, budget) {
  let kept = line.trimEnd();
  while (kept && cellLength(kept) + 1 > budget + 1e-9) {
    kept = [...kept].slice(0, -1).join('');
  }
  return `${kept}…`;
}

/**
 * Wrap a reply into at most `lines` lines of `maxChars` display cells.
 *
 * Latin words are not split unless the word alone is wider than a line; CJK
 * breaks between any two characters. When the text does not fit, the last
 * line ends with `…`.
 * @param {string} text
 * @param {CaptionLimits} limits
 * @returns {string[]}
 */
export function wrapCaption(text, { lines, maxChars }) {
  const lineLimit = Math.max(1, Math.floor(lines));
  const budget = Math.max(0.5, maxChars);
  /** @type {string[]} */ const wrapped = [];
  let line = '';
  let width = 0;
  const breakLine = () => {
    wrapped.push(line);
    line = '';
    width = 0;
  };

  for (const token of tokenize(String(text ?? ''))) {
    const pieces =
      cellLength(token.text) > budget ? splitByCells(token.text, budget) : [token.text];
    for (const [i, piece] of pieces.entries()) {
      const gap = i === 0 && token.space && line ? 0.5 : 0;
      const w = cellLength(piece);
      if (line && width + gap + w > budget + 1e-9) breakLine();
      if (!line) {
        line = piece;
        width = w;
      } else {
        line += `${gap ? ' ' : ''}${piece}`;
        width += gap + w;
      }
    }
  }
  if (line) breakLine();

  if (wrapped.length > lineLimit) {
    const kept = wrapped.slice(0, lineLimit);
    kept[kept.length - 1] = ellipsize(kept[kept.length - 1], budget);
    return kept;
  }
  return wrapped;
}

/** @param {string} text */
function escapeXml(text) {
  return text.replace(/[&<>"']/g, (ch) =>
    ch === '&' ? '&amp;'
      : ch === '<' ? '&lt;'
        : ch === '>' ? '&gt;'
          : ch === '"' ? '&quot;'
            : '&apos;',
  );
}

/**
 * How much horizontal room a line really has. A rectangular panel is the one
 * margin; a round one is the chord of its disc at that line's height, so text
 * never runs into the part of the square the glass does not show.
 * @param {FrameSize} size
 * @param {number} y the line's baseline
 * @param {number} fontPx
 * @returns {number}
 */
function usableWidth(size, y, fontPx) {
  const { w, h } = size;
  const margin = Math.max(3, Math.round(w * 0.04));
  const square = Math.max(1, w - 2 * margin);
  if (size.round !== true) return square;
  const r = Math.min(w, h) / 2;
  const cy = h / 2;
  // The narrowest row of the glyph box is what the line must fit inside.
  const dy = Math.max(Math.abs(y - fontPx * 0.9 - cy), Math.abs(y + fontPx * 0.2 - cy));
  if (dy >= r) return 1;
  const chord = 2 * Math.sqrt(r * r - dy * dy) - 2 * margin;
  return Math.max(1, Math.min(square, chord));
}

/**
 * The font size that fits the panel width and the longest line, but never
 * small enough to be unreadable: below the floor the line itself is shortened
 * rather than clipped by the panel. Round panels budget a narrower width
 * because their corners are not glass.
 * @param {FrameSize} size
 * @param {string[]} lines
 * @returns {number}
 */
function fontSizeFor(size, lines) {
  const margin = Math.max(3, Math.round(size.w * 0.04));
  const widest = Math.max(0.5, ...lines.map((line) => fitLength(line)));
  const budget = size.round === true
    ? Math.max(1, Math.min(size.w, size.h) * 0.45)
    : size.w - 2 * margin;
  const byWidth = budget / widest;
  const byHeight = (size.h * 0.4) / (0.9 + 1.3 * lines.length);
  const byPanel = size.h * 0.2;
  return Math.max(MIN_FONT, Math.floor(Math.min(byWidth, byHeight, byPanel)));
}

/**
 * Shorten a line until the conservative glyph estimate fits the width it is
 * actually drawn in, ending with `…` when anything was cut. This is the exact
 * fit the renderer's SVG backend can honour: librsvg ignores `textLength`, so
 * a line must be physically short enough to fit, or a wide Latin line still
 * runs under the round glass.
 * @param {string} line
 * @param {number} maxPx
 * @param {number} fontPx
 * @returns {{ text: string, truncated: boolean }}
 */
function fitLine(line, maxPx, fontPx) {
  if (fitLength(line) * fontPx <= maxPx + 0.5) return { text: line, truncated: false };
  const chars = [...line];
  while (chars.length > 0) {
    const candidate = `${chars.join('').trimEnd()}…`;
    if (fitLength(candidate) * fontPx <= maxPx + 0.5) return { text: candidate, truncated: true };
    chars.pop();
  }
  return { text: '', truncated: true };
}

/**
 * The band and its lines as one SVG layer the size of the frame.
 *
 * Each line is measured against the width it actually has and shortened to
 * fit; the note callback is how that truncation reaches the log, once per line
 * rather than per 2 fps frame.
 * @param {FrameSize} size
 * @param {string[]} lines
 * @param {string} font
 * @param {(line: string, index: number) => void} note
 * @returns {string | null}
 */
function overlaySvg(size, lines, font, note) {
  const shown = lines.filter((line) => line.trim() !== '');
  if (!shown.length) return null;

  const { w, h } = size;
  const fontPx = fontSizeFor(size, shown);
  const pad = Math.max(2, Math.round(fontPx * 0.45));
  const lineHeight = Math.round(fontPx * 1.3);
  const bandH = Math.min(h, pad * 2 + lineHeight * shown.length);
  const bandTop = h - bandH;
  const baseline = bandTop + pad + Math.round(fontPx * 0.9);

  const text = shown
    .map((line, i) => {
      const y = baseline + i * lineHeight;
      const usable = usableWidth(size, y, fontPx);
      const fitted = fitLine(line, usable, fontPx);
      if (fitted.truncated) note(line, i);
      // No `textLength`: librsvg ignores it, and adding it only made the code
      // look like it prevented a clip it did not prevent. The shortened text
      // is the fit; the clip below is the last-resort guarantee.
      return `<text x="${w / 2}" y="${y}" font-family="${escapeXml(font)}"` +
        ` font-size="${fontPx}" font-weight="600" fill="${TEXT}" text-anchor="middle"` +
        ` xml:space="preserve">${escapeXml(fitted.text)}</text>`;
    })
    .join('');
  // A round panel's glass is a disc: without this, the band's corners and the
  // ends of a line are still drawn in the square the eye never sees.
  const clip = size.round === true
    ? `<defs><clipPath id="caption-panel"><circle cx="${w / 2}" cy="${h / 2}" r="${Math.min(w, h) / 2}"/></clipPath></defs>`
    : '';
  const content =
    `<rect x="0" y="${bandTop}" width="${w}" height="${bandH}" fill="${BAND}" fill-opacity="${BAND_OPACITY}"/>` +
    text;
  return (
    `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}">` +
    clip +
    (size.round === true ? `<g clip-path="url(#caption-panel)">${content}</g>` : content) +
    '</svg>'
  );
}

/**
 * A renderer for one brain: `render` is safe to call concurrently, sharp does
 * the work off the event loop.
 *
 * `loadSharp` is injectable so a test can prove a renderer whose image library
 * will not load fails in one readable sentence rather than at import time.
 * @param {{ font?: string, quality?: number, log?: (line: string) => void,
 *           loadSharp?: () => Promise<any> }} [options]
 * @returns {{ render: (baseJpeg: Buffer | null, size: FrameSize, lines: string[]) => Promise<Buffer> }}
 */
export function createCaptionRenderer({
  font = FONT_STACK, quality = QUALITY, log = () => {}, loadSharp = importSharp,
} = {}) {
  /** The lines array of the reply being drawn. Identity, not text: two
   * identical replies are two arrays and each gets its own truncation log. */
  let reply = /** @type {string[] | null} */ (null);
  /** Lines already reported for this reply, by text. @type {Set<string>} */
  let noted = new Set();

  /** @param {string} line @param {number} index @param {FrameSize} size */
  function noteTruncation(line, index, size) {
    if (noted.has(line)) return;
    noted.add(line);
    log(`caption: line ${index + 1} is truncated to fit ${size.w}x${size.h}`);
  }

  /** @param {Buffer | null} baseJpeg @param {FrameSize} size @param {string[]} lines */
  async function render(baseJpeg, size, lines) {
    if (!Number.isFinite(size?.w) || size.w <= 0 || !Number.isFinite(size?.h) || size.h <= 0) {
      throw new Error(`caption: frame size must be positive, got ${size?.w}x${size?.h}`);
    }
    if (!Array.isArray(lines)) {
      throw new Error('caption: lines must be an array of strings');
    }
    const w = Math.max(1, Math.round(size.w));
    const h = Math.max(1, Math.round(size.h));
    const shot = { w, h, round: size.round === true };
    // A new reply resets the line log; the same reply redrawn at 2 fps does
    // not repeat it. `wrapCaption` returns a fresh array for every `set`, so
    // identity distinguishes two identical replies that content cannot. The
    // empty array of a fallback frame is not a reply and must not reset it,
    // or a long line logged once would log again when it is restored.
    if (lines.length > 0 && lines !== reply) {
      reply = lines;
      noted = new Set();
    }
    const overlay = overlaySvg(shot, lines, font, (line, index) => noteTruncation(line, index, shot));

    let sharp;
    try {
      sharp = await loadSharp();
    } catch (error) {
      throw new Error(
        `caption: the image renderer (sharp) could not load: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
    let image = baseJpeg
      ? sharp(baseJpeg, { failOn: 'error' }).resize(w, h, { fit: 'fill' })
      : sharp({ create: { width: w, height: h, channels: 3, background: SOLID } });
    if (overlay) image = image.composite([{ input: Buffer.from(overlay), left: 0, top: 0 }]);
    return image.jpeg({ quality, chromaSubsampling: '4:2:0' }).toBuffer();
  }

  return { render };
}
