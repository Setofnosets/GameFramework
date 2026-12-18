/**
 * Point Allocation Modal (#gf-point-alloc).
 * Spend Attribute Points / Skill Ranks for the PC or a party member. Purchases are a local draft
 * until Confirm, which records one journaled `spendPoints` user edit (swipe/undo safe).
 * Also hosts the one-time retroactive grant, optional Respec and a GM grant/remove corner.
 */

import { deepClone } from '../core/store/json-patch.js';
import {
    isProgressionActive,
    ensureUnitProgression,
    spendPoints,
    stepCost,
    skillRankCap,
    isTargetAllowed,
    hasRetroactiveGrantAvailable,
    describeLedgerEntry,
    getPool,
    totalUnspent,
    isCurrencyPool,
    poolBalance,
} from '../core/rulesets/progression.js';
import { resolveProgressionRules, unitsWithProgress } from '../modules/rpg-sheet.js';
import { confirmDialog } from './dialogs.js';

function esc(s) {
    return String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

/** Rules for the current chat's sheet (snapshot first, live schema as fallback). */
export function getSheetProgressionRules(runtime) {
    const rpg = runtime.store.getState('rpgSheet');
    return resolveProgressionRules(rpg, { schema: runtime.getActiveSchema?.() });
}

/**
 * Switching to another game system clears every character's unspent points and upgrade history
 * (stats already raised stay). Asks first when there is something to lose. Resolves true to proceed.
 */
export async function confirmProgressionSystemSwitch(runtime, newSystemId) {
    const rpg = runtime.store?.getState?.('rpgSheet');
    const rules = getSheetProgressionRules(runtime);
    if (!rules || !newSystemId || rules.systemId === newSystemId) return true;
    const affected = unitsWithProgress(rpg, rules);
    if (!affected.length) return true;
    const lines = affected.map(a => `- ${a.name}: ${a.unspent ? `${a.unspent} unspent` : 'no unspent points'}, ${a.upgrades} upgrade(s) in history`);
    return confirmDialog(`Switching game system resets point allocation for:\n${lines.join('\n')}\n\nUnspent points and upgrade history are cleared (stats already raised stay). Continue?`, { title: 'Switch game system?', confirmLabel: 'Switch system', danger: true });
}

/** Unspent point total for a sheet unit, or 0 when progression is off. */
export function unitUnspentPoints(runtime, unit) {
    const rules = getSheetProgressionRules(runtime);
    return isProgressionActive(rules) ? totalUnspent(unit, rules) : 0;
}

function skillName(s) {
    return typeof s === 'string' ? s : String(s?.name || '');
}

/**
 * Runs the draft through the real engine on a clone, so previews, costs and errors are exactly
 * what Confirm will produce.
 */
/** Would one more step on this target be valid, ignoring the budget (caps, per-level limits, max rank)? */
function canStepUp(unit, rules, draft, poolId, target) {
    const sim = deepClone(unit);
    ensureUnitProgression(sim, rules);
    sim.progression.pools[poolId] = { earned: 0, unspent: Number.MAX_SAFE_INTEGER };
    if (isCurrencyPool(getPool(rules, poolId))) sim.xp = Number.MAX_SAFE_INTEGER;
    const changes = { ...(draft[poolId] || {}) };
    changes[target] = (changes[target] || 0) + 1;
    return spendPoints(sim, rules, poolId, changes).ok;
}

function simulate(unit, rules, draft) {
    const sim = deepClone(unit);
    ensureUnitProgression(sim, rules);
    const results = {};
    for (const pool of rules.pools) {
        const changes = Object.fromEntries(Object.entries(draft[pool.id] || {}).filter(([, n]) => n > 0));
        if (!Object.keys(changes).length) continue;
        const res = spendPoints(sim, rules, pool.id, changes);
        if (!res.ok) {
            // Still preview the draft (as if the budget were unlimited) so the player sees what it would do.
            const unlimited = deepClone(sim);
            unlimited.progression.pools[pool.id].unspent = Number.MAX_SAFE_INTEGER;
            if (isCurrencyPool(pool)) unlimited.xp = Number.MAX_SAFE_INTEGER;
            const preview = spendPoints(unlimited, rules, pool.id, changes);
            if (preview.ok) {
                unlimited.progression.pools[pool.id].unspent = sim.progression.pools[pool.id].unspent;
                if (isCurrencyPool(pool)) unlimited.xp = sim.xp;
                Object.assign(sim, unlimited);
                res.cost = preview.cost;
            }
        }
        results[pool.id] = res;
    }
    return { sim, results };
}

export function openPointAllocationModal(runtime, { unitKey = 'pc' } = {}) {
    document.getElementById('gf-point-alloc')?.remove();
    let activeKey = unitKey;
    let draft = {};
    let respecArmed = false;
    let flash = '';

    const backdrop = document.createElement('div');
    backdrop.id = 'gf-point-alloc';
    backdrop.className = 'gf-modal-backdrop';

    function current() {
        const rpg = runtime.store.getState('rpgSheet') || {};
        const rules = getSheetProgressionRules(runtime);
        const units = [['pc', rpg.pc], ...Object.entries(rpg.party || {})].filter(([, u]) => u);
        if (!units.some(([k]) => k === activeKey)) activeKey = 'pc';
        const unit = deepClone(units.find(([k]) => k === activeKey)?.[1] || {});
        if (isProgressionActive(rules)) ensureUnitProgression(unit, rules);
        return { rpg, rules, units, unit };
    }

    function record(delta, summary) {
        runtime.store.recordUserEdit('rpgSheet', { delta, summary });
        runtime.refreshAllUi?.();
    }

    function poolRows(pool, unit, rules, sim, simResult) {
        const pending = draft[pool.id] || {};
        const rows = [];
        if (pool.target === 'attributes') {
            for (const a of rules.attributes) {
                if (!isTargetAllowed(pool, rules, a.id)) continue;
                const base = Number(unit.attributes?.[a.id] ?? a.default ?? 10);
                const after = Number(sim.attributes?.[a.id] ?? base);
                rows.push({ id: a.id, label: `${a.id}${a.label && a.label !== a.id ? ` · ${a.label}` : ''}`, base, after, steps: pending[a.id] || 0, hint: `${a.max !== null ? `max ${a.max} · ` : ''}next costs ${stepCost(pool, sim, rules, after)}` });
            }
        } else {
            const have = new Set((unit.skills || []).map(s => skillName(s).toLowerCase()));
            const cap = skillRankCap(pool, sim, rules);
            for (const s of unit.skills || []) {
                const name = skillName(s);
                if (!name || !isTargetAllowed(pool, rules, name)) continue;
                const ranks = Number(sim.progression?.ranks?.[name.toLowerCase()]) || 0;
                const base = Number(typeof s === 'object' ? s.bonus : 0) || 0;
                const simSkill = (sim.skills || []).find(x => skillName(x).toLowerCase() === name.toLowerCase());
                const after = Number(simSkill?.bonus ?? base) || 0;
                rows.push({ id: name, label: name, base, after, steps: pending[name] || 0, signed: true, hint: `${ranks} bought${cap !== null ? ` / ${cap}` : ''} · next costs ${stepCost(pool, sim, rules, ranks)}` });
            }
            if (pool.trainCost !== null) {
                for (const name of rules.skills) {
                    if (have.has(name.toLowerCase()) || !isTargetAllowed(pool, rules, name)) continue;
                    const simSkill = (sim.skills || []).find(x => skillName(x).toLowerCase() === name.toLowerCase());
                    rows.push({ id: name, label: `${name} (untrained)`, base: null, after: simSkill ? Number(simSkill.bonus) || 0 : null, steps: pending[name] || 0, signed: true, hint: `train ${pool.trainCost} + rank cost` });
                }
            }
        }
        const fmt = (v, signed) => (v === null ? '—' : (signed && v >= 0 ? `+${v}` : String(v)));
        return rows.map(r => `
            <div class="gf-alloc-row">
                <div class="gf-alloc-name"><strong>${esc(r.label)}</strong><div class="gf-muted-sm" style="margin-top:0;">${esc(r.hint)}</div></div>
                <div class="gf-alloc-val">${fmt(r.base, r.signed)}${r.steps ? ` → <strong style="color:var(--gf-good);">${fmt(r.after, r.signed)}</strong>` : ''}</div>
                <div class="gf-alloc-btns">
                    <button type="button" class="gf-btn gf-alloc-step" data-pool="${esc(pool.id)}" data-t="${esc(r.id)}" data-d="-1" ${r.steps ? '' : 'disabled'} aria-label="Lower ${esc(r.id)}">−</button>
                    <button type="button" class="gf-btn gf-alloc-step" data-pool="${esc(pool.id)}" data-t="${esc(r.id)}" data-d="1" ${canStepUp(unit, rules, draft, pool.id, r.id) ? '' : 'disabled title="At its cap"'} aria-label="Raise ${esc(r.id)}">+</button>
                </div>
            </div>
        `).join('') || `<div class="gf-empty">${simResult ? '' : 'Nothing this pool can raise.'}</div>`;
    }

    function render() {
        const { rules, units, unit } = current();
        const active = isProgressionActive(rules);
        let body = '';
        let canConfirm = false;

        if (!active) {
            body = '<div class="gf-empty">Point allocation is off for this game system. Turn it on in ⚙ Customize System → Point Allocation.</div>';
        } else {
            const { sim, results } = simulate(unit, rules, draft);
            const errors = Object.values(results).flatMap(r => (r.ok ? [] : r.errors));
            canConfirm = Object.keys(results).length > 0 && !errors.length;
            const p = unit.progression;

            body = `
                ${units.length > 1 ? `<div class="gf-chips">${units.map(([k, u]) => `<button type="button" class="gf-btn-xs ${k === activeKey ? 'gf-btn-primary' : ''} gf-alloc-unit" data-k="${esc(k)}">${esc(u.name || k)}${totalUnspent(u, rules) ? ` (${totalUnspent(u, rules)})` : ''}</button>`).join('')}</div>` : ''}
                ${hasRetroactiveGrantAvailable(unit, rules) ? `
                    <div class="gf-card">
                        <div class="gf-muted-sm" style="margin-top:0;">This character started using point allocation at Lv.${p.baseLevel}. You can grant the points for earlier levels${rules.pools.some(pl => pl.atCreation > 0) ? ' and the creation budget' : ''} once.</div>
                        <button type="button" class="gf-btn-xs gf-btn-primary gf-alloc-retro" style="margin-top:6px;">Grant points for levels already gained</button>
                    </div>` : ''}
                ${rules.pools.map(pool => {
                    const have = poolBalance(unit, pool);
                    const cost = results[pool.id]?.cost || 0;
                    const left = have - (results[pool.id] ? cost : 0);
                    const unitLabel = isCurrencyPool(pool) ? ` ${rules.currencyLabel || 'IP'}` : '';
                    const badge = left < 0 ? `need ${cost}, have ${have}${unitLabel}` : `${left} / ${have}${unitLabel} left`;
                    return `
                        <div class="gf-section-label">${esc(pool.label)} <span class="gf-badge" ${left < 0 ? 'style="color:var(--gf-danger);"' : ''}>${badge}</span>${pool.maxPerLevel !== null ? ` <span class="gf-muted-sm">max +${pool.maxPerLevel} per ${pool.target === 'skills' ? 'skill' : 'stat'} per level</span>` : ''}</div>
                        ${poolRows(pool, unit, rules, sim, results[pool.id])}
                    `;
                }).join('')}
                ${errors.length ? `<div class="gf-card" style="color:var(--gf-danger);">${errors.map(esc).join('<br/>')}</div>` : ''}
                ${flash ? `<div class="gf-muted-sm" style="color:var(--gf-good);">${esc(flash)}</div>` : ''}
                ${p.ledger.length ? `
                    <div class="gf-section-label">History</div>
                    ${p.ledger.slice(-6).reverse().map(e => `<div class="gf-muted-sm" style="margin-top:0;">Lv.${e.level}: ${esc(describeLedgerEntry(e, getPool(rules, e.pool)))} (${e.cost} pt)</div>`).join('')}
                    ${rules.respec ? `<button type="button" class="gf-btn-xs gf-alloc-respec" style="margin-top:6px;">${respecArmed ? 'Click again to refund everything' : '↺ Respec (refund all)'}</button>` : ''}
                ` : ''}
                <details class="gf-alloc-gm" style="margin-top:10px;">
                    <summary class="gf-muted-sm">GM: grant or remove points</summary>
                    <div class="gf-form-inline" style="margin-top:6px;">
                        <select class="gf-input gf-alloc-gm-pool">${rules.pools.map(pl => `<option value="${esc(pl.id)}">${esc(pl.label)}</option>`).join('')}</select>
                        <input type="number" class="gf-input gf-alloc-gm-amt" value="1" style="width:70px;" />
                        <button type="button" class="gf-btn-xs gf-alloc-gm-go">Apply</button>
                    </div>
                </details>
            `;
        }

        backdrop.innerHTML = `
            <div class="gf-modal gf-modal-sm">
                <div class="gf-modal-header">
                    <strong><i class="fa-solid fa-star" aria-hidden="true"></i> Allocate Points — ${esc(unit.name || 'Hero')} (Lv.${esc(unit.level || 1)})</strong>
                    <button type="button" class="gf-icon-btn gf-alloc-close"><i class="fa-solid fa-xmark" aria-hidden="true"></i></button>
                </div>
                <div class="gf-modal-body">${body}</div>
                ${active ? `
                <div class="gf-modal-footer gf-alloc-footer">
                    <button type="button" class="gf-btn gf-alloc-reset" ${Object.keys(draft).length ? '' : 'disabled'}>Reset</button>
                    <button type="button" class="gf-btn gf-btn-primary gf-alloc-confirm" ${canConfirm ? '' : 'disabled'}>Confirm</button>
                </div>` : ''}
            </div>
        `;
        bind();
    }

    function bind() {
        backdrop.querySelector('.gf-alloc-close')?.addEventListener('click', () => backdrop.remove());
        backdrop.querySelectorAll('.gf-alloc-unit').forEach(b => b.addEventListener('click', () => {
            activeKey = b.dataset.k;
            draft = {};
            respecArmed = false;
            flash = '';
            render();
        }));
        backdrop.querySelectorAll('.gf-alloc-step').forEach(b => b.addEventListener('click', () => {
            const pool = b.dataset.pool;
            const t = b.dataset.t;
            const next = Math.max(0, (draft[pool]?.[t] || 0) + Number(b.dataset.d));
            draft[pool] = { ...(draft[pool] || {}), [t]: next };
            if (!next) delete draft[pool][t];
            if (!Object.keys(draft[pool]).length) delete draft[pool];
            flash = '';
            render();
        }));
        backdrop.querySelector('.gf-alloc-reset')?.addEventListener('click', () => { draft = {}; render(); });
        backdrop.querySelector('.gf-alloc-confirm')?.addEventListener('click', () => {
            const spends = Object.entries(draft).map(([pool, changes]) => ({ unit: activeKey, pool, changes }));
            if (!spends.length) return;
            const { unit, rules } = current();
            const { results } = simulate(unit, rules, draft);
            const summary = Object.values(results).map(r => r.summary).filter(Boolean).join('; ');
            record({ spendPoints: spends }, `${unit.name || 'Hero'}: ${summary || 'Spent points'}`);
            draft = {};
            flash = `Confirmed: ${summary}`;
            render();
        });
        backdrop.querySelector('.gf-alloc-retro')?.addEventListener('click', () => {
            record({ grantRetroactive: { unit: activeKey } }, 'Granted points for earlier levels');
            render();
        });
        backdrop.querySelector('.gf-alloc-respec')?.addEventListener('click', () => {
            if (!respecArmed) { respecArmed = true; render(); return; }
            respecArmed = false;
            draft = {};
            record({ respec: { unit: activeKey } }, 'Respec: refunded all points');
            flash = 'All purchases refunded.';
            render();
        });
        backdrop.querySelector('.gf-alloc-gm-go')?.addEventListener('click', () => {
            const pool = backdrop.querySelector('.gf-alloc-gm-pool')?.value;
            const amount = Math.trunc(Number(backdrop.querySelector('.gf-alloc-gm-amt')?.value) || 0);
            if (!pool || !amount) return;
            if (isCurrencyPool(getPool(current().rules, pool))) {
                if (amount <= 0) return;
                record({ awardXp: { amount, unit: activeKey } }, `GM granted ${amount} ${current().rules.currencyLabel || 'IP'}`);
                flash = `Granted ${amount} ${current().rules.currencyLabel || 'IP'}.`;
                render();
                return;
            }
            record({ grantPoints: { unit: activeKey, pool, amount, reason: 'GM adjustment' } }, `GM ${amount > 0 ? 'granted' : 'removed'} ${Math.abs(amount)} point(s)`);
            flash = `${amount > 0 ? 'Granted' : 'Removed'} ${Math.abs(amount)} point(s).`;
            render();
        });
    }

    backdrop.addEventListener('click', (e) => { if (e.target === backdrop) backdrop.remove(); });
    document.body.appendChild(backdrop);
    render();
}
