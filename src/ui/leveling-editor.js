/**
 * Ruleset Builder "Leveling" section: edits the schema's `advancement` block (mode, labels, cap,
 * curve, counting, level-up flow, tiers, per-level grants, XP sources / sizes / pacing, party XP,
 * skill growth, effective level) with presets and a level table preview.
 * A schema with no block uses the classic profile; the block is only written once something is
 * changed here (or a preset is loaded).
 */

import {
    normalizeAdvancement,
    serializeAdvancement,
    getAdvancementPreset,
    ADVANCEMENT_PRESETS,
    ADVANCEMENT_MODES,
    CURVE_TYPES,
    XP_SIZES,
    PARTY_XP_MODES,
    SKILL_RESOLUTIONS,
    buildLevelTable,
    validateAdvancementConfig,
    hasCharacterLevels,
    formatLevel,
} from '../core/rulesets/advancement.js';
import { buildProgressionRules, computePoolGrantForLevel, normalizeProgression } from '../core/rulesets/progression.js';
import { STARTER_CLASSES } from '../core/rulesets/classes.js';
import { RULESET_PACKS } from '../core/rulesets/rulesets.js';

function esc(s) {
    return String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

const MODE_LABELS = {
    xp_levels: 'XP & levels',
    milestone: 'Milestone (story level-ups, no XP)',
    skill_based: 'Skill-based (no character level)',
    none: 'None (no advancement)',
};
const PARTY_LABELS = {
    shared: 'Shared: everyone gets the full award',
    split: 'Split between party members',
    pc_only: 'PC only (party levels follow the PC)',
    off: 'Off (party levels are manual)',
};
const RESOLUTION_LABELS = {
    auto: 'Auto: rank up at 100',
    confirm: 'Confirm: player presses Improve',
    roll: 'Roll: d100 over the current value to gain',
};

/** Loads a template's advancement preset (and currency pools for skill-based presets) onto a draft. */
export function applyAdvancementPreset(draft, presetId) {
    const p = getAdvancementPreset(presetId);
    if (!p || !draft) return false;
    draft.advancement = p.advancement;
    if (p.progressionPools?.length) {
        const cur = normalizeProgression(draft.progression);
        draft.progression = normalizeProgression({ ...cur, enabled: true, pools: p.progressionPools });
    }
    return true;
}

/** Errors for the Save button ({} when valid). */
export function advancementErrors(draft) {
    if (!draft?.advancement) return {};
    return validateAdvancementConfig(normalizeAdvancement(draft.advancement), (draft.attributes || []).map(a => a.id));
}

function tiersToText(tiers) {
    return (tiers || []).map(t => `${t.name}: ${t.from}-${t.to}`).join('\n');
}

function textToTiers(text) {
    return String(text || '').split('\n').map(line => {
        const m = line.match(/^\s*(.+?)\s*:\s*(\d+)\s*(?:-\s*(\d+))?\s*$/);
        return m ? { name: m[1], from: Number(m[2]), to: Number(m[3] || m[2]) } : null;
    }).filter(Boolean);
}

function resourcesToText(map) {
    return Object.entries(map || {}).map(([k, v]) => `${k} = ${v}`).join('\n');
}

function textToResources(text) {
    const out = {};
    for (const line of String(text || '').split('\n')) {
        const m = line.match(/^\s*([A-Za-z0-9_ -]+?)\s*=\s*(.+?)\s*$/);
        if (m) out[m[1]] = m[2];
    }
    return out;
}

function setPath(obj, path, value) {
    const parts = path.split('.');
    let cur = obj;
    for (let i = 0; i < parts.length - 1; i++) {
        if (!cur[parts[i]] || typeof cur[parts[i]] !== 'object') cur[parts[i]] = {};
        cur = cur[parts[i]];
    }
    cur[parts[parts.length - 1]] = value;
}

function levelTablePreview(adv, draft, unit) {
    if (!hasCharacterLevels(adv)) return '';
    let statRules = null;
    try { statRules = buildProgressionRules(draft); } catch { statRules = null; }
    const pools = statRules?.enabled ? (statRules.pools || []).filter(p => p.source !== 'currency') : [];
    const cls = STARTER_CLASSES[unit?.classId];
    const sample = { level: 1, attributes: {}, ...(unit || {}) };
    const rows = buildLevelTable(adv, {
        unit: sample,
        statRules,
        maxRows: 20,
        poolGrant: (lvl) => pools.map(p => {
            const n = computePoolGrantForLevel(p, { ...sample, level: lvl }, statRules, lvl);
            return n ? `+${n} ${p.label}` : '';
        }).filter(Boolean).join(', '),
        features: (lvl) => (cls?.milestones || []).filter(m => m.level === lvl).flatMap(m => m.features || []).join(', '),
    });
    if (!rows.length) return '';
    const showXp = adv.mode === 'xp_levels';
    const showProf = Boolean(adv.grants.profBonus);
    const res = Object.keys(adv.grants.resourcesPerLevel || {});
    return `
        <details class="gf-lvl-preview" open>
            <summary class="gf-muted-sm">Level table preview${cls ? ` (features for ${esc(cls.name)})` : ''}${adv.levelCap !== null && adv.levelCap - adv.startLevel + 1 > rows.length ? ` — first ${rows.length} of ${adv.levelCap - adv.startLevel + 1} levels` : ''}</summary>
            <div style="overflow-x:auto;">
            <table class="gf-table" style="width:100%;border-collapse:collapse;font-size:0.88em;">
                <thead><tr>
                    <th style="text-align:left;">Level</th>
                    ${showXp ? `<th style="text-align:right;">${esc(adv.xpLabel)} total</th><th style="text-align:right;">Step</th>` : ''}
                    <th style="text-align:right;">HP</th>
                    ${adv.grants.willpowerPerLevel ? '<th style="text-align:right;">WP</th>' : ''}
                    ${res.map(r => `<th style="text-align:right;">${esc(r)}</th>`).join('')}
                    ${showProf ? '<th style="text-align:right;">Prof</th>' : ''}
                    <th style="text-align:left;">Points</th>
                    <th style="text-align:left;">Features</th>
                </tr></thead>
                <tbody>
                    ${rows.map(r => `<tr>
                        <td>${esc(r.label)}</td>
                        ${showXp ? `<td style="text-align:right;">${r.xpTotal ?? ''}</td><td style="text-align:right;">${r.xpStep ?? '—'}</td>` : ''}
                        <td style="text-align:right;">${r.hp ? `+${r.hp}` : '—'}</td>
                        ${adv.grants.willpowerPerLevel ? `<td style="text-align:right;">${r.willpower ? `+${r.willpower}` : '—'}</td>` : ''}
                        ${res.map(id => `<td style="text-align:right;">${r.resources[id] ? `+${r.resources[id]}` : '—'}</td>`).join('')}
                        ${showProf ? `<td style="text-align:right;">+${r.prof}</td>` : ''}
                        <td>${esc(r.points || '')}</td>
                        <td>${esc(r.features || '')}</td>
                    </tr>`).join('')}
                </tbody>
            </table>
            </div>
            <div class="gf-muted-sm">HP sample uses ${unit?.name ? esc(unit.name) : 'the current PC'}'s stats${unit?.classId ? '' : ' (hit die from the sheet)'}; the game evaluates each level when it is reached.</div>
        </details>`;
}

/** HTML for the Leveling section. `unit` (optional) feeds the preview's sample stats. */
export function levelingSectionHtml(draft, { unit = null } = {}) {
    const isClassic = !draft?.advancement;
    const adv = normalizeAdvancement(draft?.advancement);
    const errs = advancementErrors(draft);
    const err = (k) => (errs[k] ? `<div class="gf-muted-sm" style="color:var(--gf-danger);">${esc(errs[k])}</div>` : '');
    const bad = (k) => (errs[k] ? 'style="border-color:var(--gf-danger);"' : '');
    const inp = (path, label, val, opts = {}) => `
        <div class="gf-form-row"><label>${label}</label>
            <input class="gf-input rb-adv-f ${opts.code ? 'gf-code' : ''}" data-path="${path}" data-kind="${opts.kind || 'str'}" ${opts.type ? `type="${opts.type}"` : ''} ${opts.step ? `step="${opts.step}"` : ''} value="${esc(val ?? '')}" placeholder="${esc(opts.ph || '')}" ${bad(path)} />
            ${err(path)}
        </div>`;
    const sel = (path, label, val, options, labels = {}) => `
        <div class="gf-form-row"><label>${label}</label>
            <select class="gf-input rb-adv-f" data-path="${path}" data-kind="str">
                ${options.map(o => `<option value="${esc(o)}" ${o === val ? 'selected' : ''}>${esc(labels[o] || o)}</option>`).join('')}
            </select>
        </div>`;
    const chk = (path, label, val) => `<label class="gf-toggle-row"><input type="checkbox" class="rb-adv-f" data-path="${path}" data-kind="bool" ${val ? 'checked' : ''} /><span>${label}</span></label>`;

    const levels = hasCharacterLevels(adv);
    const xpLevels = adv.mode === 'xp_levels';
    const skillBased = adv.mode === 'skill_based';
    const earns = xpLevels || (skillBased && adv.skillGrowth.currency);
    const c = adv.curve;
    const units = adv.xp.sizeUnit === 'percent' ? '% of the level requirement' : (skillBased ? adv.currencyLabel : adv.xpLabel);

    return `
        <div class="gf-section-label">Leveling ${isClassic ? '<span class="gf-badge">Classic default</span>' : ''}</div>
        <div class="gf-chips">
            <span class="gf-muted-sm">Presets:</span>
            ${Object.entries(ADVANCEMENT_PRESETS).map(([id, p]) => `<button type="button" class="gf-btn-xs rb-adv-preset" data-id="${esc(id)}" title="${esc(p.label)}">${esc(RULESET_PACKS[id]?.name || id)}</button>`).join('')}
            <button type="button" class="gf-btn-xs rb-adv-classic" title="100 XP, x1.5 per level, reset, confirm, no cap">Classic</button>
        </div>
        ${isClassic ? '<div class="gf-muted-sm">Classic: 100 XP to level 2, x1.5 each level, XP resets each level, player confirms level-ups, no cap, only the PC earns XP. Change anything below to customize.</div>' : ''}
        <div class="gf-form-grid">
            ${sel('mode', 'Mode', adv.mode, ADVANCEMENT_MODES, MODE_LABELS)}
            ${xpLevels ? inp('xpLabel', 'XP label', adv.xpLabel, { ph: 'XP' }) : ''}
            ${levels ? inp('levelLabel', 'Level label', adv.levelLabel, { ph: 'Lv.' }) : ''}
            ${skillBased ? inp('currencyLabel', 'Currency label', adv.currencyLabel, { ph: 'IP' }) : ''}
            ${levels ? inp('startLevel', 'Start level', adv.startLevel, { type: 'number', kind: 'num' }) : ''}
            ${levels ? inp('levelCap', 'Level cap (blank = none)', adv.levelCap, { type: 'number', kind: 'nullnum' }) : ''}
        </div>

        ${xpLevels ? `
            <div class="gf-form-grid">
                ${sel('curve.type', 'XP curve', c.type, CURVE_TYPES, { geometric: 'Geometric (base x multiplier)', table: 'Table (total XP per level)', formula: 'Formula (XP for the next level)' })}
                ${sel('counting', 'Counting', adv.counting, ['reset', 'cumulative'], { reset: 'Reset each level', cumulative: 'Cumulative total' })}
                ${sel('levelUp', 'Level-up', adv.levelUp, ['confirm', 'auto'], { confirm: 'Player confirms', auto: 'Automatic' })}
                ${c.type === 'geometric' ? `${inp('curve.base', 'Base (XP to level 2)', c.base, { type: 'number', kind: 'num' })}${inp('curve.multiplier', 'Multiplier per level', c.multiplier, { type: 'number', kind: 'num', step: '0.05' })}` : ''}
                ${c.type === 'formula' ? inp('curve.formula', 'XP from level to level + 1', c.formula, { code: true, ph: 'round(100 * pow(level, 1.5))' }) : ''}
            </div>
            ${c.type === 'table' ? `
                <div class="gf-form-row"><label>Total XP to reach level ${adv.startLevel + 1}, ${adv.startLevel + 2}, ... (comma list)</label>
                    <textarea class="gf-input gf-code rb-adv-f" data-path="curve.table" data-kind="list" rows="2" ${bad('curve.table')}>${esc(c.table.join(', '))}</textarea>${err('curve.table')}
                </div>` : ''}
        ` : ''}
        ${adv.mode === 'milestone' ? `<div class="gf-form-grid">${sel('levelUp', 'Level-up', adv.levelUp, ['confirm', 'auto'], { confirm: 'Player confirms the proposal', auto: 'Apply proposals at once' })}</div>` : ''}

        ${levels ? `
            <div class="gf-form-row"><label>Named tiers (one per line: <code>Name: from-to</code>)</label>
                <textarea class="gf-input rb-adv-f" data-path="tiers" data-kind="tiers" rows="2" placeholder="Heroic: 1-4">${esc(tiersToText(adv.tiers))}</textarea>
            </div>
            <div class="gf-muted-sm">What each level grants. Formulas can use <code>level</code>, stats, <code>mod.STAT</code>, <code>hitDie</code> (class hit die average), <code>hitDieMax</code>; functions min, max, floor, ceil, round, clamp, pow. <code>prof</code> is also available in derived formulas.</div>
            <div class="gf-form-grid">
                ${inp('grants.hpPerLevel', 'HP per level', adv.grants.hpPerLevel, { code: true, ph: 'hitDie + mod.CON' })}
                ${inp('grants.willpowerPerLevel', 'Willpower per level', adv.grants.willpowerPerLevel, { code: true, ph: '' })}
                ${inp('grants.profBonus', 'Proficiency bonus (prof)', adv.grants.profBonus, { code: true, ph: '2 + floor((level - 1) / 4)' })}
            </div>
            <div class="gf-form-row"><label>Resources per level (one per line: <code>pool_id = formula</code>)</label>
                <textarea class="gf-input gf-code rb-adv-f" data-path="grants.resourcesPerLevel" data-kind="resources" rows="2" placeholder="qi = 10">${esc(resourcesToText(adv.grants.resourcesPerLevel))}</textarea>
            </div>
        ` : ''}

        ${earns ? `
            <div class="gf-muted-sm" style="margin-top:6px;"><strong>Earning ${esc(skillBased ? adv.currencyLabel : adv.xpLabel)}</strong></div>
            <div class="gf-mod-grid">
                ${chk('xp.sources.clerk', 'Story deeds (Clerk awards sizes)', adv.xp.sources.clerk)}
                ${chk('xp.sources.combat', 'Combat victories (by enemy tier)', adv.xp.sources.combat)}
                ${chk('xp.sources.quests', 'Quest completion', adv.xp.sources.quests)}
                ${chk('xp.sources.bench', 'Bench missions', adv.xp.sources.bench)}
            </div>
            <div class="gf-form-grid">
                ${sel('xp.pacing', 'Pacing', adv.xp.pacing, ['slow', 'normal', 'fast'], { slow: 'Slow (x0.5)', normal: 'Normal', fast: 'Fast (x1.5)' })}
                ${sel('xp.sizeUnit', 'Award sizes are', adv.xp.sizeUnit, ['percent', 'absolute'], { percent: '% of the level requirement', absolute: 'Flat amounts' })}
                ${XP_SIZES.map(sz => inp(`xp.sizes.${sz}`, `${sz[0].toUpperCase()}${sz.slice(1)} (${esc(units)})`, adv.xp.sizes[sz], { type: 'number', kind: 'num' })).join('')}
                ${adv.xp.sources.quests ? sel('xp.questDefault', 'Quest reward when unset', adv.xp.questDefault, XP_SIZES) : ''}
            </div>
        ` : ''}
        ${adv.mode !== 'none' ? `<div class="gf-form-grid">${sel('partyXp', 'Party XP', adv.partyXp, PARTY_XP_MODES, PARTY_LABELS)}</div>` : ''}

        ${adv.mode !== 'none' ? `
            <div class="gf-muted-sm" style="margin-top:6px;"><strong>Skill growth</strong></div>
            <div class="gf-mod-grid">
                ${skillBased ? chk('skillGrowth.currency', `Spend earned ${esc(adv.currencyLabel)} on point pools (set pools to "Spends: earned ${esc(adv.currencyLabel)}")`, adv.skillGrowth.currency) : ''}
                ${chk('skillGrowth.byUse', 'Improve skills by use (progress 0-100 per skill)', adv.skillGrowth.byUse)}
                ${adv.skillGrowth.byUse ? chk('skillGrowth.tierNames', 'Show tier names (Novice ... Mastered)', adv.skillGrowth.tierNames) : ''}
            </div>
            ${adv.skillGrowth.byUse ? `
                <div class="gf-form-grid">
                    ${sel('skillGrowth.resolution', 'At 100 progress', adv.skillGrowth.resolution, SKILL_RESOLUTIONS, RESOLUTION_LABELS)}
                    ${inp('skillGrowth.speed', 'Growth speed (0.25-4)', adv.skillGrowth.speed, { type: 'number', kind: 'num', step: '0.25' })}
                    ${adv.skillGrowth.resolution === 'roll' ? inp('skillGrowth.rollScale', 'Roll target = skill bonus x', adv.skillGrowth.rollScale, { type: 'number', kind: 'num' }) : ''}
                    ${inp('skillGrowth.maxRank', 'Max ranks (formula, blank = skill pool cap / none)', adv.skillGrowth.maxRank, { code: true, ph: 'level + 3' })}
                </div>` : ''}
        ` : ''}
        ${skillBased ? `<div class="gf-form-grid">${inp('effectiveLevel', 'Effective level for formulas (blank = 1)', adv.effectiveLevel, { code: true, ph: '1 + floor(totalRanks / 4)' })}</div>
            <div class="gf-muted-sm">Effective level variables: <code>totalRanks</code> (bought + grown skill ranks), <code>pointsEarned</code> (lifetime ${esc(adv.currencyLabel)}), stats and <code>mod.STAT</code>.</div>` : ''}
        ${levelTablePreview(adv, draft, unit)}
        ${levels && adv.levelCap !== null ? `<div class="gf-muted-sm">Cap: ${esc(formatLevel(adv, adv.levelCap))}. XP stops accruing at the cap.</div>` : ''}
    `;
}

/** Wires the Leveling section. `getDraft()` returns the live draft; `rerender()` redraws the builder. */
export function bindLeveling(root, getDraft, rerender) {
    root.querySelectorAll('.rb-adv-preset').forEach(b => b.addEventListener('click', () => {
        if (applyAdvancementPreset(getDraft(), b.dataset.id)) rerender();
    }));
    root.querySelector('.rb-adv-classic')?.addEventListener('click', () => {
        delete getDraft().advancement;
        rerender();
    });
    root.querySelectorAll('.rb-adv-f').forEach(el => el.addEventListener('change', () => {
        const draft = getDraft();
        const adv = serializeAdvancement(normalizeAdvancement(draft.advancement));
        const kind = el.dataset.kind;
        const raw = el.type === 'checkbox' ? el.checked : el.value;
        let v = raw;
        if (kind === 'num') v = raw === '' ? undefined : Number(raw);
        else if (kind === 'nullnum') v = String(raw).trim() === '' ? null : Number(raw);
        else if (kind === 'bool') v = Boolean(raw);
        else if (kind === 'list') v = String(raw).split(/[\s,;]+/).map(Number).filter(n => Number.isFinite(n) && n > 0);
        else if (kind === 'tiers') v = textToTiers(raw);
        else if (kind === 'resources') v = textToResources(raw);
        setPath(adv, el.dataset.path, v);
        // Size defaults follow the unit when it changes.
        if (el.dataset.path === 'xp.sizeUnit') { delete adv.xp.sizes; delete adv.xp.combatTiers; }
        draft.advancement = serializeAdvancement(adv);
        rerender();
    }));
}
