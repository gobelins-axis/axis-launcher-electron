// LED-safe colours. Games pick their colours for a screen; on WS2812 LEDs the
// same numbers look wrong: dark colours barely light, pastels and muddy
// colours wash out to dim white, and every secondary channel is too strong
// because the LEDs are linear while the colours are sRGB.
//
// toLedColor(r, g, b), each 0..255:
//   1. near black stays off (games switch an LED off with #000);
//   2. full brightness: hue and saturation kept, strongest channel at 255
//      (how bright the strips are is the board's brightness cap, not the
//      game's colour);
//   3. saturation floor: weak saturation is lifted to MIN_SATURATION, near
//      greys (under GREY_SATURATION) stay white on purpose;
//   4. gamma: sRGB -> linear, so the strip looks like the colour on screen.
//
// Same algorithm (steps 1-3, the on-screen preview) in
// game-colors/public/ledColor.js: keep both in sync.

const OFF_VALUE = 0.04; // max channel / 255 under which the LED stays off
const GREY_SATURATION = 0.1;
const MIN_SATURATION = 0.65;
const GAMMA = 2.2;

function toLedColor(r, g, b) {
    const max = Math.max(r, g, b);
    const min = Math.min(r, g, b);
    if (max / 255 < OFF_VALUE) return [0, 0, 0];

    // 2. Full value: the strongest channel becomes 1.
    let channels = [r, g, b].map((c) => c / max);

    // 3. HSV saturation = (max - min) / max = 1 - weakest channel. Lifting it
    // pushes every channel away from white by the same factor (hue kept).
    const saturation = (max - min) / max;
    if (saturation >= GREY_SATURATION && saturation < MIN_SATURATION) {
        const k = MIN_SATURATION / saturation;
        channels = channels.map((c) => 1 - (1 - c) * k);
    }

    // 4. Gamma.
    return channels.map((c) => Math.round(255 * Math.pow(Math.min(1, Math.max(0, c)), GAMMA)));
}

const LEGACY_LINE = /^(\d+);(\d+);([\d.]+),([\d.]+),([\d.]+)$/;
const TYPED_COLOR = /(__color:)([\d.]+),([\d.]+),([\d.]+)/;

/**
 * Rewrites the colours of LED lines sent by a page (axis-api's frozen
 * `strip;index;r,g,b` and the typed `...__color:r,g,b` commands), keeping
 * everything else, line endings included.
 */
function toLedLines(data) {
    if (typeof data !== 'string') return data;
    return data.split('\n').map((line) => {
        const cr = line.endsWith('\r') ? '\r' : '';
        const body = cr ? line.slice(0, -1) : line;

        const legacy = body.match(LEGACY_LINE);
        if (legacy) {
            const [r, g, b] = toLedColor(+legacy[3], +legacy[4], +legacy[5]);
            return `${legacy[1]};${legacy[2]};${r},${g},${b}${cr}`;
        }
        if (body.startsWith('type:led__')) {
            return body.replace(TYPED_COLOR, (_, key, r, g, b) => `${key}${toLedColor(+r, +g, +b).join(',')}`) + cr;
        }
        return line;
    }).join('\n');
}

module.exports = { toLedColor, toLedLines };
