/**
 * Builds one line of the board protocol, the inverse of parseMessage.
 *
 *   formatMessage('command', { message: 'hello world', count: 3 })
 *   -> 'type:command__message:hello world__count:3\r\n'
 *
 * Fields come from pages (games), so anything that would break the line format
 * is dropped instead of written: keys must be non-empty, free of `:`, `__`
 * and line breaks and not start or end with `_`; values free of `__` and line
 * breaks and not end with `_` (it would merge into the next `__`). A `:` in a
 * value is fine, parseMessage splits on the first one. `type` is reserved. Values may
 * be strings, finite numbers or booleans. Returns the line and the dropped keys.
 */
const KEY = /^(?!_)(?!.*__)(?!.*_$)[^:\r\n]+$/;
const VALUE = /^(?!.*__)(?!.*_$)[^\r\n]*$/;

module.exports = function formatMessage(type, fields = {}) {
    const parts = [`type:${type}`];
    const dropped = [];

    Object.keys(fields || {}).forEach((key) => {
        const raw = fields[key];
        const isValidType = typeof raw === 'string' || typeof raw === 'boolean' || (typeof raw === 'number' && Number.isFinite(raw));
        const value = isValidType ? String(raw) : null;

        if (key === 'type' || !KEY.test(key) || value === null || !VALUE.test(value)) {
            dropped.push(key);
            return;
        }
        parts.push(`${key}:${value}`);
    });

    return { line: `${parts.join('__')}\r\n`, dropped };
};
