/**
 * HTML rendering for custom / dynamic tracker fields.
 * Each field is drawn in its `display` style (bar, orbs, slots, pill, colored, pills, plain)
 * with its `color`. Pure string builders, so they are safe to unit-test without a DOM.
 */

import { TRACKER_DISPLAY_STYLES } from '../modules/custom-trackers.js';

const PALETTE = {
    accent: 'var(--gf-accent)',
    red: '#f87171',
    orange: '#fb923c',
    amber: '#fbbf24',
    green: '#34d399',
    teal: '#2dd4bf',
    blue: '#60a5fa',
    purple: '#a78bfa',
    pink: '#f472b6',
    gray: '#9aa4b8',
};

/** Orbs and slots are only drawn for small ranges; anything larger falls back to a bar or pill. */
export const MAX_UNITS = 20;

function esc(s) {
    return String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

/**
 * CSS color for a field. "heat" goes green → red as `ratio` rises, "vital" goes red → green.
 * `ratio` is 0..1 (ignored by fixed colors).
 */
export function trackerColor(color, ratio = 0) {
    const r = Math.min(1, Math.max(0, Number(ratio) || 0));
    if (color === 'heat') return `hsl(${Math.round(120 * (1 - r))}, 70%, 55%)`;
    if (color === 'vital') return `hsl(${Math.round(120 * r)}, 70%, 55%)`;
    return PALETTE[color] || PALETTE.accent;
}

export function fieldDisplay(field = {}) {
    const styles = TRACKER_DISPLAY_STYLES[field.type] || ['plain'];
    return styles.includes(field.display) ? field.display : styles[0];
}

function units(filled, total, kind, col) {
    const cls = kind === 'orbs' ? 'gf-ct-orb' : 'gf-ct-slot';
    let html = '';
    for (let i = 0; i < total; i++) html += `<span class="${cls}${i < filled ? ' gf-ct-on' : ''}"></span>`;
    return `<span class="gf-ct-units gf-ct-${kind}" style="--gf-ct-c:${col}">${html}</span>`;
}

function row(label, inner, extraCls = '') {
    return `<div class="gf-ct-row${extraCls}"><span class="gf-ct-label">${esc(label)}</span>${inner}</div>`;
}

/** HTML for one field and its current value. */
export function renderTrackerField(field = {}, value) {
    const label = field.label || field.id || '';
    const display = fieldDisplay(field);

    if (field.type === 'meter' || field.type === 'number') {
        const num = Number(value ?? field.defaultValue ?? 0) || 0;
        const isMeter = field.type === 'meter';
        const min = isMeter ? Number(field.min ?? 0) : 0;
        const max = isMeter ? Number(field.max ?? 100) : null;
        const ratio = isMeter && max > min ? (num - min) / (max - min) : 0;
        const col = trackerColor(field.color, ratio);
        const text = isMeter ? `${num}/${max}` : String(num);

        if (display === 'orbs' || display === 'slots') {
            const total = isMeter ? max - min : num;
            if (total > 0 && total <= MAX_UNITS) {
                const filled = isMeter ? num - min : num;
                return row(label, `${units(filled, total, display, col)}<span class="gf-ct-num">${esc(text)}</span>`);
            }
            if (!isMeter && total <= 0) return row(label, `<span class="gf-ct-num">${esc(text)}</span>`);
            // Too many units to draw: meters fall back to a bar, numbers to a pill.
            if (!isMeter) return row(label, `<span class="gf-ct-pill" style="--gf-ct-c:${col}">${esc(text)}</span>`);
        }
        if (display === 'pill') return row(label, `<span class="gf-ct-pill" style="--gf-ct-c:${col}">${esc(text)}</span>`);
        if (display === 'colored') return row(label, `<span class="gf-ct-colored" style="--gf-ct-c:${col}">${esc(text)}</span>`);
        if (display === 'plain' || !isMeter) return row(label, `<span class="gf-ct-num">${esc(text)}</span>`);
        const pct = Math.round(Math.min(1, Math.max(0, ratio)) * 100);
        return `<div class="gf-meter"><div class="gf-meter-label"><span>${esc(label)}</span><span>${esc(text)}</span></div><div class="gf-meter-track"><div class="gf-meter-fill" style="width:${pct}%;background:${col}"></div></div></div>`;
    }

    const col = trackerColor(field.color);

    if (field.type === 'checklist') {
        const items = Array.isArray(value) ? value : [];
        if (!items.length) return row(label, '<span class="gf-muted-sm">—</span>');
        if (display === 'pills') {
            return row(label, `<span class="gf-ct-pills">${items.map(i => `<span class="gf-ct-pill${i.done ? ' gf-ct-done' : ' gf-ct-open'}" style="--gf-ct-c:${col}">${i.done ? '✓ ' : ''}${esc(i.label)}</span>`).join('')}</span>`, ' gf-ct-row-wrap');
        }
        return `<div class="gf-muted-sm"><strong>${esc(label)}:</strong> ${items.map(i => `${i.done ? '☑' : '☐'} ${esc(i.label)}`).join(' · ')}</div>`;
    }

    if (field.type === 'list') {
        const items = Array.isArray(value) ? value : (value ? [String(value)] : []);
        if (display === 'pills') {
            const inner = items.length
                ? `<span class="gf-ct-pills">${items.map(i => `<span class="gf-ct-pill" style="--gf-ct-c:${col}">${esc(i)}</span>`).join('')}</span>`
                : '<span class="gf-muted-sm">—</span>';
            return row(label, inner, ' gf-ct-row-wrap');
        }
        return row(label, `<span>${esc(items.join(', ') || '—')}</span>`);
    }

    const text = String(value ?? '').trim();
    if (!text) return row(label, '<span class="gf-muted-sm">—</span>');
    if (display === 'pill') return row(label, `<span class="gf-ct-pill" style="--gf-ct-c:${col}">${esc(text)}</span>`);
    if (display === 'colored') return row(label, `<span class="gf-ct-colored" style="--gf-ct-c:${col}">${esc(text)}</span>`);
    return row(label, `<span>${esc(text)}</span>`);
}

/** HTML for all fields of a tracker (text-kind trackers render their note). */
export function renderTrackerBody(schema = {}, value) {
    if (schema.kind === 'text') return `<div class="gf-muted-sm">${esc(value || '—')}</div>`;
    const obj = (value && typeof value === 'object') ? value : {};
    return (schema.fields || []).map(f => renderTrackerField(f, obj[f.id])).join('');
}
