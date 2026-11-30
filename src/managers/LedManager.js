// Vendor
const { ipcMain } = require('electron');

// Utils
const { toLedLines } = require('../utils/ledColor');

// Page colours are made LED-safe before they reach the board (full
// brightness, saturation floor, gamma: see utils/ledColor.js). The wire
// format is untouched. The startup breath is written as is.
const LED_COLOR_CORRECTION = true;

// Commands understood by the board (see arduino/scripts/V6-LED/SerialCommands.h).
const COMMAND_CLEAR = 'type:led__cmd:clear\n';
const fillCommand = (strip, r, g, b) => `type:led__cmd:fill__strip:${strip}__color:${r},${g},${b}\n`;

// Startup breath: every LED breathes from launch until the menu sends
// its first LED command. Strips 1-4 as in the V6-LED firmware: left strip,
// right strip, controller 1 buttons, controller 2 buttons. One `fill` line
// per strip and frame (the Teensy's USB serial runs at USB speed whatever
// the baud rate). The board's own brightness cap still applies on top.
//
// The colour drifts slowly, independently of the breath: starts red, turns
// pink then purple, and comes back the same way (colors, colorPeriodMs per
// round trip).
const BREATH = {
    strips: [1, 2, 3, 4],
    colors: [
        [255, 0, 0], // red
        [255, 20, 110], // pink
        [130, 0, 255], // purple
    ],
    colorPeriodMs: 14000,
    periodMs: 3200,
    min: 0.06, // never fully off
    max: 1,
    frameMs: 33, // ~30 fps
};

// 0 = first colour (red) ... 1 = last (purple), linear between neighbours.
function breathColor(t) {
    const { colors } = BREATH;
    const x = Math.min(0.9999, Math.max(0, t)) * (colors.length - 1);
    const i = Math.floor(x);
    const k = x - i;
    return colors[i].map((c, j) => c + (colors[i + 1][j] - c) * k);
}

/**
 * LED pass-through between the page and the board.
 *
 * Games drive the LEDs through axis-api, which sends one `led:set` IPC per
 * pixel with a pre-formatted line (`strip;index;r,g,b\n`). That line format is
 * embedded in every shipped game and is forwarded untouched; the board
 * coalesces the lines into frames.
 *
 * The launcher only adds hygiene: the strips are cleared whenever the window
 * goes back to the menu (a game can never leave its colours behind) and
 * whenever the board announces it has (re)booted. Starting a game does not
 * clear them: the menu has just painted the selected game's colours, and most
 * games never set LEDs (old axis-api builds have no LED API), so they keep
 * those; a game that drives the LEDs paints over them.
 *
 * From launch until the menu takes over (its first `led:set` / `led:clear`),
 * every LED breathes, red drifting to pink and purple and back (BREATH).
 */
class LedManager {
    constructor(options = {}) {
        // Props
        this._serialPort = options.serialPort;
        this._parser = options.parser;
        this._windowManager = options.windowManager;
        this._window = options.windowManager.window;

        // Setup
        this._bindAll();
        this._setupEventListeners();
        this._startBreath();
    }

    /**
     * Public
     */
    clear() {
        this._write(COMMAND_CLEAR);
    }

    /**
     * Private
     */
    _bindAll() {
        this._messageReceivedHandler = this._messageReceivedHandler.bind(this);
        this._setColorHandler = this._setColorHandler.bind(this);
        this._clearHandler = this._clearHandler.bind(this);
        this._navigationHandler = this._navigationHandler.bind(this);
        this._serialPortWriteHandler = this._serialPortWriteHandler.bind(this);
    }

    _setupEventListeners() {
        this._parser.on('data', this._messageReceivedHandler);
        ipcMain.on('led:set', this._setColorHandler);
        ipcMain.on('led:clear', this._clearHandler);
        this._window.webContents.on('did-start-loading', this._navigationHandler);
    }

    _startBreath() {
        const start = Date.now();
        let last = '';
        const cosine = (t, period) => 0.5 - 0.5 * Math.cos((((t % period) / period) * Math.PI * 2));
        this._breathTimer = setInterval(() => {
            const t = Date.now() - start;
            // Smooth in / out, squared so it lingers dim like a breath.
            const wave = cosine(t, BREATH.periodMs);
            const level = BREATH.min + (BREATH.max - BREATH.min) * wave * wave;
            const color = breathColor(cosine(t, BREATH.colorPeriodMs));
            const [r, g, b] = color.map((c) => Math.round(c * level));
            const key = `${r},${g},${b}`;
            if (key === last) return;
            last = key;
            this._write(BREATH.strips.map((strip) => fillCommand(strip, r, g, b)).join(''));
        }, BREATH.frameMs);
    }

    // The page owns the LEDs from now on: stop and start from black.
    _stopBreath() {
        if (!this._breathTimer) return;
        clearInterval(this._breathTimer);
        this._breathTimer = null;
        this.clear();
    }

    _write(data) {
        if (typeof data !== 'string' || data.length === 0) return;
        this._serialPort.write(data, this._serialPortWriteHandler);
    }

    /**
     * Handlers
     */
    _messageReceivedHandler(data) {
        // The board starts dark; clearing on "ready" also resets anything the
        // launcher believed was lit if the board was replugged mid-session.
        // While breathing the next frame repaints them.
        if (typeof data === 'string' && data.startsWith('type:ready') && !this._breathTimer) this.clear();
    }

    _setColorHandler(event, payload = {}) {
        this._stopBreath();
        this._write(LED_COLOR_CORRECTION ? toLedLines(payload.data) : payload.data);
    }

    _clearHandler() {
        this._stopBreath();
        this.clear();
    }

    _navigationHandler() {
        // WindowManager sets its url before loading (openUrl, exit, sleep), so
        // it is the page being loaded. Game start (or a game reloading):
        // keep the menu's colours. Back to the menu: clear, it repaints.
        // Something other than the menu was opened while breathing (a tool
        // started on launch): stop, as if the page had taken over.
        if (this._windowManager.url !== this._windowManager.originalUrl) {
            this._stopBreath();
            return;
        }
        // The menu loading at launch must not cut the breath (it repaints
        // every frame anyway); it ends with the menu's first LED command.
        if (this._breathTimer) return;
        this.clear();
    }

    _serialPortWriteHandler(error) {
        if (error) console.error('LED write failed', error);
    }
}

module.exports = LedManager;
