/**
 * Pure HTML builders for the combat board: token bars and status dots, the selected-unit card,
 * the turn-order rail, legal-target highlighting and damage/heal floaters.
 * Kept DOM-free so it can be unit tested in Node.
 */

import {
    previewAction,
    getSkillTargetRole,
    getSkillRange,
    getEffectiveAc,
    describeBudget,
    describeSkillUses,
    isAiControlled,
    isDowned,
} from '../core/combat/combat-engine.js';
import { defaultRow } from '../core/combat/rules.js';

export function esc(s) {
    return String(s ?? '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;');
}

const DEBUFF_RE = /rout|dying|stun|poison|prone|frighten|fear|burn|bleed|restrain|blind|charm|slow|paraly|grappl|weaken|curse|sleep|daze|deafen|surrender|exhaust|silence|taunt|marked|vulnerab/i;
const BUFF_RE = /defend|bless|haste|shield|ward|regen|inspir|rage|barkskin|invis|protect|guard|empower|aura/i;

/** Classifies one status entry for display: label, rounds left, and whether it helps or hurts. */
export function describeStatus(s) {
    if (s == null) return null;
    if (typeof s === 'string') {
        const label = s === 'defending' ? 'Defending' : s;
        const kind = DEBUFF_RE.test(s) ? 'debuff' : BUFF_RE.test(s) ? 'buff' : 'neutral';
        return { label, rounds: null, kind, tip: s === 'defending' ? 'Attacks against them have disadvantage until their next turn' : label };
    }
    const label = String(s.name || s.behavior || 'Effect');
    const parts = [];
    for (const [key, name] of [['acBonus', 'AC'], ['attackBonus', 'to hit'], ['damageBonus', 'damage'], ['damageReduction', 'damage reduction']]) {
        const v = Number(s[key] || 0);
        if (v) parts.push(`${v > 0 ? '+' : ''}${v} ${name}`);
    }
    if (s.dotDice) parts.push(`${s.dotDice} damage each turn`);
    const sum = ['acBonus', 'attackBonus', 'damageBonus', 'damageReduction'].reduce((a, k) => a + Number(s[k] || 0), 0);
    let kind = 'neutral';
    if (s.dotDice || sum < 0 || DEBUFF_RE.test(label) || DEBUFF_RE.test(String(s.behavior || ''))) kind = 'debuff';
    else if (sum > 0 || BUFF_RE.test(label)) kind = 'buff';
    const rounds = s.rounds != null ? Number(s.rounds) : null;
    return {
        label,
        rounds,
        kind,
        tip: [label, parts.join(', '), rounds != null ? `${rounds} round${rounds === 1 ? '' : 's'} left` : ''].filter(Boolean).join(' · '),
    };
}

export function listStatuses(unit) {
    return (unit?.statuses || []).map(describeStatus).filter(Boolean);
}

function pct(cur, max) {
    const m = Math.max(1, Number(max) || 1);
    return Math.max(0, Math.min(100, Math.round((Math.max(0, Number(cur) || 0) / m) * 100)));
}

/** HP severity used for bar colour: ok above 50%, hurt above 25%, critical below. */
export function hpTier(unit) {
    const p = pct(unit?.hp, unit?.maxHp);
    return p > 50 ? 'ok' : p > 25 ? 'hurt' : 'crit';
}

export function barHtml(cur, max, kind = 'hp', { label = '', tier = '' } = {}) {
    const p = pct(cur, max);
    return `<div class="gf-bar gf-bar-${kind}${tier ? ` gf-bar-${tier}` : ''}" role="meter" aria-valuemin="0" aria-valuemax="${Number(max) || 0}" aria-valuenow="${Math.max(0, Number(cur) || 0)}"${label ? ` aria-label="${esc(label)}"` : ''}><span style="width:${p}%"></span></div>`;
}

export function statusChipsHtml(unit, { max = 6 } = {}) {
    const list = listStatuses(unit);
    if (!list.length) return '';
    const shown = list.slice(0, max);
    const more = list.length - shown.length;
    return `<div class="gf-status-row">${shown.map(s => `<span class="gf-status gf-status-${s.kind}" title="${esc(s.tip)}">${esc(s.label)}${s.rounds != null ? ` <small>${s.rounds}</small>` : ''}</span>`).join('')}${more > 0 ? `<span class="gf-status gf-status-neutral">+${more}</span>` : ''}</div>`;
}

/** The token drawn in a grid cell: short name, HP and willpower bars, status dots, turn/target markers. */
export function tokenHtml(board, u, { selected = false, active = false, target = null, floater = null } = {}) {
    const statuses = listStatuses(u);
    const dots = statuses.slice(0, 4).map(s => `<i class="gf-tok-dot gf-status-${s.kind}" title="${esc(s.tip)}"></i>`).join('');
    const classes = [
        'gf-token',
        `gf-side-${u.side}`,
        u.isBoss ? 'gf-token-boss' : '',
        isDowned(u) ? 'gf-token-downed' : '',
        u.dead || (u.defeated && !isDowned(u)) ? 'gf-token-corpse' : '',
        selected ? 'gf-token-selected' : '',
        active ? 'gf-token-active' : '',
        target ? (target.legal ? 'gf-token-legal' : 'gf-token-illegal') : '',
        u.turnDone ? 'gf-token-done' : '',
        u.activeFormId ? 'gf-token-form' : '',
    ].filter(Boolean).join(' ');
    const tipLines = [
        `${u.name} · ${Math.max(0, u.hp)}/${u.maxHp} HP${unitStateLabel(u) ? ` · ${unitStateLabel(u)}` : ''}`,
        u.maxWillpower ? `WP ${u.willpower}/${u.maxWillpower}` : '',
        statuses.length ? statuses.map(s => s.label).join(', ') : '',
        target ? (target.legal ? `Legal target${target.hitPct != null ? ` · ${target.hitPct}% to hit` : ''}` : `Can't target: ${target.reason}`) : '',
    ].filter(Boolean).join('\n');
    const floatHtml = floater
        ? `<span class="gf-floater ${floater > 0 ? 'gf-floater-heal' : 'gf-floater-dmg'}">${floater > 0 ? '+' : ''}${floater}</span>`
        : '';
    return `<span class="${classes}" data-unit-id="${esc(u.id)}" title="${esc(tipLines)}">
        <span class="gf-tok-name">${u.isBoss ? '♛' : ''}${esc(String(u.name || '?').slice(0, 3))}${u.dead ? ' ✝' : ''}</span>
        ${isDowned(u) ? deathSavePipsHtml(u) : ''}
        ${barHtml(u.hp, u.maxHp, 'hp', { tier: hpTier(u), label: `${u.name} HP` })}
        ${u.maxWillpower ? barHtml(u.willpower, u.maxWillpower, 'wp', { label: `${u.name} willpower` }) : ''}
        ${dots ? `<span class="gf-tok-dots">${dots}</span>` : ''}
        ${target?.legal && target.hitPct != null ? `<span class="gf-tok-hit">${target.hitPct}%</span>` : ''}
        ${floatHtml}
    </span>`;
}

/** Short state word for a unit that is out of the fight or close to it. */
export function unitStateLabel(u) {
    if (!u) return '';
    if (u.dead) return 'Dead';
    if (isDowned(u)) return u.stable ? 'Stable' : 'Dying';
    if (u.fled) return 'Fled';
    if (u.brokenReason === 'surrender') return 'Surrendered';
    if (u.defeated) return u.side === 'enemy' ? 'Defeated' : 'Down';
    if (u.observing) return 'Observing';
    return '';
}

/** Death save track: three success pips and three failure pips. */
export function deathSavePipsHtml(u) {
    const ds = u?.deathSaves || { successes: 0, failures: 0 };
    if (u?.stable) return '<span class="gf-ds-pips" title="Stable">stable</span>';
    const pip = (n, i, cls) => `<i class="gf-ds-pip ${i < n ? cls : ''}"></i>`;
    return `<span class="gf-ds-pips" title="Death saves: ${ds.successes} success, ${ds.failures} fail">${[0, 1, 2].map(i => pip(ds.successes, i, 'gf-ds-ok')).join('')}<span class="gf-ds-sep"></span>${[0, 1, 2].map(i => pip(Math.min(3, ds.failures), i, 'gf-ds-fail')).join('')}</span>`;
}

function traitChipsHtml(u) {
    const parts = [
        ...(u.immunities || []).map(t => ['Immune', t, 'buff']),
        ...(u.resistances || []).map(t => ['Resists', t, 'neutral']),
        ...(u.vulnerabilities || []).map(t => ['Weak to', t, 'debuff']),
    ];
    if (!parts.length) return '';
    return `<div class="gf-status-row">${parts.map(([k, t, kind]) => `<span class="gf-status gf-status-${kind}" title="${esc(`${k} ${t} damage`)}">${esc(k)} ${esc(t)}</span>`).join('')}</div>`;
}

function slotSummary(unit) {
    const slots = unit?.spellSlots || {};
    return Object.keys(slots)
        .filter(l => Number(slots[l]?.max) > 0)
        .sort((a, b) => Number(a) - Number(b))
        .map(l => `<span class="gf-slot-pip" title="Level ${esc(l)} spell slots">L${esc(l)} ${Number(slots[l].cur) || 0}/${Number(slots[l].max) || 0}</span>`)
        .join('');
}

/** Side-panel card for one unit: vitals, defences, turn budget, statuses, form, resources and skills. */
export function unitCardHtml(board, u, { heading = '', pinned = false } = {}) {
    if (!u) return '';
    const form = u.activeFormId ? u.formLoadouts?.[u.activeFormId] : null;
    const formLine = form
        ? `${esc(form.name)}${u.formRoundsLeft != null ? ` · ${u.formRoundsLeft} rd left` : form.duration?.mode === 'combat' ? ' · this fight' : ''}`
        : '';
    let ac = u.ac;
    try { ac = getEffectiveAc(board, u); } catch { /* fall back to base AC */ }
    const skills = (u.skillIds || []).map(id => board.skills?.[id]).filter(Boolean);
    const items = (u.items || []).filter(it => it && it.qty > 0);
    const control = u.side === 'enemy' ? `Enemy${u.tier && u.tier !== 'soldier' ? ` · ${u.tier}` : ''}` : isAiControlled(board, u) ? 'Ally (AI)' : 'Ally';
    const state = unitStateLabel(u);
    const passives = (u.passives || []).map(p => (typeof p === 'string' ? (board.skills?.[p]?.name || p) : (p?.name || ''))).filter(Boolean);
    return `<div class="gf-card gf-unit-card gf-unit-card-${esc(u.side)}" data-card-unit="${esc(u.id)}">
        <div class="gf-unit-card-head">
            ${heading ? `<span class="gf-section-label">${esc(heading)}</span>` : ''}
            <strong>${esc(u.name)}</strong>
            <span class="gf-badge">${esc(control)}${u.className ? ` · ${esc(u.className)}` : ''}</span>
            ${state ? `<span class="gf-badge gf-badge-warn">${esc(state)}</span>` : ''}
            ${pinned ? '<button type="button" class="gf-btn-xs gf-unpin-card" title="Stop inspecting">×</button>' : ''}
        </div>
        <div class="gf-kv"><span>HP</span><span>${Math.max(0, u.hp)}/${u.maxHp}</span></div>
        ${barHtml(u.hp, u.maxHp, 'hp', { tier: hpTier(u) })}
        ${u.maxWillpower ? `<div class="gf-kv"><span>Willpower</span><span>${u.willpower}/${u.maxWillpower}</span></div>${barHtml(u.willpower, u.maxWillpower, 'wp')}` : ''}
        <div class="gf-unit-stats">
            <span title="Armor class, including cover and effects">AC ${ac}${ac !== u.ac ? ` <small>(${u.ac} base)</small>` : ''}</span>
            ${board.mode === 'tactical' ? `<span title="Squares per turn">Move ${u.move}</span><span title="Weapon reach in squares">Reach ${u.range}</span>` : ''}
            <span title="Attacks per Strike">${u.attacksPerRound || 1}× APR</span>
            ${u.damage ? `<span title="Weapon damage">${esc(u.damage)}${u.damageType ? ` ${esc(u.damageType)}` : ''}</span>` : ''}
            ${board.mode === 'traditional' ? `<span title="Front row can be hit in melee; the back row is screened while a front-row ally stands">${defaultRow(u) === 'back' ? 'Back row' : 'Front row'}</span>` : ''}
            ${u.maxLegendaryResistances ? `<span title="Legendary resistance: turns a failed save into a success">Legendary ${'◆'.repeat(Math.max(0, u.legendaryResistances))}${'◇'.repeat(Math.max(0, u.maxLegendaryResistances - u.legendaryResistances))}</span>` : ''}
        </div>
        ${isDowned(u) ? `<div class="gf-unit-budget">Death saves ${deathSavePipsHtml(u)}</div>` : ''}
        ${traitChipsHtml(u)}
        ${!u.defeated && u.budget ? `<div class="gf-unit-budget">${esc(describeBudget(u))}</div>` : ''}
        ${formLine ? `<div class="gf-unit-form"><i class="fa-solid fa-wand-magic-sparkles" aria-hidden="true"></i> ${formLine}</div>` : ''}
        ${statusChipsHtml(u, { max: 12 })}
        ${slotSummary(u) ? `<div class="gf-slot-row">${slotSummary(u)}</div>` : ''}
        ${skills.length ? `<div class="gf-unit-skills">${skills.map(s => {
            const uses = describeSkillUses(u, s, s.id);
            return `<span class="gf-unit-skill" title="${esc(s.description || s.effectSummary || s.name)}">${esc(s.name)}${uses ? ` <small>${esc(uses)}</small>` : ''}</span>`;
        }).join('')}</div>` : ''}
        ${passives.length ? `<div class="gf-unit-skills" title="Passives work on their own">${passives.map(n => `<span class="gf-unit-skill gf-unit-passive">${esc(n)}</span>`).join('')}</div>` : ''}
        ${items.length ? `<div class="gf-unit-skills">${items.map(it => `<span class="gf-unit-skill">${esc(it.name)} <small>x${it.qty}</small></span>`).join('')}</div>` : ''}
    </div>`;
}

/** Turn order rail. Initiative: the rolled order with the active unit marked. Phased: each side, with done ticks. */
export function turnRailHtml(board, { selectedId = null, inspectId = null } = {}) {
    const units = board.units || [];
    const chip = (u, extra = '') => {
        const active = board.turnStyle === 'initiative'
            ? board.activeUnitId === u.id
            : (board.activeSide || 'ally') === u.side && !u.turnDone && !u.defeated;
        const classes = [
            'gf-rail-chip',
            `gf-rail-${u.side}`,
            active ? 'gf-rail-active' : '',
            u.defeated && !isDowned(u) ? 'gf-rail-down' : '',
            isDowned(u) ? 'gf-rail-dying' : '',
            u.turnDone && !u.defeated ? 'gf-rail-done' : '',
            u.id === selectedId ? 'gf-rail-selected' : '',
            u.id === inspectId ? 'gf-rail-inspect' : '',
        ].filter(Boolean).join(' ');
        const statuses = listStatuses(u);
        return `<button type="button" class="${classes}" data-inspect-id="${esc(u.id)}" title="${esc(`${u.name} · ${Math.max(0, u.hp)}/${u.maxHp} HP${statuses.length ? ` · ${statuses.map(s => s.label).join(', ')}` : ''}${u.defeated ? ' · down' : u.turnDone ? ' · done this round' : ''}`)}">
            ${extra}<span class="gf-rail-name">${u.isBoss ? '♛ ' : ''}${esc(u.name)}${unitStateLabel(u) && unitStateLabel(u) !== 'Observing' ? ` <small>${esc(unitStateLabel(u))}</small>` : ''}</span>
            ${barHtml(u.hp, u.maxHp, 'hp', { tier: hpTier(u) })}
            ${statuses.length ? `<span class="gf-tok-dots">${statuses.slice(0, 3).map(s => `<i class="gf-tok-dot gf-status-${s.kind}"></i>`).join('')}</span>` : ''}
        </button>`;
    };

    if (board.turnStyle === 'initiative' && board.initiativeOrder?.length) {
        const order = board.initiativeOrder
            .map(o => ({ o, u: units.find(x => x.id === o.unitId) }))
            .filter(e => e.u);
        // Rotate so the active unit comes first and the rail reads as "now, next, then".
        const idx = Math.max(0, order.findIndex(e => e.u.id === board.activeUnitId));
        const rotated = [...order.slice(idx), ...order.slice(0, idx)];
        return `<div class="gf-turn-rail" aria-label="Turn order">
            <span class="gf-rail-label">Rd ${board.round}</span>
            ${rotated.map(({ o, u }) => chip(u, `<small class="gf-rail-init">${o.roll}</small>`)).join('')}
        </div>`;
    }

    const side = board.activeSide || 'ally';
    const groups = side === 'ally' ? ['ally', 'enemy'] : ['enemy', 'ally'];
    return `<div class="gf-turn-rail" aria-label="Turn order">
        <span class="gf-rail-label">Rd ${board.round}</span>
        ${groups.map((g, i) => `<span class="gf-rail-group">${i === 0 ? 'Now' : 'Next'}: ${g === 'ally' ? 'Allies' : 'Enemies'}</span>${units.filter(u => u.side === g).map(u => chip(u)).join('')}`).join('')}
    </div>`;
}

/**
 * For the action being aimed, which units are legal targets (with hit chance) and which are not (with why).
 * Area skills are left out; their footprint already shows on hover.
 */
export function computeTargetHighlights(board, actor, action = {}) {
    const out = new Map();
    if (!actor || actor.defeated || board.phase === 'deployment') return out;
    const type = action.type;
    let role = 'hostile';
    if (type === 'skill') {
        const skill = board.skills?.[action.skillId];
        if (!skill || skill.area) return out;
        role = getSkillTargetRole(skill);
        if (role === 'self') return out;
    } else if (type !== 'attack' && type !== 'multiattack') {
        return out;
    }
    for (const u of board.units || []) {
        if ((u.defeated && !(role === 'friendly' && isDowned(u))) || (u.id === actor.id && role === 'hostile')) continue;
        const wantsEnemy = role === 'hostile';
        if (wantsEnemy ? u.side === actor.side : u.side !== actor.side) continue;
        const res = previewAction(board, actor.id, { ...action, targetId: u.id, targetCell: { x: u.x, y: u.y } });
        out.set(u.id, { legal: Boolean(res.legal), reason: res.reason || '', hitPct: res.hitPct });
    }
    return out;
}

/** Cells to outline as the reach of the aimed skill (grid mode). */
export function skillReachRange(board, actor, action = {}) {
    if (action.type !== 'skill') return null;
    const skill = board.skills?.[action.skillId];
    if (!skill || getSkillTargetRole(skill) === 'self') return null;
    return getSkillRange(skill, actor);
}

/** HP change per unit between two boards, for the +N / -N floaters. */
export function hpDeltas(prevBoard, board) {
    const out = new Map();
    if (!prevBoard || !board || prevBoard === board) return out;
    const prev = new Map((prevBoard.units || []).map(u => [u.id, u.hp]));
    for (const u of board.units || []) {
        if (!prev.has(u.id)) continue;
        const d = Math.max(0, u.hp) - Math.max(0, prev.get(u.id));
        if (d) out.set(u.id, d);
    }
    return out;
}
