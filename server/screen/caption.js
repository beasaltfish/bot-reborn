// Caption text for a body's screen (body manifest v2 spec §5.6, §5.8, §5.11):
// wrap the model's reply to the panel's cell budget, then draw it as a bottom
// band over the animation frame the screen is already showing. Pure text and
// JPEG composition, so the layer that owns timers and frames stays elsewhere.

import sharp from 'sharp';

/**
 * The font stack, not a binary: the brain runs on the same machine as the
 * screen, and shipping a ~10 MB CJK font to an open-source repo is not worth
 * it. macOS has PingFang SC; Linux needs Noto Sans CJK installed.
 */
export const FONT_STACK = "'PingFang SC', 'Noto Sans CJK SC', 'Helvetica', 'Arial', sans-serif";
/** Pet frames use 78; a caption band is mostly flat colour, so it costs little. */
const QUALITY = 78;
/** Below this the text is unreadable at any panel distance; clip instead. */
const MIN_FONT = 6;
/** The base for a frame with no picture: the caption still needs a dark plate. */
const SOLID = '#0b0d10';
const BAND = '#000000';
const BAND_OPACITY = 0.62;
const TEXT = '#ffffff';

/**
 * @typedef {{ lines: number, maxChars: number }} CaptionLimits
 * @typedef {{ w: number, h: number }} FrameSize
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
 * The width a line is *drawn* at, in em: ASCII budgeted at 0.6 (wide capitals
 * reach ~0.7–0.9 em) and everything else at 1. Used for the font fit and the
 * clipping check only, so a wide Latin line cannot overflow above the floor.
 * @param {string} text
 * @returns {number}
 */
function fitLength(text) {
  let width = 0;
  for (const ch of text) width += (ch.codePointAt(0) ?? 0) < 0x80 ? 0.6 : 1;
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
 * The font size that fits the panel width and the longest line, but never
 * small enough to be unreadable: below the floor the text is clipped by the
 * panel rather than made smaller.
 * @param {FrameSize} size
 * @param {string[]} lines
 * @returns {number}
 */
function fontSizeFor(size, lines) {
  const margin = Math.max(3, Math.round(size.w * 0.04));
  const widest = Math.max(0.5, ...lines.map((line) => fitLength(line)));
  const byWidth = (size.w - 2 * margin) / widest;
  const byHeight = (size.h * 0.4) / (0.9 + 1.3 * lines.length);
  const byPanel = size.h * 0.2;
  return Math.max(MIN_FONT, Math.floor(Math.min(byWidth, byHeight, byPanel)));
}

/**
 * The band and its lines as one SVG layer the size of the frame.
 * @param {FrameSize} size
 * @param {string[]} lines
 * @param {string} font
 * @param {(line: string) => void} log
 * @param {Set<string>} clipped
 * @returns {string | null}
 */
function overlaySvg(size, lines, font, log, clipped) {
  const shown = lines.filter((line) => line.trim() !== '');
  if (!shown.length) return null;

  const { w, h } = size;
  const fontPx = fontSizeFor(size, shown);
  const margin = Math.max(3, Math.round(w * 0.04));
  const pad = Math.max(2, Math.round(fontPx * 0.45));
  const lineHeight = Math.round(fontPx * 1.3);
  const bandH = Math.min(h, pad * 2 + lineHeight * shown.length);
  const bandTop = h - bandH;
  const baseline = bandTop + pad + Math.round(fontPx * 0.9);

  // The wrap normally keeps every line inside the panel; only the floor can
  // push one wider. Say so once per size instead of on every 2 fps frame.
  const key = `${w}x${h}`;
  const widest = Math.max(...shown.map((line) => fitLength(line)));
  if (widest * fontPx > w - 2 * margin + 0.5 && !clipped.has(key)) {
    clipped.add(key);
    log(`caption: text is clipped at the ${MIN_FONT}px floor on ${key}`);
  }

  const text = shown
    .map(
      (line, i) =>
        `<text x="${w / 2}" y="${baseline + i * lineHeight}" font-family="${escapeXml(font)}"` +
        ` font-size="${fontPx}" font-weight="600" fill="${TEXT}" text-anchor="middle"` +
        ` xml:space="preserve">${escapeXml(line)}</text>`,
    )
    .join('');
  return (
    `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}">` +
    `<rect x="0" y="${bandTop}" width="${w}" height="${bandH}" fill="${BAND}" fill-opacity="${BAND_OPACITY}"/>` +
    text +
    '</svg>'
  );
}

/**
 * A renderer for one brain: `render` is safe to call concurrently, sharp does
 * the work off the event loop.
 * @param {{ font?: string, quality?: number, log?: (line: string) => void }} [options]
 * @returns {{ render: (baseJpeg: Buffer | null, size: FrameSize, lines: string[]) => Promise<Buffer> }}
 */
export function createCaptionRenderer({ font = FONT_STACK, quality = QUALITY, log = () => {} } = {}) {
  /** Sizes already reported as clipped, so the log stays readable. */
  const clipped = new Set();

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
    const overlay = overlaySvg({ w, h }, lines, font, log, clipped);

    let image = baseJpeg
      ? sharp(baseJpeg, { failOn: 'error' }).resize(w, h, { fit: 'fill' })
      : sharp({ create: { width: w, height: h, channels: 3, background: SOLID } });
    if (overlay) image = image.composite([{ input: Buffer.from(overlay), left: 0, top: 0 }]);
    return image.jpeg({ quality, chromaSubsampling: '4:2:0' }).toBuffer();
  }

  return { render };
}
