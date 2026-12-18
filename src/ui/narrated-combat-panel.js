/**
 * HUD panel for Narration Combat: a concise view of the fight the narrator is writing.
 * Enemy HP, defense, key stats, skills and statuses come from the Clerk's narratedCombat slice;
 * the player's side comes from the RPG Sheet. Small manual controls record user edits.
 */

import { getRuleset } from '../core/rulesets/rulesets.js';
import { tipAttr } from './tooltip.js';

const esc = (s) => String(s ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');

const STATE_BADGE = {
    down: ['Down', 'gf-badge-danger'],
    fled: ['Fled', 'gf-badge-warn'],
    surrendered: ['Surrendered', 'gf-badge-warn'],
};

const OUTCOME_LABEL = { victory: 'Victory', defeat: 'Defeat', fled: 'Escaped', truce: 'Truce', other: 'Ended' };

function hpMeter(label, hp, maxHp, { enemy = false } = {}) {
    if (hp === null && maxHp === null) return '<div class="gf-muted-sm">HP unknown</div>';
    const max = Math.max(1, Number(maxHp ?? hp ?? 1));
    const cur = Math.max(0, Number(hp ?? max));
    const pct = Math.max(0, Math.min(100, Math.round((cur / max) * 100)));
    const low = pct <= 25;
    return `
        <div class="gf-meter-row gf-nc-hp">
            <div class="gf-meter-label"><span>${esc(label)}</span><span>${hp ?? '?'}/${maxHp ?? '?'}</span></div>
            <div class="gf-meter-track"><div class="gf-meter-fill ${enemy ? 'gf-nc-fill-enemy' : ''} ${low ? 'gf-nc-fill-low' : ''}" style="width:${pct}%"></div></div>
        </div>`;
}

function allyRows(rpg) {
    if (!rpg?.pc) return '';
    const units = [rpg.pc, ...Object.values(rpg.party || {}).filter(m => m && !m.benched)];
    return units.map(u => `
        <div class="gf-nc-ally">
            ${hpMeter(u.name || 'Hero', u.hp ?? null, u.maxHp ?? null)}
            ${(u.statuses || []).length ? `<div class="gf-chips">${u.statuses.slice(0, 4).map(s => `<span class="gf-badge gf-badge-warn" ${tipAttr({ title: s.name, description: s.description, effect: s.effect, meta: s.duration })}>${esc(s.name || s)}</span>`).join('')}</div>` : ''}
        </div>`).join('');
}

function enemyCard(e, idx, defenseLabel) {
    const badge = STATE_BADGE[e.state];
    const stats = Object.entries(e.stats || {});
    return `
        <div class="gf-nc-enemy ${e.state && e.state !== 'fighting' ? 'gf-nc-out' : ''}" data-idx="${idx}">
            <div class="gf-nc-enemy-head">
                <strong>${esc(e.name)}</strong>
                ${badge ? `<span class="gf-badge ${badge[1]}">${badge[0]}</span>` : ''}
                ${e.defense !== null && e.defense !== undefined ? `<span class="gf-badge" title="${esc(defenseLabel)}">${esc(defenseLabel)} ${esc(e.defense)}</span>` : ''}
                <span class="gf-nc-ctrls">
                    <button type="button" class="gf-btn-xs gf-nc-dmg" data-d="-1" title="Damage 1 (Shift: 5)">−</button>
                    <button type="button" class="gf-btn-xs gf-nc-dmg" data-d="1" title="Heal 1 (Shift: 5)">+</button>
                    <button type="button" class="gf-btn-xs gf-nc-down" title="${e.state === 'fighting' ? 'Mark down' : 'Back in the fight'}">${e.state === 'fighting' ? '✕' : '↺'}</button>
                </span>
            </div>
            ${hpMeter('HP', e.hp, e.maxHp, { enemy: true })}
            ${stats.length ? `<div class="gf-nc-stats">${stats.map(([k, v]) => `<span><span class="gf-muted-sm">${esc(k)}</span> ${esc(v)}</span>`).join('')}</div>` : ''}
            ${(e.skills || []).length ? `<div class="gf-chips">${e.skills.map(s => `<span class="gf-chip" ${tipAttr({ title: s.name, effect: s.effect })}>${esc(s.name)}</span>`).join('')}</div>` : ''}
            ${(e.statuses || []).length ? `<div class="gf-chips">${e.statuses.map(s => `<span class="gf-badge gf-badge-warn">${esc(s)}</span>`).join('')}</div>` : ''}
            ${e.note ? `<div class="gf-muted-sm">${esc(e.note)}</div>` : ''}
        </div>`;
}

/**
 * Renders the narrated-combat card into `container`. `recordEdit(delta, summary)` stores a user edit.
 * Returns the card element.
 */
export function renderNarratedCombatPanel({ state, rpg, config, recordEdit }) {
    const rs = getRuleset(config?.rpg?.rulesetId, config?.rpg?.customSchemas);
    const defenseLabel = rs?.defenseLabel || 'AC';
    const card = document.createElement('div');
    card.className = 'gf-card gf-nc';
    const nc = state || {};
    const enemies = nc.enemies || [];

    if (!nc.active) {
        const last = nc.lastEnded;
        card.innerHTML = `
            <div class="gf-card-title">Narrated Combat</div>
            <div class="gf-empty">No fight in progress. When the story comes to blows, enemies show up here with their HP, stats and skills.</div>
            ${last ? `<div class="gf-muted-sm" style="margin-top:6px;">Last fight${last.title ? `: <strong>${esc(last.title)}</strong>` : ''} — ${esc(OUTCOME_LABEL[last.outcome] || 'Ended')}${last.summary ? `. ${esc(last.summary)}` : ''}</div>` : ''}
        `;
        return card;
    }

    const fighting = enemies.filter(e => e.state === 'fighting').length;
    card.innerHTML = `
        <div class="gf-card-title gf-nc-title">
            <span>${esc(nc.title || 'Combat')}</span>
            <span class="gf-badge gf-badge-danger">Round ${esc(nc.round || 1)}</span>
            <span class="gf-muted-sm">${fighting}/${enemies.length} standing</span>
        </div>
        ${rpg?.pc ? `<div class="gf-nc-side"><div class="gf-nc-side-label">Your side</div>${allyRows(rpg)}</div>` : ''}
        <div class="gf-nc-side">
            <div class="gf-nc-side-label">Enemies</div>
            ${enemies.length ? enemies.map((e, i) => enemyCard(e, i, defenseLabel)).join('') : '<div class="gf-muted-sm">No enemies recorded yet.</div>'}
        </div>
        <div class="gf-chips" style="margin-top:6px;">
            <button type="button" class="gf-btn-xs gf-nc-round">Next round</button>
            <button type="button" class="gf-btn-xs gf-nc-end">End fight</button>
        </div>
    `;

    card.querySelectorAll('.gf-nc-enemy').forEach(row => {
        const e = enemies[Number(row.dataset.idx)];
        if (!e) return;
        row.querySelectorAll('.gf-nc-dmg').forEach(b => b.addEventListener('click', (ev) => {
            const d = Number(b.dataset.d) * (ev.shiftKey ? 5 : 1);
            recordEdit({ enemies: [{ name: e.name, hpDelta: d }] }, `${e.name} ${d > 0 ? '+' : ''}${d} HP`);
        }));
        row.querySelector('.gf-nc-down')?.addEventListener('click', () => {
            const next = e.state === 'fighting' ? 'down' : 'fighting';
            recordEdit({ enemies: [{ name: e.name, state: next }] }, `${e.name} ${next === 'down' ? 'down' : 'back in the fight'}`);
        });
    });
    card.querySelector('.gf-nc-round')?.addEventListener('click', () => recordEdit({ nextRound: true }, 'Next combat round'));
    card.querySelector('.gf-nc-end')?.addEventListener('click', () => {
        const outcome = enemies.length && enemies.every(e => e.state !== 'fighting') ? 'victory' : 'other';
        recordEdit({ end: { outcome } }, 'Ended narrated combat');
    });
    return card;
}
