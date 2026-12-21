/**
 * Narrated Combat tracker: a light-weight encounter panel for the "Narration Combat" style.
 * The narrator writes the fight in prose; the Clerk reads each reply and keeps a concise
 * record of the enemies (HP, defense, key stats, skills, statuses) so the HUD can show it
 * and the narrator stays consistent turn to turn.
 * Pure JS — zero DOM/SillyTavern dependencies.
 */

import { deepClone } from '../core/store/json-patch.js';

export const ENEMY_STATES = ['fighting', 'down', 'fled', 'surrendered'];
const OUTCOMES = ['victory', 'defeat', 'fled', 'truce', 'other'];
const MAX_ENEMIES = 12;
const MAX_SKILLS = 8;
const MAX_STATUSES = 6;

/**
 * True when the Narrated Combat tracker should run. It has its own module toggle
 * (`modules.narratedCombat`), independent of the Tactical / Traditional combat boards; it only
 * pauses while a combat board is open. Configs saved before the toggle existed (no
 * `narratedCombat` key) keep the old rule: combat module on + Narration style + tracker checkbox.
 */
export function isNarratedCombatOn(config, { combatBoardActive = false } = {}) {
    if (combatBoardActive || config?._combatBoardActive) return false;
    const mods = config?.modules || {};
    if (typeof mods.narratedCombat === 'boolean') return mods.narratedCombat;
    return Boolean(mods.combat)
        && config?.combat?.style === 'narration'
        && config?.combat?.narratedTracker !== false;
}

/**
 * One-time migration for configs saved before `modules.narratedCombat` existed: sets the new
 * toggle from the old rule so the tracker keeps working and the Modules list shows it. Mutates
 * and returns `config`; leaves configs that already have the toggle (or no modules map) alone.
 */
export function migrateNarratedCombatToggle(config) {
    const mods = config?.modules;
    if (!mods || typeof mods !== 'object' || typeof mods.narratedCombat === 'boolean') return config;
    mods.narratedCombat = Boolean(mods.combat)
        && config?.combat?.style === 'narration'
        && config?.combat?.narratedTracker !== false;
    return config;
}

const keyOf = (name) => String(name || '').trim().toLowerCase();
const clip = (s, n) => String(s ?? '').replace(/\s+/g, ' ').trim().slice(0, n);

function num(v) {
    if (v === null || v === undefined || v === '') return null;
    const n = Number(v);
    return Number.isFinite(n) ? Math.round(n) : null;
}

function normStats(raw) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
    const out = {};
    for (const [k, v] of Object.entries(raw).slice(0, 10)) {
        const key = clip(k, 16);
        if (!key) continue;
        const n = num(v);
        out[key] = n !== null ? n : clip(v, 20);
    }
    return out;
}

function normSkill(raw) {
    if (!raw) return null;
    if (typeof raw === 'string') {
        const name = clip(raw, 40);
        return name ? { name, effect: '' } : null;
    }
    if (typeof raw !== 'object') return null;
    const name = clip(raw.name, 40);
    if (!name) return null;
    return { name, effect: clip(raw.effect || raw.description, 120) };
}

function normStatuses(raw) {
    if (!Array.isArray(raw)) return null;
    return raw
        .map(s => clip(typeof s === 'object' && s ? (s.name || s.text) : s, 40))
        .filter(Boolean)
        .slice(0, MAX_STATUSES);
}

function emptyEnemy(name) {
    return { name, hp: null, maxHp: null, defense: null, stats: {}, skills: [], statuses: [], state: 'fighting', note: '' };
}

export const narratedCombatModule = {
    id: 'narratedCombat',
    label: 'Narrated Combat',

    empty() {
        return {
            active: false,
            title: '',
            round: 0,
            enemies: [],
            outcome: '',
            summary: '',
            lastEnded: null, // { title, outcome, summary }
        };
    },

    apply(prevState, delta, ctx = {}) {
        const state = deepClone(prevState || this.empty());
        if (!Array.isArray(state.enemies)) state.enemies = [];
        const applied = [];
        const notes = [];
        if (!delta || typeof delta !== 'object') return { state, applied, notes };

        if (delta.clear) {
            const fresh = this.empty();
            fresh.lastEnded = state.lastEnded || null;
            applied.push('Cleared narrated combat');
            return { state: fresh, applied, notes };
        }

        const begin = (title) => {
            state.active = true;
            state.title = clip(title, 80);
            state.round = 1;
            state.enemies = [];
            state.outcome = '';
            state.summary = '';
        };

        if (delta.start) {
            const title = typeof delta.start === 'object' ? delta.start.title : delta.start;
            begin(title === true ? '' : title);
            applied.push(`Combat started${state.title ? ` (${state.title})` : ''}`);
        }

        const enemyList = Array.isArray(delta.enemies) ? delta.enemies : [];
        if (enemyList.length && !state.active) {
            begin('');
            applied.push('Combat started');
        }

        if (state.active) {
            const r = num(delta.round);
            if (r !== null && r > 0) state.round = r;
            else if (delta.nextRound) state.round = (state.round || 0) + 1;
        }

        for (const raw of enemyList) {
            if (!raw || typeof raw !== 'object') continue;
            const name = clip(raw.name, 60);
            if (!name) continue;
            let enemy = state.enemies.find(e => keyOf(e.name) === keyOf(name));
            if (!enemy) {
                if (state.enemies.length >= MAX_ENEMIES) {
                    notes.push(`Enemy limit reached; skipped ${name}`);
                    continue;
                }
                enemy = emptyEnemy(name);
                state.enemies.push(enemy);
            }
            const maxHp = num(raw.maxHp);
            if (maxHp !== null && maxHp > 0) enemy.maxHp = maxHp;
            const hp = num(raw.hp);
            if (hp !== null) enemy.hp = hp;
            const hpDelta = num(raw.hpDelta);
            if (hpDelta !== null && hpDelta !== 0) {
                const base = enemy.hp ?? enemy.maxHp;
                if (base !== null) enemy.hp = base + hpDelta;
            }
            if (enemy.hp !== null) {
                if (enemy.maxHp === null || enemy.maxHp < enemy.hp) enemy.maxHp = Math.max(enemy.hp, enemy.maxHp || 0);
                enemy.hp = Math.max(0, enemy.hp);
            }
            if (raw.defense !== undefined || raw.ac !== undefined) {
                const d = num(raw.defense ?? raw.ac);
                enemy.defense = d;
            }
            const stats = normStats(raw.stats);
            if (stats) enemy.stats = { ...(enemy.stats || {}), ...stats };
            if (Array.isArray(raw.skills)) {
                for (const s of raw.skills.map(normSkill).filter(Boolean)) {
                    const existing = enemy.skills.find(x => keyOf(x.name) === keyOf(s.name));
                    if (existing) { if (s.effect) existing.effect = s.effect; }
                    else if (enemy.skills.length < MAX_SKILLS) enemy.skills.push(s);
                }
            }
            if (Array.isArray(raw.removeSkills)) {
                const drop = new Set(raw.removeSkills.map(keyOf));
                enemy.skills = enemy.skills.filter(s => !drop.has(keyOf(s.name)));
            }
            const statuses = normStatuses(raw.statuses);
            if (statuses) enemy.statuses = statuses;
            if (raw.note !== undefined) enemy.note = clip(raw.note, 140);
            if (ENEMY_STATES.includes(raw.state)) enemy.state = raw.state;
            else if (enemy.hp === 0 && enemy.state === 'fighting' && (hp !== null || hpDelta !== null)) enemy.state = 'down';
            if (raw.state === 'fighting' && enemy.hp === 0) enemy.hp = 1;
            applied.push(`Enemy ${enemy.name}${enemy.hp !== null ? ` ${enemy.hp}/${enemy.maxHp ?? '?'} HP` : ''}`);
        }

        if (Array.isArray(delta.removeEnemies)) {
            const drop = new Set(delta.removeEnemies.map(keyOf));
            const before = state.enemies.length;
            state.enemies = state.enemies.filter(e => !drop.has(keyOf(e.name)));
            if (state.enemies.length !== before) applied.push(`Removed ${before - state.enemies.length} enemy(s)`);
        }

        if (delta.end && state.active) {
            const end = typeof delta.end === 'object' ? delta.end : {};
            const outcome = OUTCOMES.includes(end.outcome) ? end.outcome : 'other';
            state.active = false;
            state.outcome = outcome;
            state.summary = clip(end.summary, 160);
            state.lastEnded = { title: state.title, outcome, summary: state.summary, seq: ctx.seq || 0 };
            applied.push(`Combat ended (${outcome})`);
        }

        return { state, applied, notes };
    },

    /** Dynamic-zone block so the narrator keeps enemy HP and abilities consistent. */
    projectForPrompt(state, ctx = {}) {
        if (!state?.active || !state.enemies?.length) return null;
        const defLabel = ctx.defenseLabel || 'AC';
        const line = (e, compact) => {
            const parts = [];
            if (e.hp !== null || e.maxHp !== null) parts.push(`HP ${e.hp ?? '?'}/${e.maxHp ?? '?'}`);
            if (e.defense !== null && e.defense !== undefined) parts.push(`${defLabel} ${e.defense}`);
            const st = Object.entries(e.stats || {});
            if (st.length && !compact) parts.push(st.map(([k, v]) => `${k} ${v}`).join(' '));
            if (e.skills?.length) parts.push(`Skills: ${e.skills.map(s => (compact || !s.effect) ? s.name : `${s.name} (${s.effect})`).join('; ')}`);
            if (e.statuses?.length) parts.push(`Status: ${e.statuses.join(', ')}`);
            const tag = e.state && e.state !== 'fighting' ? ` [${e.state.toUpperCase()}]` : '';
            return `- ${e.name}${tag}: ${parts.join(' · ') || 'no stats yet'}`;
        };
        const head = `<Narrated_Combat round="${state.round || 1}"${state.title ? ` title="${state.title.replace(/"/g, "'")}"` : ''}>`;
        const rule = 'Keep enemy HP, defenses and abilities consistent with this tracker. An enemy at 0 HP is down; do not revive it without cause.';
        return {
            fullText: `${head}\n${state.enemies.map(e => line(e, false)).join('\n')}\n${rule}\n</Narrated_Combat>`,
            compactText: `${head}\n${state.enemies.map(e => line(e, true)).join('\n')}\n</Narrated_Combat>`,
        };
    },
};

/** Clerk snapshot of the current encounter (only while one is running). */
export function narratedCombatClerkSnapshot(state) {
    if (!state?.active) return null;
    return {
        active: true,
        title: state.title,
        round: state.round,
        enemies: (state.enemies || []).map(e => ({
            name: e.name, hp: e.hp, maxHp: e.maxHp, defense: e.defense, state: e.state,
            stats: e.stats, skills: (e.skills || []).map(s => s.name), statuses: e.statuses,
        })),
    };
}

/** Clerk schema + rules for the narratedCombat slice. */
export function narratedCombatClerkPart({ statIds = [], defenseLabel = 'AC' } = {}) {
    const statsExample = statIds.length
        ? `{ ${statIds.slice(0, 6).map(id => `"${id}": 10`).join(', ')} }`
        : '{ "STR": 12, "DEX": 14 }';
    return {
        schemaText: `"narratedCombat": {
  "start": { "title": "short name for the fight" },
  "round": 1,
  "enemies": [{ "name": "string", "hp": 18, "maxHp": 18, "hpDelta": -6, "defense": 13, "stats": ${statsExample}, "skills": [{ "name": "Title Case", "effect": "short mechanical effect" }], "statuses": ["string"], "state": "${ENEMY_STATES.join('|')}" }],
  "removeEnemies": ["name"],
  "end": { "outcome": "${OUTCOMES.join('|')}", "summary": "<= 20 words" }
}`,
        rules: [
            '- Narrated Combat: when hostilities begin in the latest reply, send narratedCombat.start and list each hostile combatant once with plausible hp/maxHp, defense (' + defenseLabel + '), up to 6 key stats' + (statIds.length ? ` (ids: ${statIds.join(', ')})` : '') + ' and their notable skills/attacks, scaled to how dangerous the story shows them.',
            '- While narratedCombat is active (see snapshot): send only enemies that changed. Prefer "hpDelta" for damage or healing the reply shows (negative = damage); keep maxHp, defense and stats stable unless the story changes them. Add skills only when an enemy uses or reveals a new one. "statuses" replaces the enemy\'s current status list. Set state "down" / "fled" / "surrendered" when it happens; send "round" when a new exchange of blows begins.',
            '- End narratedCombat (with outcome) only when the fight is clearly over. Never start a narrated combat for threats, banter or sparring talk with no blows exchanged.',
        ],
    };
}
