/**
 * Confirmation dialog for "Restore Defaults", "Restore All Tabs" and "Copy from Global",
 * plus the Undo notification shown afterwards.
 */

import { confirmProgressionSystemSwitch } from './point-allocation-modal.js';
import { listUserContent, getRulesetChange } from '../core/config/reset.js';
import { getTabResetSources, getTabTarget, resetTabs } from '../host/storage.js';

const UNDO_MS = 20000;
const SCOPE_LABELS = { global: 'Global', character: 'This Character' };

function esc(s) {
    return String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

function showUndoToast(text, onUndo) {
    document.getElementById('gf-undo-toast')?.remove();
    let stack = document.getElementById('gf-toast-stack');
    if (!stack) {
        stack = document.createElement('div');
        stack.id = 'gf-toast-stack';
        stack.className = 'gf-toast-stack';
        document.body.appendChild(stack);
    }
    const el = document.createElement('div');
    el.id = 'gf-undo-toast';
    el.className = 'gf-toast gf-toast-success gf-toast-action';
    el.innerHTML = `<span>${esc(text)}</span>
        <span><button type="button" class="gf-btn-xs gf-undo">Undo</button>
        <button type="button" class="gf-icon-btn gf-dismiss" title="Dismiss"><i class="fa-solid fa-xmark" aria-hidden="true"></i></button></span>`;
    el.querySelector('.gf-dismiss').addEventListener('click', () => el.remove());
    el.querySelector('.gf-undo').addEventListener('click', () => { el.remove(); onUndo(); });
    stack.appendChild(el);
    setTimeout(() => el.remove(), UNDO_MS);
}

/**
 * Resets the tabs and refreshes the UI. Returns an undo function that also removes the character sheet
 * entry a ruleset switch writes to the chat, so points cleared by the switch come back.
 */
export function applyReset(runtime, tabIds, charKey, opts) {
    const sheetEntries = () => runtime.store.getActiveEntries('rpgSheet');
    const known = new Set(sheetEntries().map(e => e.id));
    const restoreConfig = resetTabs(tabIds, charKey, opts);
    runtime.refreshAllUi();
    // Entry ids repeat across chats, so the timestamp is checked too.
    const added = sheetEntries().filter(e => !known.has(e.id)).map(e => `${e.id}|${e.at}`);
    return () => {
        restoreConfig();
        if (added.length) runtime.store.dropEntries('rpgSheet', e => added.includes(`${e.id}|${e.at}`));
        runtime.refreshAllUi();
    };
}

/**
 * @param {{ runtime: object, tabs: {id: string, label: string}[], from?: 'defaults'|'global', onChanged?: () => void }} args
 */
export function openTabResetDialog({ runtime, tabs, from = 'defaults', onChanged }) {
    const charKey = runtime.getCharKey();
    const copying = from === 'global';
    const tabIds = tabs.map(t => t.id);
    const name = tabs.length === 1 ? `"${tabs[0].label}"` : 'all tabs';

    const content = [];
    let ruleset = null;
    for (const id of tabIds) {
        const { target, source } = getTabResetSources(id, charKey, from);
        content.push(...listUserContent(target, source, [id]));
        ruleset = ruleset || getRulesetChange(target, source, [id]);
    }

    const scopes = ['global', 'character']
        .map(s => ({ s, labels: tabs.filter(t => getTabTarget(t.id, charKey) === s).map(t => t.label) }))
        .filter(g => g.labels.length);
    const scopeHtml = tabs.length === 1
        ? `<div class="gf-kv"><span>Applies to</span><strong>${SCOPE_LABELS[scopes[0].s]}</strong></div>`
        : scopes.map(g => `<div class="gf-kv"><span>${SCOPE_LABELS[g.s]}</span><span>${g.labels.map(esc).join(', ')}</span></div>`).join('');

    const fromBlueprint = copying ? [] : [
        tabIds.includes('blueprints') && 'modules',
        tabIds.some(id => id === 'blueprints' || id === 'rpgCombat') && 'dice strictness',
        tabIds.includes('xray') && 'token budget',
    ].filter(Boolean);

    const modal = document.createElement('div');
    modal.className = 'gf-modal-backdrop';
    modal.innerHTML = `
        <div class="gf-modal gf-modal-sm">
            <div class="gf-modal-header">
                <strong>${copying ? `Copy ${esc(name)} from Global` : `Restore ${esc(name)} to defaults`}</strong>
                <button type="button" class="gf-icon-btn gf-close"><i class="fa-solid fa-xmark" aria-hidden="true"></i></button>
            </div>
            <div class="gf-modal-body">
                ${scopeHtml}
                ${fromBlueprint.length ? `<div class="gf-muted-sm">Set to your active blueprint's values: ${fromBlueprint.join(', ')}.</div>` : ''}
                ${content.length ? `
                    <div class="gf-section-label">Your content</div>
                    <div class="gf-muted-sm"><span class="gf-reset-fate">Kept</span>: ${content.map(esc).join(', ')}.</div>
                    <label class="gf-toggle-row"><input type="checkbox" class="gf-reset-content" />
                        <span>${copying ? 'Replace these with the Global versions too' : 'Also delete this content'}</span></label>
                ` : ''}
                ${ruleset ? `
                    <div class="gf-section-label">Active ruleset</div>
                    <label class="gf-toggle-row"><input type="checkbox" class="gf-reset-ruleset" />
                        <span>Also switch from ${esc(ruleset.fromName)} to ${esc(ruleset.toName)}</span></label>
                ` : ''}
            </div>
            <div class="gf-modal-footer">
                <button type="button" class="gf-btn gf-close">Cancel</button>
                <button type="button" class="gf-btn gf-btn-primary gf-apply">${copying ? 'Copy from Global' : 'Restore Defaults'}</button>
            </div>
        </div>
    `;

    const contentCb = modal.querySelector('.gf-reset-content');
    const rulesetCb = modal.querySelector('.gf-reset-ruleset');
    contentCb?.addEventListener('change', () => {
        modal.querySelector('.gf-reset-fate').textContent = !contentCb.checked ? 'Kept' : copying ? 'Replaced' : 'Deleted';
        if (!rulesetCb || !ruleset.forcedByReplace) return;
        rulesetCb.checked = contentCb.checked;
        rulesetCb.disabled = contentCb.checked;
    });
    modal.querySelectorAll('.gf-close').forEach(b => b.addEventListener('click', () => modal.remove()));
    modal.querySelector('.gf-apply').addEventListener('click', async (e) => {
        const opts = {
            from,
            replaceContent: Boolean(contentCb?.checked),
            switchRuleset: Boolean(rulesetCb?.checked),
        };
        if (opts.switchRuleset) {
            const btn = e.currentTarget;
            btn.disabled = true;
            const ok = await confirmProgressionSystemSwitch(runtime, ruleset.to);
            btn.disabled = false;
            if (!ok || !modal.isConnected) return;
        }
        modal.remove();
        const undo = applyReset(runtime, tabIds, charKey, opts);
        onChanged?.();
        const label = tabs.length === 1 ? tabs[0].label : 'All tabs';
        showUndoToast(copying ? `${label}: copied from Global` : `${label}: defaults restored`, () => {
            undo();
            onChanged?.();
        });
    });
    document.body.appendChild(modal);
}
