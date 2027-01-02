/**
 * NPC Bank: "In context" controls (NPC roadmap step 3).
 * - per-NPC Pinned / Auto / Off switch
 * - a collapsible preview of who the next prompt will carry in full, who as a stub, and why
 * - "Recast now" to run the casting director on demand
 */

import { stripDialogueColors } from '../core/entities/dialogue-color.js';
import { getContext } from '../host/st.js';
import { npcsModule } from '../modules/npcs.js';
import { normalizeInjection } from '../core/entities/npc-casting.js';
import { presentNamesFrom } from '../host/casting-director.js';

function esc(str) {
    return String(str ?? '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;');
}

export const INJECTION_BADGE = { pinned: '📌', off: '⊘', auto: '' };
const INJECTION_HELP = {
    pinned: 'Always injected in full',
    auto: 'Injected in full when on screen, cast, or relevant; otherwise a one-line stub',
    off: 'Never injected, not even as a stub',
};

export function injectionSwitchHtml(rec) {
    const cur = normalizeInjection(rec?.injection);
    return `
        <div class="gf-inj-switch" role="group" aria-label="In context">
            <span class="gf-muted-sm">In context:</span>
            ${['pinned', 'auto', 'off'].map(s => `
                <button type="button" class="gf-btn gf-btn-xs gf-inj-btn ${cur === s ? 'is-on' : ''}" data-inj="${s}" title="${esc(INJECTION_HELP[s])}">
                    ${s === 'pinned' ? '📌 Pinned' : s === 'auto' ? 'Auto' : '⊘ Off'}
                </button>`).join('')}
        </div>`;
}

function previewPlan(runtime) {
    const cfg = runtime.getConfig();
    const npcs = runtime.store.getState('npcs') || { records: {} };
    const presentNames = presentNamesFrom(runtime.store.getState('world'));
    const recentText = (getContext()?.chat || []).slice(-4).map(m => stripDialogueColors(m?.mes || '')).join('\n');
    const p = npcsModule.projectForPrompt(npcs, { config: cfg, recentText, presentNames });
    return { plan: p?.plan || { full: [], stubs: [] }, npcs, cfg, presentNames };
}

export function contextPreviewHtml(runtime, { open = false } = {}) {
    const { plan, npcs, cfg } = previewPlan(runtime);
    const casting = npcs.casting;
    const castCfg = cfg.npcs?.casting || {};
    const name = (k) => npcs.records?.[k]?.name || k;
    const offCount = Object.values(npcs.records || {}).filter(r => normalizeInjection(r?.injection) === 'off').length;
    return `
        <details class="gf-ctx-preview" ${open ? 'open' : ''}>
            <summary><i class="fa-solid fa-clapperboard" aria-hidden="true"></i> In context next turn: <b>${plan.full.length}</b> full, <b>${plan.stubs.length}</b> stubs${offCount ? `, ${offCount} off` : ''}</summary>
            <div class="gf-ctx-body">
                <div><b>Full dossiers</b> (limit ${cfg.npcs?.injectionLimit ?? 3}; pinned and on-screen NPCs always get one):</div>
                ${plan.full.length ? plan.full.map(f => `<div>• ${esc(f.name)} <span class="gf-muted-sm">— ${esc(f.why)}</span></div>`).join('') : '<div class="gf-muted-sm">Nobody.</div>'}
                <div style="margin-top:4px;"><b>Stubs</b> (name, role and one hook; max ${cfg.npcs?.maxStubs ?? 10}):</div>
                <div class="gf-muted-sm">${plan.stubs.length ? plan.stubs.map(k => esc(name(k))).join(', ') : 'None.'}</div>
                <div style="margin-top:6px;" class="gf-muted-sm">
                    Casting director: ${castCfg.enabled ? `on — every ${castCfg.everyTurns ?? 4} turns${castCfg.onSceneChange !== false ? ' and on scene change' : ''}` : 'off (local relevance scoring only; turn it on in Settings → NPCs)'}.
                    ${casting ? `${casting.manual ? 'Manual pick' : 'Last pick'} (turn ${casting.seq}${!castCfg.enabled && !casting.manual ? ', not used while off' : ''}): ${casting.selected.length ? casting.selected.map(s => `${esc(name(s.key))}${s.why ? ` (${esc(s.why)})` : ''}`).join(', ') : 'nobody extra'}${casting.note ? ` — ${esc(casting.note)}` : ''}` : 'No pick yet.'}
                </div>
                <button type="button" class="gf-btn gf-btn-xs gf-ctx-recast" style="margin-top:4px;"><i class="fa-solid fa-clapperboard" aria-hidden="true"></i> Recast now</button>
                <span class="gf-muted-sm gf-ctx-status"></span>
            </div>
        </details>`;
}

export function bindNpcCastingControls(root, runtime, key, reopen, recordEdit) {
    root.querySelectorAll('.gf-inj-btn').forEach(btn => btn.addEventListener('click', () => {
        if (!key) return;
        recordEdit({ setInjection: [{ key, state: btn.dataset.inj }] }, `NPC context: ${btn.dataset.inj}`);
        reopen(key, { ctxOpen: true });
    }));
    root.querySelector('.gf-ctx-recast')?.addEventListener('click', async (e) => {
        const status = root.querySelector('.gf-ctx-status');
        e.target.disabled = true;
        e.target.innerHTML = '<i class="fa-solid fa-spinner fa-spin" aria-hidden="true"></i> Casting…';
        try {
            const res = await runtime.casting?.maybeRun({ force: true });
            if (res?.ok) {
                reopen(key, { ctxOpen: true });
                return;
            }
            if (status) status.textContent = ` ${res?.error || res?.skipped || 'Casting director unavailable.'}`;
        } catch (err) {
            if (status) status.textContent = ` ${err?.message || err}`;
        }
        e.target.disabled = false;
        e.target.innerHTML = '<i class="fa-solid fa-clapperboard" aria-hidden="true"></i> Recast now';
    });
}
