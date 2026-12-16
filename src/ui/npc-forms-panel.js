/**
 * NPC Bank editor section: Forms (linked alternate cards) & Current State (Roadmap step 2).
 * Rendered under the selected NPC's dossier fields.
 */

import { ensureForms, CURRENT_ASPECTS } from '../core/entities/npc-forms.js';
import { swapNpcForm, saveFormLink, deleteFormLink, recordNpcDelta, runPendingFormFits, swapOptions } from '../host/npc-forms.js';
import { openCardImportModal } from './card-import-modal.js';
import { confirmDialog, promptDialog } from './dialogs.js';

function esc(str) {
    return String(str ?? '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;');
}

const ASPECT_ICON = { outfit: '👗', injury: '🩹', condition: '💫', ability: '✨', alignment: '⚖', agenda: '🎯', other: '•' };

export function npcFormsPanelHtml(rawRec) {
    const rec = ensureForms(JSON.parse(JSON.stringify(rawRec)));
    const label = (id) => rec.forms.find(f => f.id === id)?.label || id;
    const options = swapOptions(rec);

    const formChips = rec.forms.map(f => {
        const active = f.id === rec.activeFormId;
        const opt = options.find(o => o.form.id === f.id);
        const hint = opt?.link ? `${opt.link.trigger || 'Linked'}${opt.link.mode === 'fit' ? ' · fits to story on swap' : ''}` : 'No link from the current form — manual swap only';
        return `
            <div class="gf-form-chip ${active ? 'is-active' : ''}">
                <span>${esc(f.label)}${active ? ' <span class="gf-badge">active</span>' : ''}</span>
                ${active ? '' : `
                    <button type="button" class="gf-btn gf-btn-xs gf-npcf-swap" data-form="${esc(f.id)}" title="${esc(hint)}">⇄ Swap${opt?.link?.mode === 'fit' ? ' (fit)' : ''}</button>
                    <button type="button" class="gf-btn gf-btn-xs gf-npcf-rmform" data-form="${esc(f.id)}" title="Remove this form from the chat NPC"><i class="fa-solid fa-xmark" aria-hidden="true"></i></button>`}
            </div>`;
    }).join('');

    const linkRows = rec.formLinks.map(l => `
        <div class="gf-npcf-link" data-link="${esc(l.id)}">
            <div class="gf-npcf-link-head"><b>${esc(label(l.from))}</b> ${l.direction === 'two_way' ? '⇄' : '→'} <b>${esc(label(l.to))}</b></div>
            <textarea class="gf-input gf-npcf-ltrig" rows="2" placeholder="Trigger: what has to happen">${esc(l.trigger)}</textarea>
            <div class="gf-npcf-link-opts">
                <select class="gf-input gf-npcf-ldir"><option value="one_way" ${l.direction === 'one_way' ? 'selected' : ''}>One-way</option><option value="two_way" ${l.direction === 'two_way' ? 'selected' : ''}>Reversible</option></select>
                <select class="gf-input gf-npcf-lmode"><option value="as_is" ${l.mode === 'as_is' ? 'selected' : ''}>Swap as-is</option><option value="fit" ${l.mode === 'fit' ? 'selected' : ''}>Fit to story</option></select>
                <label class="gf-toggle-row"><input type="checkbox" class="gf-npcf-lsteer" ${l.steer ? 'checked' : ''}> <span>Storyteller may steer</span></label>
                <button type="button" class="gf-btn gf-btn-xs gf-npcf-lsave">Save</button>
                <button type="button" class="gf-btn gf-btn-xs gf-npcf-ldel">Delete</button>
            </div>
        </div>`).join('');

    const current = rec.current.map(c => `
        <div class="gf-npcf-cur">
            <span title="${esc(c.aspect)}">${ASPECT_ICON[c.aspect] || '•'}</span>
            <span class="gf-npcf-cur-text">${esc(c.text)}</span>
            <span class="gf-badge" title="${c.duration === 'temporary' ? 'Will pass' : 'Lasting change'}">${c.duration === 'temporary' ? (c.expiresSeq ? `temp · ends turn ${c.expiresSeq}` : 'temp') : 'lasting'}</span>
            ${c.offscreen ? '<span class="gf-badge" title="Happened while off-screen">off-screen</span>' : ''}
            <button type="button" class="gf-btn gf-btn-xs gf-npcf-promote" data-id="${esc(c.id)}" title="Write it into the dossier's base fields and remove it from Current State">⤓ Make base</button>
            <button type="button" class="gf-btn gf-btn-xs gf-npcf-currm" data-id="${esc(c.id)}" title="Remove"><i class="fa-solid fa-xmark" aria-hidden="true"></i></button>
        </div>`).join('');

    const recent = rec.formHistory.slice(-3).reverse().map(h => `<div class="gf-muted-sm">${esc(label(h.from))} → ${esc(label(h.to))}${h.reason ? ` — ${esc(h.reason)}` : ''} <i>(${esc(h.source || '')})</i></div>`).join('');

    return `
        <div class="gf-npcf">
            <h5>Forms</h5>
            ${rec.pendingFit ? `<div class="gf-card">Waiting to fit <b>${esc(label(rec.pendingFit.formId))}</b> to the story. <button type="button" class="gf-btn gf-btn-xs gf-npcf-runfit">Run now</button></div>` : ''}
            <div class="gf-form-chips">${formChips}</div>
            ${linkRows ? `<div class="gf-npcf-links">${linkRows}</div>` : '<div class="gf-muted-sm">No alternate forms. Add a card that is another version of this character (corrupted, cleansed, older, disguised…).</div>'}
            <button type="button" class="gf-btn gf-btn-xs gf-npcf-addform">＋ Add form from card</button>
            ${recent ? `<div style="margin-top:4px;">${recent}</div>` : ''}

            <h5>Current State <span class="gf-muted-sm">(overrides the dossier in prompts; the Clerk updates it too)</span></h5>
            ${current || '<div class="gf-muted-sm">Nothing beyond the dossier.</div>'}
            <div class="gf-npcf-add">
                <select class="gf-input gf-npcf-aspect">${CURRENT_ASPECTS.map(a => `<option value="${a}">${ASPECT_ICON[a]} ${a}</option>`).join('')}</select>
                <input class="gf-input gf-npcf-text" placeholder="e.g. Bandaged left arm; wearing a stolen guard uniform">
                <select class="gf-input gf-npcf-dur"><option value="temporary">temporary</option><option value="permanent">lasting</option></select>
                <input class="gf-input gf-npcf-turns" type="number" min="0" placeholder="turns" title="Temporary: expires after N turns (0 = until removed)">
                <button type="button" class="gf-btn gf-btn-xs gf-npcf-curadd">Add</button>
            </div>
        </div>`;
}

export function bindNpcFormsPanel(root, runtime, key, rawRec, reopen) {
    const rec = ensureForms(JSON.parse(JSON.stringify(rawRec)));
    const panel = root.querySelector('.gf-npcf');
    if (!panel) return;
    const guard = async (btn, fn) => {
        btn.disabled = true;
        try {
            await fn();
        } catch (err) {
            window.toastr?.error?.(String(err?.message || err), 'GameFramework');
        } finally {
            reopen(key);
        }
    };

    panel.querySelectorAll('.gf-npcf-swap').forEach(btn => btn.addEventListener('click', () => guard(btn, async () => {
        const target = rec.forms.find(f => f.id === btn.dataset.form);
        const reason = await promptDialog(`What happened? (optional, helps the fit-to-story pass)`, '', { title: `Swap ${rec.name} → ${target?.label}`, confirmLabel: 'Swap' });
        if (reason === null) return;
        btn.innerHTML = '<i class="fa-solid fa-spinner fa-spin" aria-hidden="true"></i> Swapping…';
        const res = await swapNpcForm(runtime, key, btn.dataset.form, { reason });
        if (res.failed?.length) window.toastr?.warning?.(`Swapped as-is: ${res.failed[0].error}`, 'GameFramework');
    })));

    panel.querySelectorAll('.gf-npcf-rmform').forEach(btn => btn.addEventListener('click', () => guard(btn, async () => {
        const f = rec.forms.find(x => x.id === btn.dataset.form);
        if (!(await confirmDialog(`Remove the form "${f?.label}" from ${rec.name} in this chat? (The Library keeps the card.)`, { title: 'Remove form?', confirmLabel: 'Remove', danger: true }))) return;
        recordNpcDelta(runtime, { removeForm: [{ key, formId: btn.dataset.form }] }, `Removed form ${f?.label}`);
    })));

    panel.querySelectorAll('.gf-npcf-link').forEach(row => {
        const id = row.dataset.link;
        const link = rec.formLinks.find(l => l.id === id);
        row.querySelector('.gf-npcf-lsave')?.addEventListener('click', (e) => guard(e.target, () => {
            const mirrored = saveFormLink(runtime, key, {
                ...link,
                trigger: row.querySelector('.gf-npcf-ltrig').value.trim(),
                direction: row.querySelector('.gf-npcf-ldir').value,
                mode: row.querySelector('.gf-npcf-lmode').value,
                steer: row.querySelector('.gf-npcf-lsteer').checked,
            });
            window.toastr?.success?.(mirrored ? 'Link saved here and in the Library' : 'Link saved in this chat', 'GameFramework');
        }));
        row.querySelector('.gf-npcf-ldel')?.addEventListener('click', (e) => guard(e.target, async () => {
            if (!(await confirmDialog('Delete this link here and in the Library?', { title: 'Delete link?', confirmLabel: 'Delete', danger: true }))) return;
            deleteFormLink(runtime, key, id);
        }));
    });

    panel.querySelector('.gf-npcf-addform')?.addEventListener('click', () => {
        openCardImportModal(runtime, { asFormOf: { key, rec }, onDone: () => reopen(key) });
    });

    panel.querySelector('.gf-npcf-runfit')?.addEventListener('click', (e) => guard(e.target, async () => {
        e.target.innerHTML = '<i class="fa-solid fa-spinner fa-spin" aria-hidden="true"></i> Fitting…';
        await runPendingFormFits(runtime, { keys: [key] });
    }));

    panel.querySelectorAll('.gf-npcf-currm').forEach(btn => btn.addEventListener('click', () => guard(btn, () => {
        recordNpcDelta(runtime, { current: [{ key, op: 'remove', id: btn.dataset.id }] }, `Removed current state from ${rec.name}`);
    })));

    panel.querySelectorAll('.gf-npcf-promote').forEach(btn => btn.addEventListener('click', () => guard(btn, () => {
        recordNpcDelta(runtime, { promoteCurrent: [{ key, id: btn.dataset.id }] }, `Made a change part of ${rec.name}'s base dossier`);
    })));

    panel.querySelector('.gf-npcf-curadd')?.addEventListener('click', (e) => guard(e.target, () => {
        const text = panel.querySelector('.gf-npcf-text').value.trim();
        if (!text) return;
        recordNpcDelta(runtime, {
            current: [{
                key,
                op: 'add',
                aspect: panel.querySelector('.gf-npcf-aspect').value,
                text,
                duration: panel.querySelector('.gf-npcf-dur').value,
                turns: Number(panel.querySelector('.gf-npcf-turns').value) || 0,
            }],
        }, `Current state for ${rec.name}`);
    }));
}
