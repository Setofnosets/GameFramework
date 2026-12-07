/**
 * Shared Rich Hover (Desktop) & Tap (Mobile/Touch) Popover System.
 * Renders a viewport-clamped singleton `#gf-rich-popover` (z-index: 9950)
 * for any element carrying `data-gf-tip` JSON payload.
 */

const POPOVER_ID = 'gf-rich-popover';
let initialized = false;
let pinnedEl = null;
let currentEl = null;

function esc(s) {
    return String(s ?? '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;');
}

/**
 * Encodes a tooltip payload into a safe `data-gf-tip="..."` HTML attribute string.
 * @param {{ title?: string, badge?: string, description?: string, effect?: string, meta?: string }} data
 */
export function tipAttr(data) {
    if (!data || (!data.title && !data.description && !data.effect)) return '';
    const payload = {
        t: String(data.title || '').trim(),
        b: String(data.badge || '').trim(),
        d: String(data.description || '').trim(),
        e: String(data.effect || '').trim(),
        m: String(data.meta || '').trim(),
    };
    const json = JSON.stringify(payload);
    return `data-gf-tip="${esc(json)}"`;
}

function getOrCreatePopover() {
    let el = document.getElementById(POPOVER_ID);
    if (!el) {
        el = document.createElement('div');
        el.id = POPOVER_ID;
        el.className = 'gf-rich-popover';
        el.setAttribute('role', 'tooltip');
        el.style.display = 'none';
        document.body.appendChild(el);
    }
    return el;
}

function parseTip(target) {
    const raw = target?.getAttribute?.('data-gf-tip');
    if (!raw) return null;
    try {
        const obj = JSON.parse(raw);
        return {
            title: obj.t || obj.title || '',
            badge: obj.b || obj.badge || '',
            description: obj.d || obj.description || '',
            effect: obj.e || obj.effect || '',
            meta: obj.m || obj.meta || '',
        };
    } catch {
        return { title: raw, badge: '', description: '', effect: '', meta: '' };
    }
}

function positionPopover(pop, anchor) {
    const rect = anchor.getBoundingClientRect();
    const pad = 10;
    const vw = window.innerWidth;
    const vh = window.innerHeight;

    pop.style.left = '0px';
    pop.style.top = '0px';
    pop.style.display = 'block';

    const pw = pop.offsetWidth || 260;
    const ph = pop.offsetHeight || 100;

    let left = rect.left + (rect.width / 2) - (pw / 2);
    left = Math.max(pad, Math.min(vw - pw - pad, left));

    let top = rect.bottom + 8;
    if (top + ph > vh - pad) {
        top = rect.top - ph - 8;
    }
    top = Math.max(pad, Math.min(vh - ph - pad, top));

    pop.style.left = `${Math.round(left)}px`;
    pop.style.top = `${Math.round(top)}px`;
}

export function showRichTooltip(anchor) {
    const data = parseTip(anchor);
    if (!data) return;
    const pop = getOrCreatePopover();
    pop.innerHTML = `
        <div class="gf-tip-head">
            <span class="gf-tip-title">${esc(data.title)}</span>
            ${data.badge ? `<span class="gf-badge">${esc(data.badge)}</span>` : ''}
        </div>
        ${data.description ? `<div class="gf-tip-desc">${esc(data.description)}</div>` : ''}
        ${data.effect ? `<div class="gf-tip-effect"><strong>Effect:</strong> ${esc(data.effect)}</div>` : ''}
        ${data.meta ? `<div class="gf-tip-meta">${esc(data.meta)}</div>` : ''}
    `;
    currentEl = anchor;
    positionPopover(pop, anchor);
}

export function hideRichTooltip() {
    const pop = document.getElementById(POPOVER_ID);
    if (pop) pop.style.display = 'none';
    pinnedEl = null;
    currentEl = null;
}

export function initRichTooltips() {
    if (initialized || typeof document === 'undefined') return;
    initialized = true;

    // Desktop hover
    document.addEventListener('mouseover', (ev) => {
        if (pinnedEl) return;
        const target = ev.target?.closest?.('[data-gf-tip]');
        if (target && target !== currentEl) {
            showRichTooltip(target);
        }
    });

    document.addEventListener('mouseout', (ev) => {
        if (pinnedEl) return;
        if (!currentEl) return;
        const related = ev.relatedTarget?.closest?.('[data-gf-tip]');
        if (!related || related !== currentEl) {
            const pop = document.getElementById(POPOVER_ID);
            if (pop) pop.style.display = 'none';
            currentEl = null;
        }
    });

    // Mobile tap & desktop click-to-pin toggle
    document.addEventListener('click', (ev) => {
        const pop = document.getElementById(POPOVER_ID);
        if (pop && pop.contains(ev.target)) return;

        const target = ev.target?.closest?.('[data-gf-tip]');
        if (target) {
            // If it's a button with its own action, still show/toggle tooltip only if not pinned or on touch
            if (pinnedEl === target) {
                hideRichTooltip();
            } else {
                pinnedEl = target;
                showRichTooltip(target);
            }
            return;
        }
        if (pinnedEl || currentEl) {
            hideRichTooltip();
        }
    });

    document.addEventListener('keydown', (ev) => {
        if (ev.key === 'Escape') hideRichTooltip();
    });

    window.addEventListener('scroll', () => {
        if (currentEl) {
            const pop = document.getElementById(POPOVER_ID);
            if (pop && pop.style.display !== 'none') positionPopover(pop, currentEl);
        }
    }, true);
}
