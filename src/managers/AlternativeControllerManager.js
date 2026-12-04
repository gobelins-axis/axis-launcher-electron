// Vendor
const { ipcMain } = require('electron');
const { SerialPort } = require('serialport');
const { ReadlineParser } = require('@serialport/parser-readline');

// Utils
const parseMessage = require('../utils/parseMessage');
const formatMessage = require('../utils/formatMessage');

// Alternative boards talk at the de-facto default of Uno / Nano / ESP32
// sketches. Teensy ignores the baud rate on USB serial.
const BAUD_RATE = 115200;
// Speeds a board may ask for in its ready message (`__baud:<n>`). Only matters
// for boards behind a USB-serial chip (Uno, Nano, most ESP32 dev boards).
const ALLOWED_BAUD_RATES = [9600, 19200, 38400, 57600, 115200, 230400, 250000, 500000, 1000000, 2000000];
// Opening the port resets most Arduino boards (DTR); an Uno needs about two
// seconds to boot before it can announce itself.
const HANDSHAKE_TIMEOUT = 3000;
// Sent right after opening, for boards that do not reset on open (Teensy).
const PING = 'type:ping\r\n';
// Slots 1 and 2 are the cabinet's own controllers.
const FIRST_SLOT = 3;

const STATE_HANDSHAKING = 'handshaking';
const STATE_SWITCHING = 'switching'; // agreed on another baud rate, waiting for ready at that speed
const STATE_CONNECTED = 'connected';
const STATE_REJECTED = 'rejected';
const STATE_CLOSED = 'closed';

/**
 * Alternative controllers: any USB serial board plugged into the machine
 * while it runs (Uno, Nano, ESP32, Teensy...).
 *
 * A board is not identified by its USB ids but by a handshake. When the
 * watcher reports a new port, it is opened and pinged; the board has
 * HANDSHAKE_TIMEOUT to answer `type:ready__controller:<name>`.
 * Boards that stay silent are closed and ignored until unplugged, so the
 * launcher never keeps hold of a device plugged in for another reason (an
 * Arduino IDE upload keeps working).
 *
 * A board may ask for another speed by adding `__baud:<n>` to its ready line
 * (one of ALLOWED_BAUD_RATES). The launcher answers `type:baud__rate:<n>` at
 * 115200, switches its side and pings again; the board switches when it reads
 * the answer and announces itself again at the new speed, which accepts it.
 * Older launchers ignore the field and never answer, so the board stays at
 * 115200. A request for an unknown speed is ignored (accepted at 115200).
 *
 * Accepted boards get a slot (3, 4, ...) and send `type:alternative__...`
 * lines. The line is parsed like every other message and forwarded to the
 * page as is, so a game and its controller agree on the fields between them.
 *
 * IPC (main -> renderer):
 *   alternative:connected     { slot, name, path }
 *   alternative:disconnected  { slot, name, path }
 *   alternative:message       { slot, name, data }   data = fields minus `type`, plus `controller` (the name)
 *   alternative:raw           { path, line }         every line, for the debug page
 *   alternative:sent          { path, line }         every line written by alternative:send (and the baud answer), for the debug page
 * IPC (renderer -> main):
 *   alternative:list          invoke -> [{ path, state, slot, name, baudRate, ...usb ids }]
 *   alternative:send          { slot, name, data }   written to the board in `slot` (only if it is still
 *                                                     called `name`) as `type:command__<data fields>`
 *                                                     (see utils/formatMessage)
 */
class AlternativeControllerManager {
    constructor(options = {}) {
        // Props
        this._watcher = options.usbWatcher;
        this._windowManager = options.windowManager;
        // Null when the launcher runs without the main board (dev machine).
        this._controllerManager = options.controllerManager || null;
        this._window = this._windowManager.window;

        // Setup
        this._entries = new Map(); // path -> entry
        this._bindAll();
        this._setupEventListeners();
    }

    /**
     * Public
     */
    get controllers() {
        return Array.from(this._entries.values()).map(describe);
    }

    /**
     * Private
     */
    _bindAll() {
        this._addedHandler = this._addedHandler.bind(this);
        this._removedHandler = this._removedHandler.bind(this);
        this._listHandler = this._listHandler.bind(this);
        this._sendHandler = this._sendHandler.bind(this);
    }

    _setupEventListeners() {
        this._watcher.on('added', this._addedHandler);
        this._watcher.on('removed', this._removedHandler);
        ipcMain.handle('alternative:list', this._listHandler);
        ipcMain.on('alternative:send', this._sendHandler);
    }

    _send(channel, payload) {
        if (this._window.isDestroyed()) return;
        this._window.webContents.send(channel, payload);
    }

    _freeSlot() {
        const used = new Set(Array.from(this._entries.values()).map((entry) => entry.slot));
        let slot = FIRST_SLOT;
        while (used.has(slot)) slot++;
        return slot;
    }

    _open(descriptor) {
        const entry = {
            descriptor,
            path: descriptor.path,
            state: STATE_HANDSHAKING,
            slot: null,
            name: null,
            baudRate: BAUD_RATE,
            port: null,
            parser: null,
            timeout: null,
        };
        this._entries.set(entry.path, entry);

        console.log(`🔌 Alternative controller candidate on ${entry.path}, waiting for ready...`);

        const port = new SerialPort({ path: entry.path, baudRate: BAUD_RATE, autoOpen: false });
        const parser = port.pipe(new ReadlineParser({ delimiter: '\r\n' }));
        entry.port = port;
        entry.parser = parser;

        parser.on('data', (line) => this._lineHandler(entry, line));
        port.on('close', () => this._closeHandler(entry));
        port.on('error', (error) => this._errorHandler(entry, error));

        port.open((error) => {
            if (error) return this._errorHandler(entry, error);
            port.write(PING);
            entry.timeout = setTimeout(() => this._handshakeTimeoutHandler(entry), HANDSHAKE_TIMEOUT);
        });
    }

    _switchBaudRate(entry, baudRate) {
        clearTimeout(entry.timeout);
        entry.state = STATE_SWITCHING;
        console.log(`⏩ ${entry.path} asks for ${baudRate} baud, switching...`);

        const port = entry.port;
        const line = `type:baud__rate:${baudRate}`;
        port.write(`${line}\r\n`);
        this._send('alternative:sent', { path: entry.path, line });
        // Wait for the answer to leave at the old speed before changing ours.
        port.drain((drainError) => {
            if (drainError) return this._errorHandler(entry, drainError);
            if (entry.port !== port || entry.state !== STATE_SWITCHING) return;
            port.update({ baudRate }, (updateError) => {
                if (updateError) return this._errorHandler(entry, updateError);
                entry.baudRate = baudRate;
                // The board announces itself after switching; the ping covers
                // the case where that line went out before our side switched.
                port.write(PING);
            });
        });

        entry.timeout = setTimeout(() => this._handshakeTimeoutHandler(entry), HANDSHAKE_TIMEOUT);
    }

    _accept(entry, data) {
        clearTimeout(entry.timeout);
        entry.timeout = null;
        entry.state = STATE_CONNECTED;
        entry.slot = this._freeSlot();
        entry.name = data.controller || entry.descriptor.manufacturer || 'unknown';

        console.log(`✅ Alternative controller "${entry.name}" connected on ${entry.path} as slot ${entry.slot} (${entry.baudRate} baud)`);
        this._send('alternative:connected', describe(entry));
    }

    _reject(entry, reason) {
        clearTimeout(entry.timeout);
        entry.timeout = null;
        entry.state = STATE_REJECTED;
        console.log(`⏭ ${entry.path} ignored: ${reason}`);
        // Kept in the map, marked rejected, so it is not reopened until unplugged.
        this._closePort(entry);
    }

    _closePort(entry) {
        const port = entry.port;
        if (!port) return;
        entry.port = null;
        if (port.isOpen) port.close();
    }

    _teardown(entry) {
        // Re-entrant: closing the port fires `close`, which lands here again.
        if (this._entries.get(entry.path) !== entry) return;
        this._entries.delete(entry.path);

        clearTimeout(entry.timeout);
        entry.timeout = null;
        const wasConnected = entry.state === STATE_CONNECTED;
        entry.state = STATE_CLOSED;
        this._closePort(entry);

        if (wasConnected) {
            console.log(`🔌 Alternative controller "${entry.name}" (slot ${entry.slot}) disconnected`);
            this._send('alternative:disconnected', describe(entry));
        }
    }

    /**
     * Handlers
     */
    _addedHandler(descriptor) {
        if (this._entries.has(descriptor.path)) return;
        this._open(descriptor);
    }

    _removedHandler(descriptor) {
        const entry = this._entries.get(descriptor.path);
        if (entry) this._teardown(entry);
    }

    _lineHandler(entry, line) {
        this._send('alternative:raw', { path: entry.path, line });

        const data = parseMessage(line);

        if (entry.state === STATE_HANDSHAKING) {
            if (data.type !== 'ready') return;
            const baudRate = Number(data.baud);
            if (data.baud !== undefined && baudRate !== entry.baudRate) {
                if (ALLOWED_BAUD_RATES.includes(baudRate)) return this._switchBaudRate(entry, baudRate);
                console.warn(`${entry.path} asked for unsupported baud rate "${data.baud}", staying at ${entry.baudRate}`);
            }
            this._accept(entry, data);
            return;
        }

        // Any ready at the new speed confirms the switch (its baud field is ignored).
        if (entry.state === STATE_SWITCHING) {
            if (data.type === 'ready') this._accept(entry, data);
            return;
        }

        if (entry.state !== STATE_CONNECTED) return;
        if (data.type !== 'alternative') return;

        // Input on any controller keeps the machine awake.
        if (this._controllerManager) this._controllerManager.poke();

        // The board's fields, plus its name so a game can tell controllers
        // apart from the data alone (the launcher's value wins over the board's).
        const { type, ...fields } = data;
        const payload = { ...fields, controller: entry.name };
        this._send('alternative:message', { slot: entry.slot, name: entry.name, data: payload });
    }

    _handshakeTimeoutHandler(entry) {
        if (entry.state === STATE_HANDSHAKING) return this._reject(entry, 'no ready message');
        if (entry.state === STATE_SWITCHING) return this._reject(entry, `no ready message at ${entry.baudRate} baud`);
    }

    _closeHandler(entry) {
        // Fires on our own close and when the cable is pulled (`disconnected`).
        // A rejected entry stays listed so the path is not retried.
        if (entry.state === STATE_REJECTED) {
            entry.port = null;
            return;
        }
        this._teardown(entry);
    }

    _errorHandler(entry, error) {
        console.error(`Alternative controller error on ${entry.path}`, error.message);
        if (entry.state === STATE_HANDSHAKING || entry.state === STATE_SWITCHING) return this._reject(entry, error.message);
        this._teardown(entry);
    }

    _listHandler() {
        return this.controllers;
    }

    // From a game (axis-api AlternativeController.send): one board, picked by
    // its slot. The name must match too, so a command aimed at a board that
    // was unplugged is not delivered to another one that took its slot. Fire
    // and forget: a board that is not connected simply misses the command.
    _sendHandler(event, { slot, name, data } = {}) {
        const entry = Array.from(this._entries.values()).find((item) => item.state === STATE_CONNECTED && item.slot === slot);
        if (!entry || entry.name !== name || !entry.port || !entry.port.isOpen) return;

        const { line, dropped } = formatMessage('command', data);
        if (dropped.length) console.warn(`alternative:send to "${name}" (slot ${slot}): dropped invalid fields ${dropped.join(', ')}`);

        entry.port.write(line, (error) => {
            if (error) console.error(`Alternative controller write failed on ${entry.path}`, error.message);
        });
        this._send('alternative:sent', { path: entry.path, line: line.trimEnd() });
    }
}

function describe(entry) {
    const { vendorId, productId, serialNumber, manufacturer } = entry.descriptor;
    return {
        path: entry.path,
        state: entry.state,
        slot: entry.slot,
        name: entry.name,
        baudRate: entry.baudRate,
        vendorId,
        productId,
        serialNumber,
        manufacturer,
    };
}

module.exports = AlternativeControllerManager;
