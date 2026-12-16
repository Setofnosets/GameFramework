/**
 * Edge fades for horizontally scrolling strips (HUD tabs, settings nav on phones, Scene Cast bar),
 * so it's visible that more items are off to the side. Purely visual: toggles two classes that the
 * stylesheet turns into a mask on the strip's edges.
 */

const tracked = new WeakSet();

function update(el) {
    const max = el.scrollWidth - el.clientWidth;
    el.classList.toggle('gf-fade-start', el.scrollLeft > 2);
    el.classList.toggle('gf-fade-end', max > 2 && el.scrollLeft < max - 2);
}

/**
 * Starts tracking `el` (idempotent) and refreshes its fade state now. Pass `observe: true` for
 * long-lived strips whose width can change (e.g. a resizable panel); re-rendered strips don't need it.
 */
export function attachScrollFade(el, { observe = false } = {}) {
    if (!el) return;
    if (!tracked.has(el)) {
        tracked.add(el);
        el.classList.add('gf-scroll-fade');
        el.addEventListener('scroll', () => update(el), { passive: true });
        if (observe && typeof ResizeObserver !== 'undefined') new ResizeObserver(() => update(el)).observe(el);
    }
    update(el);
}

/** Scrolls `child` into view inside its horizontal strip without moving the page. */
export function revealInStrip(strip, child) {
    if (!strip || !child) return;
    const s = strip.getBoundingClientRect();
    const c = child.getBoundingClientRect();
    if (c.left < s.left + 16) strip.scrollLeft -= (s.left + 16 - c.left);
    else if (c.right > s.right - 16) strip.scrollLeft += (c.right - (s.right - 16));
    update(strip);
}
