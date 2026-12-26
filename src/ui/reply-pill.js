/**
 * Opt-in compact per-reply State Diff / Undo Pill under assistant messages.
 * Displays Clerk changes for that swipe, 1-click Undo/Redo per entry,
 * and "Same person as..." newcomer merge picker when unannounced cast members appear.
 */

import { getContext } from '../host/st.js';

export function createReplyPillController(runtime) {
    // The pill is rebuilt on every store change, so keep UI state across re-renders.
    // Without this, any refresh between picking a name and pressing Merge reset the picker
    // to its empty value, and Merge silently did nothing.
    const openDrawers = new Set();
    const mergeChoice = new Map();

    function lastAssistantIndex(chat) {
        for (let i = chat.length - 1; i >= 0; i--) {
            if (chat[i] && !chat[i].is_user) return i;
        }
        return -1;
    }

    function buildMergeRows() {
        const world = runtime.store.getState('world');
        const castEntries = Object.entries(world?.cast || {});
        const unannounced = castEntries.filter(([, c]) => c.unannounced);
        if (!unannounced.length || castEntries.length < 2) return [];

        return unannounced.map(([newKey, newcomer]) => {
            const mergeRow = document.createElement('div');
            mergeRow.className = 'gf-merge-row';

            const label = document.createElement('span');
            label.append('Newcomer ');
            const strong = document.createElement('strong');
            strong.textContent = newcomer.name;
            label.append(strong, ' — Same person as:');

            const select = document.createElement('select');
            select.className = 'gf-select-xs';
            const none = document.createElement('option');
            none.value = '';
            none.textContent = 'Choose…';
            select.appendChild(none);
            for (const [k, c] of castEntries) {
                if (k === newKey) continue;
                const opt = document.createElement('option');
                opt.value = k;
                opt.textContent = c.name;
                select.appendChild(opt);
            }
            if (mergeChoice.has(newKey) && world.cast[mergeChoice.get(newKey)]) select.value = mergeChoice.get(newKey);
            select.addEventListener('click', (ev) => ev.stopPropagation());
            const button = document.createElement('button');
            button.type = 'button';
            button.className = 'gf-btn-xs gf-btn-primary';
            button.textContent = 'Merge';
            // Merge stays disabled until a target is chosen, so the empty-pick path below is only a fallback.
            const syncMergeEnabled = () => {
                button.disabled = !select.value;
                button.title = select.value ? '' : `Choose who ${newcomer.name} is first`;
            };
            syncMergeEnabled();
            select.addEventListener('change', () => {
                if (select.value) mergeChoice.set(newKey, select.value);
                else mergeChoice.delete(newKey);
                syncMergeEnabled();
            });
            button.addEventListener('click', (ev) => {
                ev.stopPropagation();
                const toKey = select.value;
                if (!toKey) {
                    window.toastr?.warning?.(`Choose who ${newcomer.name} is first, or press Keep separate.`, 'GameFramework');
                    select.focus();
                    return;
                }
                mergeChoice.delete(newKey);
                const target = world.cast[toKey];
                runtime.store.recordUserEdit('world', {
                    delta: { merge: { fromKey: newKey, toKey } },
                    summary: `Merged ${newcomer.name} into ${target?.name || toKey}`,
                });
                // Keep the NPC registry in step, so the dossier and scanner don't hold a duplicate.
                runtime.store.recordUserEdit('npcs', {
                    delta: { mergeNpc: { from: newcomer.name, into: target?.name || toKey } },
                    summary: `Merged NPC ${newcomer.name} into ${target?.name || toKey}`,
                });
                window.toastr?.success?.(`Merged ${newcomer.name} into ${target?.name || toKey}`, 'GameFramework');
            });

            const keep = document.createElement('button');
            keep.type = 'button';
            keep.className = 'gf-btn-xs';
            keep.textContent = 'Keep separate';
            keep.addEventListener('click', (ev) => {
                ev.stopPropagation();
                mergeChoice.delete(newKey);
                runtime.store.recordUserEdit('world', {
                    delta: { dismissNewcomer: newKey },
                    summary: `Kept ${newcomer.name} separate`,
                });
            });

            mergeRow.append(label, select, button, keep);
            return mergeRow;
        });
    }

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
        // Defeat bookkeeping (reply counts) is not a change worth listing.
        const entries = (uid ? runtime.store.getMessageEntries(uid, swipe) : [])
            .filter(e => !['defeat_tick', 'defeat_held'].includes(e.source) && e.module !== 'planning');
        // The "Same person as..." picker is about current world state, so show it once, on the latest reply.
        const mergeRows = msgIndex === lastAssistantIndex(chat) ? buildMergeRows() : [];
        if (!entries.length && !mergeRows.length) return;

        const wrap = document.createElement('div');
        wrap.className = 'gf-reply-pill-wrap';

        const activeCount = entries.filter(e => !e.disabled).length;
        const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;
        const summary = entries.find(e => e.summary)?.summary
            || (entries.length ? `${plural(activeCount, 'module')} updated` : `${plural(mergeRows.length, 'newcomer')} to confirm`);

        const pill = document.createElement('button');
        pill.type = 'button';
        pill.className = 'gf-reply-pill';
        pill.innerHTML = `<span class="gf-pill-dot"></span> State: <span class="gf-pill-sum"></span> ${entries.length ? `<span class="gf-pill-count">(${activeCount}/${entries.length})</span>` : ''}`;
        pill.querySelector('.gf-pill-sum').textContent = summary;

        const drawerKey = uid || `idx_${msgIndex}`;
        const drawer = document.createElement('div');
        drawer.className = 'gf-reply-drawer';
        drawer.style.display = openDrawers.has(drawerKey) ? 'block' : 'none';

        for (const e of entries) {
            const row = document.createElement('div');
            row.className = `gf-diff-row ${e.disabled ? 'gf-diff-disabled' : ''}`;
            row.innerHTML = `
                <span class="gf-diff-mod"></span>
                <span class="gf-diff-sum"></span>
                <button type="button" class="gf-btn-xs">${e.disabled ? 'Redo' : 'Undo'}</button>
            `;
            row.querySelector('.gf-diff-mod').textContent = e.module;
            row.querySelector('.gf-diff-sum').textContent = e.summary || 'Delta applied';
            row.querySelector('button').addEventListener('click', (ev) => {
                ev.stopPropagation();
                runtime.store.toggleEntryDisabled(e.id);
            });
            drawer.appendChild(row);
        }

        for (const row of mergeRows) drawer.appendChild(row);

        pill.addEventListener('click', (ev) => {
            ev.stopPropagation();
            const open = drawer.style.display === 'none';
            drawer.style.display = open ? 'block' : 'none';
            if (open) openDrawers.add(drawerKey);
            else openDrawers.delete(drawerKey);
        });
        drawer.addEventListener('click', (ev) => ev.stopPropagation());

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
