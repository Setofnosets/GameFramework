/**
 * RPG panel helpers for advancement profiles:
 * - XP / level line and level badge that follow the system's labels, mode and tiers
 * - "Skills" sub-tab (improve-by-use progress, Improve button, Spend Points for currency pools)
 * - progress underline + ready dot for the Sheet tab's skill chips
 * Every change is recorded as a journaled user edit (swipe / undo safe). The d100 for 'roll'
 * resolution is rolled here, on the user side, and stored in the edit.
 */

import {
    isClassicAdvancement,
    isCurrencyMode,
    hasCharacterLevels,
    skillGrowthByUse,
    atLevelCap,
    xpProgress,
    formatLevelWithTier,
    tierForLevel,
} from '../core/rulesets/advancement.js';
import { skillGrowthRows, growthRankCap, skillChipGrowth, improveRollTarget } from '../core/rulesets/skill-growth.js';
import { isProgressionActive, isCurrencyPool } from '../core/rulesets/progression.js';
import { cryptoRandomInt } from '../core/dice/dice.js';
import { canApplyLevelUp } from '../modules/rpg-sheet-advancement.js';

function esc(s) {
    return String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

/** Badge text for the sheet title: "Lv.3" (classic), "Level 5 · Heroic", '' for skill-based. */
export function levelBadgeText(unit, adv) {
    const lvl = Number(unit?.level) || 1;
    if (!adv || isClassicAdvancement(adv)) return `Lv.${lvl}`;
    if (!hasCharacterLevels(adv) && adv.mode !== 'none') return '';
    return formatLevelWithTier(adv, lvl);
}

/** The XP / currency line (with a thin progress bar outside the classic profile). */
export function xpLineHtml(unit, adv) {
    if (!adv || isClassicAdvancement(adv)) {
        return `<div class="gf-kv"><span>XP</span><span>${unit?.xp ?? 0}/${unit?.xpToNext ?? 100}</span></div>`;
    }
    if (isCurrencyMode(adv)) {
        return `<div class="gf-kv"><span>${esc(adv.currencyLabel)}</span><strong>${Math.max(0, Number(unit?.xp) || 0)}</strong></div>`;
    }
    if (adv.mode === 'milestone') {
        const t = tierForLevel(adv, unit?.level);
        return `<div class="gf-kv"><span>Advancement</span><span>Milestones${t ? ` · ${esc(t.name)}` : ''}${atLevelCap(adv, unit?.level) ? ' · MAX' : ''}</span></div>`;
    }
    if (adv.mode !== 'xp_levels') return '';
    if (atLevelCap(adv, unit?.level)) {
        return `<div class="gf-kv"><span>${esc(adv.xpLabel)}</span><span>MAX (${esc(formatLevelWithTier(adv, unit?.level))})</span></div>`;
    }
    const p = xpProgress(unit || {}, adv);
    const text = adv.counting === 'cumulative'
        ? `${Math.max(0, Number(unit?.xp) || 0)} / ${unit?.xpToNext ?? '—'}`
        : `${p.cur}/${p.need}`;
    return `<div class="gf-kv"><span>${esc(adv.xpLabel)}</span><span>${esc(text)}</span></div>
        <div class="gf-meter-track gf-xp-track" aria-hidden="true"><div class="gf-meter-fill" style="width:${p.pct}%"></div></div>`;
}

/** Apply Level-Up button for a unit (`data-k` = unit key). */
export function levelUpButtonHtml(unit, adv, key = 'pc') {
    const show = adv ? canApplyLevelUp(unit, adv) : Boolean(unit?.pendingLevelUp);
    if (!show) return '';
    return `<button type="button" class="gf-btn-xs gf-btn-primary ${key === 'pc' ? 'gf-levelup-btn' : 'gf-party-levelup-btn'}" data-k="${esc(key)}"><i class="fa-solid fa-star" aria-hidden="true"></i> Apply Level-Up</button>`;
}

/** Extra class/style + tooltip meta for a Sheet-tab skill chip ({ cls, style, meta, dot }). */
export function skillChipDecor(unit, adv, name) {
    const g = skillChipGrowth(unit, adv, name);
    if (!g) return { cls: '', style: '', meta: '', dot: '' };
    return {
        cls: ' gf-skill-chip',
        style: ` style="--gf-skill-pct:${g.progress}%;"`,
        meta: g.ready ? 'Ready to improve' : `Growth ${g.progress}/100`,
        dot: g.ready ? '<span class="gf-skill-ready-dot" aria-label="Ready to improve"></span>' : '',
    };
}

/**
 * Renders the Skills sub-tab into `sub`. `ctx`: { runtime, state, adv, progRules, unitKey, setUnitKey, rerender }.
 */
export function renderSkillsSubtab(sub, { runtime, state, adv, progRules, unitKey = 'pc', setUnitKey, openAllocation }) {
    const units = [['pc', state?.pc], ...Object.entries(state?.party || {})].filter(([, u]) => u);
    const key = units.some(([k]) => k === unitKey) ? unitKey : 'pc';
    const unit = units.find(([k]) => k === key)?.[1] || {};
    const byUse = skillGrowthByUse(adv);
    const cap = growthRankCap(unit, adv, progRules);
    const rows = skillGrowthRows(unit, adv, { rankCap: cap });
    const currencyPools = isProgressionActive(progRules) ? (progRules.pools || []).filter(p => isCurrencyPool(p)) : [];
    const res = adv.skillGrowth?.resolution || 'confirm';

    sub.innerHTML = `
        ${units.length > 1 ? `<div class="gf-chips">${units.map(([k, u]) => `<button type="button" class="gf-btn-xs ${k === key ? 'gf-btn-primary' : ''} gf-skill-unit" data-k="${esc(k)}">${esc(u.name || k)}</button>`).join('')}</div>` : ''}
        ${isCurrencyMode(adv) ? `
            <div class="gf-card">
                <div class="gf-kv"><span>${esc(adv.currencyLabel)}</span><strong>${Math.max(0, Number(unit.xp) || 0)}</strong></div>
                ${currencyPools.length ? `<button type="button" class="gf-btn-xs gf-btn-primary gf-skill-spend" data-k="${esc(key)}"><i class="fa-solid fa-star" aria-hidden="true"></i> Spend ${esc(adv.currencyLabel)}</button>` : '<div class="gf-muted-sm">No point pool spends this currency yet (⚙ Customize System → Point Allocation → Spends).</div>'}
            </div>` : ''}
        ${byUse ? `
            <div class="gf-section-label">Skill growth${cap !== null ? ` <span class="gf-muted-sm">max ${cap} ranks</span>` : ''} <span class="gf-muted-sm">${esc(res === 'roll' ? 'improve: roll d100 over the value' : res === 'auto' ? 'improves automatically' : 'press Improve when ready')}</span></div>
            ${rows.length ? rows.map(r => `
                <div class="gf-skill-row${r.ready ? ' gf-skill-row-ready' : ''}">
                    <div class="gf-skill-row-head">
                        <strong>${esc(r.name)}</strong>
                        <span class="gf-badge">${r.bonus >= 0 ? '+' : ''}${r.bonus}</span>
                        ${r.ranks ? `<span class="gf-muted-sm">${r.ranks} rank${r.ranks === 1 ? '' : 's'}</span>` : ''}
                        ${r.tier ? `<span class="gf-badge">${esc(r.tier)}</span>` : ''}
                        ${r.atCap ? '<span class="gf-muted-sm">at cap</span>' : ''}
                        ${r.ready && !r.atCap ? `<button type="button" class="gf-btn-xs gf-btn-primary gf-skill-improve" data-k="${esc(key)}" data-s="${esc(r.name)}">${res === 'roll' ? `Roll to improve (> ${improveRollTarget(unit, adv, r.name)})` : 'Improve'}</button>` : ''}
                    </div>
                    <div class="gf-meter-track" title="${r.progress}/100"><div class="gf-meter-fill" style="width:${r.progress}%"></div></div>
                </div>
            `).join('') : '<div class="gf-empty">No skills on this sheet yet.</div>'}
            ${(unit.skillGrowth?.recent || []).length ? `<details style="margin-top:6px;"><summary class="gf-muted-sm">Recent growth</summary>${unit.skillGrowth.recent.slice(-6).reverse().map(e => `<div class="gf-muted-sm" style="margin-top:0;">${esc(e.skill)} ${e.delta ? `+${e.delta}` : ''}${e.reason ? ` — ${esc(e.reason)}` : ''}</div>`).join('')}</details>` : ''}
        ` : ''}
    `;

    sub.querySelectorAll('.gf-skill-unit').forEach(b => b.addEventListener('click', () => setUnitKey?.(b.dataset.k)));
    sub.querySelector('.gf-skill-spend')?.addEventListener('click', () => openAllocation?.(key));
    sub.querySelectorAll('.gf-skill-improve').forEach(b => b.addEventListener('click', () => {
        const skill = b.dataset.s;
        const imp = { unit: b.dataset.k, skill };
        let summary = `Improved ${skill}`;
        if (res === 'roll') {
            imp.roll = cryptoRandomInt(1, 100);
            summary = `Improve roll for ${skill}: ${imp.roll}`;
        }
        runtime.store.recordUserEdit('rpgSheet', { delta: { improveSkill: imp }, summary });
        runtime.refreshAllUi?.();
    }));
}
