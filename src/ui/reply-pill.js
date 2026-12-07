/**
 * Opt-in compact per-reply State Diff / Undo Pill under assistant messages.
 * Displays Clerk changes for that swipe, 1-click Undo/Redo per entry,
 * and "Same person as..." newcomer merge picker when unannounced cast members appear.
 */

import { getContext } from '../host/st.js';

export function createReplyPillController(runtime) {
    function renderForIndex(msgIndex) {
        const cfg = runtime.getConfig();
        const mesEl = document.querySelector(`.mes[mesid="${msgIndex}"]`);
        if (!mesEl) return;

        const existing = mesEl.querySelector('.gf-reply-pill-wrap');
        if (existing) existing.remove();

        if (!cfg.enabled || cfg.ui?.showReplyPill === false) return;

        const chat = getContext()?.chat || [];
        const msg = chat[msgIndex];
        if (!msg || msg.is_user) return;

        const uid = msg.extra?.gf_uid;
        const swipe = typeof msg.swipe_id === 'number' ? msg.swipe_id : 0;
        const entries = uid ? runtime.store.getMessageEntries(uid, swipe) : [];
        if (!entries.length) return;

        const wrap = document.createElement('div');
        wrap.className = 'gf-reply-pill-wrap';

        const activeCount = entries.filter(e => !e.disabled).length;
        const summary = entries.find(e => e.summary)?.summary || `${activeCount} module(s) updated`;

        const pill = document.createElement('button');
        pill.type = 'button';
        pill.className = 'gf-reply-pill';
        pill.innerHTML = `<span class="gf-pill-dot"></span> State: ${summary} <span class="gf-pill-count">(${activeCount}/${entries.length})</span>`;

        const drawer = document.createElement('div');
        drawer.className = 'gf-reply-drawer';
        drawer.style.display = 'none';

        for (const e of entries) {
            const row = document.createElement('div');
            row.className = `gf-diff-row ${e.disabled ? 'gf-diff-disabled' : ''}`;
            row.innerHTML = `
                <span class="gf-diff-mod">${e.module}</span>
                <span class="gf-diff-sum">${e.summary || 'Delta applied'}</span>
                <button type="button" class="gf-btn-xs">${e.disabled ? 'Redo' : 'Undo'}</button>
            `;
            row.querySelector('button').addEventListener('click', () => {
                runtime.store.toggleEntryDisabled(e.id);
            });
            drawer.appendChild(row);
        }

        // Check for unannounced newcomers in World State for "Same person as..." merge picker
        const world = runtime.store.getState('world');
        const castEntries = Object.entries(world?.cast || {});
        const unannounced = castEntries.filter(([, c]) => c.unannounced);
        if (unannounced.length && castEntries.length > 1) {
            for (const [newKey, newcomer] of unannounced) {
                const mergeRow = document.createElement('div');
                mergeRow.className = 'gf-merge-row';
                const opts = castEntries
                    .filter(([k]) => k !== newKey)
                    .map(([k, c]) => `<option value="${k}">${c.name}</option>`)
                    .join('');
                mergeRow.innerHTML = `
                    <span>Newcomer <strong>${newcomer.name}</strong> — Same person as:</span>
                    <select class="gf-select-xs"><option value="">Keep separate</option>${opts}</select>
                    <button type="button" class="gf-btn-xs">Merge</button>
                `;
                mergeRow.querySelector('button').addEventListener('click', () => {
                    const toKey = mergeRow.querySelector('select').value;
                    if (!toKey) return;
                    runtime.store.recordUserEdit('world', {
                        delta: { merge: { fromKey: newKey, toKey } },
                        summary: `Merged ${newcomer.name}`,
                    });
                });
                drawer.appendChild(mergeRow);
            }
        }

        pill.addEventListener('click', () => {
            drawer.style.display = drawer.style.display === 'none' ? 'block' : 'none';
        });

        wrap.appendChild(pill);
        wrap.appendChild(drawer);
        const target = mesEl.querySelector('.mes_block') || mesEl;
        target.appendChild(wrap);
    }

    function renderAll() {
        const chat = getContext()?.chat || [];
        for (let i = Math.max(0, chat.length - 10); i < chat.length; i++) {
            renderForIndex(i);
        }
    }

    return { renderForIndex, renderAll };
}
