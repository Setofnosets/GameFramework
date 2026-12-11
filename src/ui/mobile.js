/**
 * Mobile layout support.
 *
 * SillyTavern switches to its mobile layout at <=1000px. In that layout `body` is `position: fixed`
 * while `html` carries `transform: translateZ(0)`, which makes `html` the containing block for every
 * `position: fixed` element — and `html` collapses to 0px tall. Anything anchored with `bottom:` or
 * `inset: 0` then lands above the viewport. We give `html` a real height (ST's own `--doc-height`,
 * which tracks the visible viewport including the on-screen keyboard) only while that host condition
 * holds, and publish a few CSS variables the stylesheet uses to fit panels between ST's top bar and
 * its send form.
 */

export const MOBILE_QUERY = '(max-width: 1000px)';

const listeners = new Set();
let mql = null;
let initialized = false;

export function isMobileLayout() {
    if (typeof window === 'undefined' || !window.matchMedia) return false;
    return window.matchMedia(MOBILE_QUERY).matches;
}

/** Subscribe to mobile/desktop layout flips. Returns an unsubscribe function. */
export function onMobileLayoutChange(cb) {
    listeners.add(cb);
    return () => listeners.delete(cb);
}

function syncHostMetrics() {
    const root = document.documentElement;
    const body = document.body;
    if (!root || !body) return;

    const mobile = isMobileLayout();
    body.classList.toggle('gf-mobile', mobile);

    // Only patch html height when ST's fixed-body layout is active.
    const hostFixed = getComputedStyle(body).position === 'fixed';
    root.classList.toggle('gf-host-fixed', hostFixed);

    const vh = window.innerHeight;
    const send = document.getElementById('send_form');
    const sendRect = send?.getBoundingClientRect();
    const sendH = sendRect && sendRect.height ? Math.max(0, Math.round(vh - sendRect.top)) : 0;
    const top = document.getElementById('top-settings-holder') || document.getElementById('top-bar');
    const topRect = top?.getBoundingClientRect();
    const topH = topRect && topRect.height ? Math.max(0, Math.round(topRect.bottom)) : 0;

    root.style.setProperty('--gf-send-h', `${sendH}px`);
    root.style.setProperty('--gf-top-h', `${topH}px`);
}

export function initMobileLayout() {
    if (initialized || typeof window === 'undefined') return;
    initialized = true;

    let raf = 0;
    const schedule = () => {
        cancelAnimationFrame(raf);
        raf = requestAnimationFrame(syncHostMetrics);
    };

    syncHostMetrics();
    window.addEventListener('resize', schedule);
    window.visualViewport?.addEventListener('resize', schedule);
    window.addEventListener('orientationchange', schedule);

    if (typeof ResizeObserver !== 'undefined') {
        const ro = new ResizeObserver(schedule);
        const send = document.getElementById('send_form');
        const top = document.getElementById('top-settings-holder');
        if (send) ro.observe(send);
        if (top) ro.observe(top);
    }

    mql = window.matchMedia?.(MOBILE_QUERY);
    mql?.addEventListener?.('change', () => {
        syncHostMetrics();
        const mobile = isMobileLayout();
        for (const cb of listeners) {
            try { cb(mobile); } catch (err) { console.warn('[GameFramework] mobile listener failed', err); }
        }
    });
}
