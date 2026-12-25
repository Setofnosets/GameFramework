/**
 * HUD surfaces for the Defeat State: the Defeat tab and the slim banner shown above every other tab.
 */

import { DEFEAT_PHASES, DEFEAT_TRIGGERS, enabledOutcomes } from '../modules/defeat.js';
import { confirmDialog, promptDialog } from './dialogs.js';

const esc = (s) => String(s ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');

const PHASE_HINT = {
    decided: 'The next reply has to put the consequence on the page.',
    aftermath: 'The story lives with this until your character earns a way out.',
    ended: 'Your character\'s story is over. Only what follows from it gets written.',
};

const SOURCE_LABEL = { ai: 'Drafted from this story.', tone: 'Built-in list: the AI draft for this story failed. The next defeat tries again.', user: 'Edited by you.' };

/** Outcome names are drafted by the AI or typed by the player, so they are always escaped. */
const outcomeTitle = (state) => esc(state.outcome?.label || 'Choosing a consequence…');

export function renderDefeatBanner(state, defeat, onOpen) {
    if (!state?.active) return null;
    const el = document.createElement('div');
    el.className = 'gf-defeat-banner';
    el.innerHTML = `
        <button type="button" class="gf-defeat-open" title="Open the Defeat tab"><strong>Defeat</strong> <span>${outcomeTitle(state)}</span></button>
        <button type="button" class="gf-btn-xs gf-defeat-cancel" title="It did not happen: stop holding the story to it">Cancel</button>
    `;
    el.querySelector('.gf-defeat-open').addEventListener('click', onOpen);
    el.querySelector('.gf-defeat-cancel').addEventListener('click', () => defeat.cancel());
    return el;
}

/** `busy` survives re-renders, so a running draft keeps its button disabled. */
const ui = { busy: false };

export function renderDefeatPanel(state, defeat, rerender) {
    const root = document.createElement('div');
    const s = state || {};
    const outcomes = s.menu?.outcomes || [];
    const options = enabledOutcomes(s);

    const status = document.createElement('div');
    status.className = 'gf-card';
    if (s.active) {
        const over = s.phase === 'ended';
        status.innerHTML = `
            <div class="gf-card-title gf-nc-title"><span>${outcomeTitle(s)}</span><span class="gf-badge gf-badge-danger">${esc(DEFEAT_PHASES[s.phase])}</span></div>
            ${s.outcome?.description ? `<div>${esc(s.outcome.description)}</div>` : ''}
            <div class="gf-muted-sm">${esc(PHASE_HINT[s.phase])}</div>
            <div class="gf-kv"><span>Cause</span><span>${esc(DEFEAT_TRIGGERS[s.trigger])}${s.cause ? `: ${esc(s.cause)}` : ''}</span></div>
            ${options.length ? `
            <div class="gf-form-row">
                <label>Change consequence</label>
                <select class="gf-input gf-defeat-change">
                    <option value="">Keep this one</option>
                    ${options.filter(o => o.id !== s.outcome?.id).map(o => `<option value="${esc(o.id)}">${esc(o.label)}${o.final ? ' (ends the story)' : ''}</option>`).join('')}
                </select>
            </div>` : ''}
            <div class="gf-chips">
                <button type="button" class="gf-btn-xs gf-btn-primary gf-defeat-release" title="The loss happened, and the story moves on from it">${over ? 'Continue the story' : 'End the defeat'}</button>
                <button type="button" class="gf-btn-xs gf-defeat-cancel" title="It did not happen: stop holding the story to it">Cancel defeat</button>
            </div>
        `;
    } else {
        status.innerHTML = `
            <div class="gf-card-title">No defeat in force</div>
            <div class="gf-muted-sm">When your character loses, the story is held to it here until they earn a way out.</div>
            ${s.lastEnded ? `<div class="gf-muted-sm">Last: <strong>${esc(s.lastEnded.label || 'Defeat')}</strong>. ${esc(s.lastEnded.reason)}.</div>` : ''}
            <div class="gf-chips"><button type="button" class="gf-btn-xs gf-defeat-declare">Declare a defeat</button></div>
        `;
    }
    status.querySelector('.gf-defeat-change')?.addEventListener('change', (e) => {
        const picked = options.find(o => o.id === e.target.value);
        if (picked) defeat.setOutcome(picked);
    });
    status.querySelector('.gf-defeat-release')?.addEventListener('click', () => defeat.release());
    status.querySelector('.gf-defeat-cancel')?.addEventListener('click', () => defeat.cancel());
    status.querySelector('.gf-defeat-declare')?.addEventListener('click', async () => {
        const cause = await promptDialog('How did your character lose? Leave it empty to let the story decide.', '', { title: 'Declare a defeat', confirmLabel: 'Declare', placeholder: 'Cornered by the city guard' });
        if (cause !== null) defeat.declare(cause);
    });

    const menu = document.createElement('div');
    menu.className = 'gf-card';
    menu.innerHTML = `
        <div class="gf-card-title">What losing can cost in this story</div>
        <div class="gf-muted-sm">${outcomes.length ? esc(SOURCE_LABEL[s.menu.source] || '') : 'Drafted from the character card and the story at the first defeat, or now.'}</div>
        ${outcomes.map((o, i) => `
        <div class="gf-defeat-row" data-i="${i}">
            <input type="checkbox" class="gf-defeat-on" ${o.enabled ? 'checked' : ''} aria-label="Allow ${esc(o.label)}" />
            <button type="button" class="gf-defeat-edit" title="Edit"><strong>${esc(o.label)}</strong>${o.final ? ' <span class="gf-badge gf-badge-danger">Ends the story</span>' : ''}<span class="gf-muted-sm">${esc(o.description)}</span></button>
            <button type="button" class="gf-btn-xs gf-defeat-del" title="Remove" aria-label="Remove ${esc(o.label)}">✕</button>
        </div>`).join('')}
        <div class="gf-chips">
            <button type="button" class="gf-btn-xs gf-defeat-add">Add</button>
            <button type="button" class="gf-btn-xs gf-defeat-draft" ${ui.busy ? 'disabled' : ''}>${ui.busy ? 'Drafting…' : outcomes.length ? 'Draft again' : 'Draft from story'}</button>
        </div>
    `;
    const save = (fn) => {
        const next = outcomes.map(o => ({ ...o }));
        fn(next);
        defeat.saveMenu(next);
    };
    menu.querySelectorAll('.gf-defeat-row').forEach(row => {
        const i = Number(row.dataset.i);
        row.querySelector('.gf-defeat-on').addEventListener('change', (e) => save(list => { list[i].enabled = e.target.checked; }));
        row.querySelector('.gf-defeat-del').addEventListener('click', () => save(list => { list.splice(i, 1); }));
        row.querySelector('.gf-defeat-edit').addEventListener('click', () => openOutcomeEditor(outcomes[i], (o) => save(list => { list[i] = o; })));
    });
    menu.querySelector('.gf-defeat-add').addEventListener('click', () => openOutcomeEditor(null, (o) => save(list => { list.push(o); })));
    menu.querySelector('.gf-defeat-draft').addEventListener('click', async () => {
        if (outcomes.length && !(await confirmDialog('Replace this list with a new draft?', { confirmLabel: 'Draft again' }))) return;
        ui.busy = true;
        rerender();
        try {
            const res = await defeat.draftOutcomes();
            if (res?.source === 'tone') window.toastr?.warning?.('The AI draft failed, so a built-in list for this tone was used.', 'GameFramework');
        } finally {
            ui.busy = false;
            rerender();
        }
    });

    root.append(status, menu);
    return root;
}

function openOutcomeEditor(outcome, onSave) {
    const modal = document.createElement('div');
    modal.className = 'gf-modal-backdrop';
    modal.innerHTML = `
        <div class="gf-modal gf-modal-sm">
            <div class="gf-modal-header">
                <strong>${outcome ? 'Edit outcome' : 'Add outcome'}</strong>
                <button type="button" class="gf-icon-btn gf-close" aria-label="Close"><i class="fa-solid fa-xmark" aria-hidden="true"></i></button>
            </div>
            <div class="gf-modal-body">
                <div class="gf-form-row"><label>Name</label><input class="gf-input gf-o-label" maxlength="40" /></div>
                <div class="gf-form-row"><label>What happens</label><textarea class="gf-input gf-o-desc" rows="3" maxlength="240"></textarea></div>
                <label class="gf-toggle-row"><input type="checkbox" class="gf-o-final" /><span>Ends the character's story (death or similar)</span></label>
                <button type="button" class="gf-btn gf-btn-primary gf-o-save">Save</button>
            </div>
        </div>
    `;
    const $ = (sel) => modal.querySelector(sel);
    $('.gf-o-label').value = outcome?.label || '';
    $('.gf-o-desc').value = outcome?.description || '';
    $('.gf-o-final').checked = Boolean(outcome?.final);
    $('.gf-close').addEventListener('click', () => modal.remove());
    modal.addEventListener('click', (e) => { if (e.target === modal) modal.remove(); });
    $('.gf-o-save').addEventListener('click', () => {
        const label = $('.gf-o-label').value.trim();
        if (!label) { $('.gf-o-label').focus(); return; }
        modal.remove();
        onSave({ enabled: true, ...outcome, label, description: $('.gf-o-desc').value, final: $('.gf-o-final').checked });
    });
    document.body.appendChild(modal);
    $('.gf-o-label').focus();
}
