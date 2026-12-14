/**
 * Tracker blocks returned by a script's renderMemo hook, written in Combat-Multihog's line markup:
 *   ((BAR)) Trust: 35/100 || ((BARRED)) Fatigue: 12/100     side-by-side meters
 *   Flags: ((PILLS)) a, b                                   chips
 *   ((NPC)) Mira (holstaur | task: dairy)                   entity heading
 *   ((DANGER)) text                                         toned line
 * Pure JS — zero DOM/SillyTavern dependencies.
 */

const MARKER = /\(\(([A-Z_]+)\)\)\s*/g;
const BAR_COLORS = { BAR: '', BARGREEN: 'green', BARRED: 'red', BARBLUE: 'blue', BARPURPLE: 'purple', BARORANGE: 'orange' };

/** The block as the narrator should read it: same facts, no display markers. */
export function memoToPlainText(body) {
    return String(body || '').replace(MARKER, '').replace(/ \|\| /g, ' | ').trim();
}

function parseSegment(raw) {
    const markers = [...raw.matchAll(MARKER)].map(m => m[1]);
    const text = raw.replace(MARKER, '').trim();
    if (!text) return null;

    const barMarker = markers.find(m => m in BAR_COLORS);
    const bar = barMarker && text.match(/^(.*?):?\s*(-?\d+(?:\.\d+)?)\s*\/\s*(\d+(?:\.\d+)?)/);
    if (bar) {
        return { type: 'meter', label: bar[1].trim(), value: Number(bar[2]), max: Number(bar[3]) || 100, color: BAR_COLORS[barMarker] };
    }
    if (markers.includes('NPC')) return { type: 'heading', text };

    const kv = text.match(/^([^:]{1,40}):\s+(.*)$/);
    if (markers.includes('PILLS')) {
        return { type: 'pills', label: kv ? kv[1] : '', items: (kv ? kv[2] : text).split(',').map(x => x.trim()).filter(Boolean) };
    }
    const tone = { DANGER: 'bad', WARNING: 'warn', SUCCESS: 'good' }[markers[0]] || '';
    return kv ? { type: 'kv', label: kv[1], text: kv[2], tone } : { type: 'text', text, tone };
}

/** Parses a tracker block into rows; segments joined with `||` share a row. */
export function parseMemoBlock(body) {
    return String(body || '').split('\n')
        .map(line => line.split('||').map(parseSegment).filter(Boolean))
        .filter(row => row.length);
}
