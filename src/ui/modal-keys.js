/**
 * Keyboard support shared by every GameFramework dialog.
 *
 * Escape closes the topmost open dialog by pressing that dialog's own close button, so each dialog's
 * existing close logic (cleanup, hide vs. remove) runs exactly as it does for a click. Dialogs without
 * a close button (e.g. the combat board) are left alone. When focus is in a text field, the first
 * Escape only leaves the field, so a stray key press never throws away typing.
 */

const DIALOG_SELECTOR = '.gf-modal-backdrop, .gf-modal-overlay';
const TEXT_INPUT_TYPES = new Set(['text', 'search', 'number', 'email', 'url', 'tel', 'password', '']);

// The dialog-level close buttons in use. Kept explicit on purpose: other "*-close" buttons inside
// dialogs do real work (e.g. closing an ambition hook) and must never be pressed by Escape.
const CLOSE_CLASSES = new Set([
    'gf-close', 'gf-modal-close', 'gf-codex-close', 'gf-alloc-close', 'gf-rb-close', 'gf-st-close', 'gf-se-close',
]);

let initialized = false;

function isShown(el) {
    if (!el || !el.isConnected) return false;
    if (getComputedStyle(el).display === 'none') return false;
    return el.getClientRects().length > 0;
}

function topmostDialog() {
    const open = [...document.querySelectorAll(DIALOG_SELECTOR)].filter(isShown);
    if (!open.length) return null;
    let best = open[0];
    let bestZ = Number.parseInt(getComputedStyle(best).zIndex, 10) || 0;
    for (const el of open.slice(1)) {
        const z = Number.parseInt(getComputedStyle(el).zIndex, 10) || 0;
        // Later in the DOM wins ties: it was opened on top.
        if (z >= bestZ) { best = el; bestZ = z; }
    }
    return best;
}

function findCloseButton(dialog) {
    const buttons = [...dialog.querySelectorAll('button')].filter(b => !b.disabled && isShown(b));
    const closes = buttons.filter(b => [...b.classList].some(c => CLOSE_CLASSES.has(c)));
    // Prefer the close button in the dialog's own header (the ✕), not one inside a nested panel.
    const inHeader = closes.find(b => b.closest('.gf-modal-header, .gf-modal-dialog > :first-child'));
    return inHeader || closes[0] || null;
}

function isTextField(el) {
    if (!el) return false;
    if (el.tagName === 'TEXTAREA' || el.isContentEditable) return true;
    if (el.tagName === 'INPUT') return TEXT_INPUT_TYPES.has((el.getAttribute('type') || '').toLowerCase());
    return false;
}

export function initModalKeys() {
    if (initialized || typeof window === 'undefined') return;
    initialized = true;

    window.addEventListener('keydown', (e) => {
        if (e.key !== 'Escape' || e.defaultPrevented || e.isComposing) return;
        // The rich tooltip handles its own Escape; let it close first.
        if (document.querySelector('.gf-rich-popover') && isShown(document.querySelector('.gf-rich-popover'))) return;

        const dialog = topmostDialog();
        if (!dialog) return;

        const active = document.activeElement;
        if (dialog.contains(active) && isTextField(active)) {
            active.blur();
            e.preventDefault();
            e.stopPropagation();
            return;
        }

        const closeBtn = findCloseButton(dialog);
        if (!closeBtn) return;
        e.preventDefault();
        e.stopPropagation();
        closeBtn.click();
    }, true);
}
