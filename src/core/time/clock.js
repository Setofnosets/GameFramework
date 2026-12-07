/**
 * Deterministic 4-format clock/calendar engine (12h/24h x Day N / DD/MM/YYYY).
 * Pure JS — zero DOM/SillyTavern dependencies.
 */

export const TIME_FORMATS = [
    { id: 'day_12h', label: 'Day N, 12h (e.g. Day 1, 08:30 AM)' },
    { id: 'day_24h', label: 'Day N, 24h (e.g. Day 1, 08:30)' },
    { id: 'date_12h', label: 'DD/MM/YYYY, 12h (e.g. 14/05/2026, 08:30 AM)' },
    { id: 'date_24h', label: 'DD/MM/YYYY, 24h (e.g. 14/05/2026, 08:30)' },
];

function pad2(n) {
    return String(Math.floor(Math.abs(n))).padStart(2, '0');
}

function toTotalMinutesFromDate(day, month, year, hour, minute) {
    const ms = Date.UTC(year, month - 1, day, hour, minute, 0, 0);
    return Math.floor(ms / 60000);
}

/**
 * Parses a time string in any of the 4 supported formats.
 * @returns {{ kind: 'day'|'date', day?: number, date?: { d: number, m: number, y: number }, hour: number, minute: number, totalMinutes: number } | null}
 */
export function parseTime(str) {
    const s = String(str || '').trim();
    if (!s) return null;

    // 1. Day N, HH:MM [AM|PM]
    const dayMatch = s.match(/day\s+(\d+)\s*[, -]*\s*(\d{1,2}):(\d{2})(?:\s*(AM|PM))?/i);
    if (dayMatch) {
        const day = Number(dayMatch[1]);
        let hour = Number(dayMatch[2]);
        const minute = Number(dayMatch[3]);
        const meridiem = dayMatch[4]?.toUpperCase();
        if (meridiem === 'PM' && hour < 12) hour += 12;
        if (meridiem === 'AM' && hour === 12) hour = 0;
        if (hour < 0 || hour > 23 || minute < 0 || minute > 59 || day < 1) return null;
        return {
            kind: 'day',
            day,
            hour,
            minute,
            totalMinutes: (day - 1) * 1440 + hour * 60 + minute,
        };
    }

    // 2. DD/MM/YYYY, HH:MM [AM|PM]
    const dateMatch = s.match(/(\d{1,2})\/(\d{1,2})\/(\d{2,4})\s*[, -]*\s*(\d{1,2}):(\d{2})(?:\s*(AM|PM))?/i);
    if (dateMatch) {
        const d = Number(dateMatch[1]);
        const m = Number(dateMatch[2]);
        const y = Number(dateMatch[3]);
        let hour = Number(dateMatch[4]);
        const minute = Number(dateMatch[5]);
        const meridiem = dateMatch[6]?.toUpperCase();
        if (meridiem === 'PM' && hour < 12) hour += 12;
        if (meridiem === 'AM' && hour === 12) hour = 0;
        if (hour < 0 || hour > 23 || minute < 0 || minute > 59 || m < 1 || m > 12 || d < 1 || d > 31) return null;
        return {
            kind: 'date',
            date: { d, m, y },
            hour,
            minute,
            totalMinutes: toTotalMinutesFromDate(d, m, y, hour, minute),
        };
    }

    return null;
}

export function formatTime(parsed, format = 'day_12h') {
    if (!parsed) return '';
    const is12h = format.endsWith('12h');
    let timePart;
    if (is12h) {
        const mer = parsed.hour >= 12 ? 'PM' : 'AM';
        const h12 = parsed.hour % 12 === 0 ? 12 : parsed.hour % 12;
        timePart = `${pad2(h12)}:${pad2(parsed.minute)} ${mer}`;
    } else {
        timePart = `${pad2(parsed.hour)}:${pad2(parsed.minute)}`;
    }

    if (parsed.kind === 'date' && parsed.date) {
        return `${pad2(parsed.date.d)}/${pad2(parsed.date.m)}/${parsed.date.y}, ${timePart}`;
    }
    return `Day ${parsed.day || 1}, ${timePart}`;
}

/**
 * Returns elapsed hours between two time strings (positive if `toStr` is later).
 */
export function diffTimeHours(fromStr, toStr) {
    const a = parseTime(fromStr);
    const b = parseTime(toStr);
    if (!a || !b || a.kind !== b.kind) return null;
    return (b.totalMinutes - a.totalMinutes) / 60;
}

/**
 * Advances a time string by `deltaMinutes` and formats it in `format`.
 */
export function advanceTime(str, deltaMinutes, format = 'day_12h') {
    const p = parseTime(str);
    if (!p) return str;
    const nextTotal = p.totalMinutes + Math.round(deltaMinutes);
    if (p.kind === 'day') {
        const clamped = Math.max(0, nextTotal);
        const day = Math.floor(clamped / 1440) + 1;
        const rem = clamped % 1440;
        return formatTime({ kind: 'day', day, hour: Math.floor(rem / 60), minute: rem % 60, totalMinutes: clamped }, format);
    }
    const dt = new Date(nextTotal * 60000);
    return formatTime({
        kind: 'date',
        date: { d: dt.getUTCDate(), m: dt.getUTCMonth() + 1, y: dt.getUTCFullYear() },
        hour: dt.getUTCHours(),
        minute: dt.getUTCMinutes(),
        totalMinutes: nextTotal,
    }, format);
}
