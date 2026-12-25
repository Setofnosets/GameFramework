/**
 * In-app replacements for window.confirm / window.prompt / window.alert.
 *
 * Same questions, same outcomes, but themed, readable on phones, and non-blocking (they return
 * Promises). Escape and the ✕ count as Cancel (src/ui/modal-keys.js presses the `.gf-close`).
 */

function esc(s) {
    return String(s ?? '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;');
}

function openDialog({ title, message, input = null, buttons }) {
    return new Promise((resolve) => {
        const backdrop = document.createElement('div');
        backdrop.className = 'gf-modal-backdrop gf-dialog-backdrop';
        backdrop.setAttribute('role', 'presentation');
        backdrop.innerHTML = `
            <div class="gf-modal gf-modal-sm gf-dialog" role="dialog" aria-modal="true" aria-labelledby="gf-dialog-title">
                <div class="gf-modal-header">
                    <strong id="gf-dialog-title">${esc(title)}</strong>
                    <button type="button" class="gf-icon-btn gf-close" aria-label="Close"><i class="fa-solid fa-xmark"></i></button>
                </div>
                <div class="gf-modal-body gf-dialog-body">
                    ${message ? `<div class="gf-dialog-msg">${esc(message)}</div>` : ''}
                    ${input ? `<input type="text" class="gf-input gf-dialog-input" value="${esc(input.value || '')}" placeholder="${esc(input.placeholder || '')}" />` : ''}
                </div>
                <div class="gf-modal-footer">
                    ${buttons.map((b, i) => `<button type="button" class="gf-btn ${b.className || ''}" data-i="${i}">${esc(b.label)}</button>`).join('')}
                </div>
            </div>
        `;

        const previousFocus = document.activeElement;
        let settled = false;
        const finish = (value) => {
            if (settled) return;
            settled = true;
            backdrop.remove();
            if (previousFocus && previousFocus.isConnected && typeof previousFocus.focus === 'function') {
                previousFocus.focus({ preventScroll: true });
            }
            resolve(value);
        };

        const inputEl = backdrop.querySelector('.gf-dialog-input');
        const valueOf = (b) => (typeof b.value === 'function' ? b.value(inputEl) : b.value);

        backdrop.querySelector('.gf-close').addEventListener('click', () => finish(buttons.find(b => b.cancel) ? valueOf(buttons.find(b => b.cancel)) : undefined));
        backdrop.addEventListener('click', (e) => {
            e.stopPropagation();
            if (e.target === backdrop) backdrop.querySelector('.gf-close').click();
        });
        backdrop.querySelectorAll('.gf-modal-footer .gf-btn').forEach(btn => {
            btn.addEventListener('click', () => finish(valueOf(buttons[Number(btn.dataset.i)])));
        });
        inputEl?.addEventListener('keydown', (e) => {
            if (e.key === 'Enter' && !e.isComposing) {
                e.preventDefault();
                const primary = buttons.find(b => b.primary);
                if (primary) finish(valueOf(primary));
            }
        });

        document.body.appendChild(backdrop);
        if (inputEl) {
            inputEl.focus();
            inputEl.select();
        } else {
            const primaryIdx = buttons.findIndex(b => b.primary);
            backdrop.querySelector(`.gf-modal-footer .gf-btn[data-i="${primaryIdx >= 0 ? primaryIdx : 0}"]`)?.focus();
        }
    });
}

/** Resolves true on confirm, false on cancel / ✕ / Escape. */
export function confirmDialog(message, { title = 'Please confirm', confirmLabel = 'Continue', cancelLabel = 'Cancel', danger = false } = {}) {
    return openDialog({
        title,
        message,
        buttons: [
            { label: cancelLabel, value: false, cancel: true },
            { label: confirmLabel, value: true, primary: true, className: danger ? 'gf-btn-danger' : 'gf-btn-primary' },
        ],
    });
}

/** Offers several answers. Resolves the picked button's `value`, or undefined on ✕ / Escape. */
export function choiceDialog(message, { title, buttons }) {
    return openDialog({ title, message, buttons });
}

/** Resolves the entered text (possibly empty) on OK, or null on cancel / ✕ / Escape — like window.prompt. */
export function promptDialog(message, defaultValue = '', { title = 'GameFramework', confirmLabel = 'OK', cancelLabel = 'Cancel', placeholder = '' } = {}) {
    return openDialog({
        title,
        message,
        input: { value: defaultValue, placeholder },
        buttons: [
            { label: cancelLabel, value: null, cancel: true },
            { label: confirmLabel, value: (el) => el?.value ?? '', primary: true, className: 'gf-btn-primary' },
        ],
    });
}

/** Shows a message with a single OK button. Resolves when dismissed. */
export function alertDialog(message, { title = 'GameFramework', okLabel = 'OK' } = {}) {
    return openDialog({
        title,
        message,
        buttons: [{ label: okLabel, value: undefined, primary: true, cancel: true, className: 'gf-btn-primary' }],
    });
}
