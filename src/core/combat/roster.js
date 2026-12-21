/**
 * Enemy roster for a board fight. Sources, best first:
 *  1. Enemies the Narration tracker already recorded for this fight (HP, defense, skills, statuses).
 *  2. A roster from the encounter architect (LLM), when one was generated.
 *  3. Stat blocks built from the enemy names: tier and archetype keywords, scaled to the party level.
 * Every enemy is returned as a sheet-like unit so the same unit builder turns its skills into board skills.
 * Pure JS — zero DOM/SillyTavern dependencies.
 */

import { getPacingRules } from './rules.js';

const TIER_RE = {
    boss: /\b(boss|lord|king|queen|chief|chieftain|warlord|dragon|lich|matriarch|patriarch|overlord|tyrant|archmage|high priest|demon prince|warden)\b/i,
    elite: /\b(captain|leader|elite|champion|knight|veteran|sergeant|alpha|lieutenant|commander|master|ogre|troll|giant|golem|wyvern)\b/i,
    minion: /\b(minion|grunt|thrall|rat|kobold|imp|urchin|cultist|acolyte|skeleton|zombie|bat|pup|whelp)\b/i,
};

/** Archetype keyword rules. Later matches add to earlier ones. */
const ARCHETYPES = [
    {
        id: 'ranged',
        re: /archer|bowman|crossbow|sniper|scout|skirmisher|ranger|slinger|hunter|marksman/i,
        apply: (b) => { b.range = 6; b.damageType = 'piercing'; b.row = 'back'; b.ac -= 1; },
    },
    {
        id: 'caster',
        re: /\bmage|wizard|witch|warlock|sorcer|shaman|necromancer|apprentice|magus|hexer|archmage|\blich\b/i,
        apply: (b, L) => {
            b.row = 'back';
            b.ac -= 1;
            b.hpMult *= 0.8;
            b.damageType = 'bludgeoning';
            const element = /necro|lich|hex|warlock/i.test(b.name) ? 'necrotic' : /frost|ice/i.test(b.name) ? 'cold' : 'fire';
            b.abilities.push({ name: element === 'necrotic' ? 'Shadow Bolt' : element === 'cold' ? 'Frost Bolt' : 'Fire Bolt', effect: `Ranged spell attack, 6 cells: ${dice(2, 8, L)} ${element} damage.`, category: 'Active' });
        },
    },
    {
        id: 'healer',
        re: /priest|cleric|shaman|druid|acolyte|healer|oracle|mender/i,
        apply: (b, L) => {
            b.row = 'back';
            b.abilities.push({ name: 'Mending Prayer', effect: `Heal an ally within 6 cells for ${dice(2, 6, L)} HP. 2/encounter`, category: 'Active', uses: 2, maxUses: 2 });
        },
    },
    {
        id: 'brute',
        re: /ogre|troll|giant|brute|berserker|golem|minotaur|\bbear\b|\borcs?\b|juggernaut|bruiser/i,
        apply: (b, L) => {
            b.hpMult *= 1.4;
            b.ac -= 1;
            b.damageType = 'bludgeoning';
            b.abilities.push({ name: 'Crushing Blow', effect: `Melee: ${dice(2, 10, L)} bludgeoning damage. 1/encounter`, category: 'Active', uses: 1, maxUses: 1 });
        },
    },
    {
        id: 'beast',
        re: /wolf|hound|\bdog|boar|panther|spider|\brats?\b|\bbats?\b|warg|\bcats?\b|\blions?\b|tiger|raptor|hyena|serpent|snake/i,
        apply: (b) => {
            b.move = 7;
            b.damageType = 'piercing';
            if (/spider|serpent|snake/i.test(b.name)) b.abilities.push({ name: 'Venomous Bite', effect: 'Melee: 1d6 poison damage.', category: 'Active' });
        },
    },
    {
        id: 'skeleton',
        re: /skeleton|bone/i,
        apply: (b) => { b.vulnerabilities.push('bludgeoning'); b.resistances.push('piercing'); },
    },
    {
        id: 'undead',
        re: /skeleton|zombie|ghoul|wight|lich|vampire|ghost|wraith|mummy|undead|revenant|specter|spectre/i,
        apply: (b) => { b.fearless = true; b.immunities.push('poison'); b.vulnerabilities.push('radiant'); b.resistances.push('necrotic'); },
    },
    {
        id: 'construct',
        re: /golem|construct|automaton|animated|sentinel|gargoyle/i,
        apply: (b) => { b.fearless = true; b.immunities.push('poison', 'psychic'); },
    },
    {
        id: 'fire',
        re: /fire|flame|ember|salamander|\bhell|infernal|magma|phoenix|red dragon/i,
        apply: (b) => { b.immunities.push('fire'); b.vulnerabilities.push('cold'); },
    },
    {
        id: 'cold',
        re: /frost|\bice\b|snow|winter|white dragon|yeti/i,
        apply: (b) => { b.immunities.push('cold'); b.vulnerabilities.push('fire'); },
    },
    {
        id: 'ooze',
        re: /ooze|slime|jelly|pudding/i,
        apply: (b) => { b.fearless = true; b.resistances.push('physical'); b.vulnerabilities.push('fire'); b.immunities.push('acid'); b.damageType = 'acid'; },
    },
    {
        id: 'dragon',
        re: /dragon|wyvern|drake/i,
        apply: (b, L) => {
            b.abilities.push({ name: 'Breath Weapon', effect: `Cone, 4 cells: ${dice(3, 8, L)} fire damage, DEX save for half. 1/encounter`, category: 'Active', uses: 1, maxUses: 1 });
        },
    },
];

function dice(n, sides, level = 1) {
    const extra = Math.floor(Math.max(0, level - 1) / 4);
    return `${n + extra}d${sides}`;
}

/** Base numbers per tier, scaled to the party level. */
/**
 * Boss numbers, tuned by simulated AI-vs-AI fights to give the party roughly a 55-60% win rate
 * against a lone boss. Boss HP and attacks scale with party size (see buildEnemyStatBlock).
 */
export const BOSS_TUNING = { hpBase: 26, hpPerLevel: 7, atkBase: 4, dice: '2d6', dmgBase: 1, dmgPerLevel: 0.4, sizeHp: [0.4, 1.4, 1.2, 2.3], attacksBySize: [1, 1, 2, 2] };

export function tierStats(tier, level = 1) {
    const L = Math.max(1, Math.min(20, Number(level) || 1));
    const half = Math.floor(L / 2);
    const third = Math.floor(L / 3);
    switch (tier) {
        case 'minion': return { hp: 6 + 3 * L, ac: 11 + Math.floor(L / 4), atkBonus: 2 + half, damage: `1d6+${1 + Math.floor(L / 4)}`, attacksPerRound: 1, willpower: 8 + L, legendaryResistances: 0 };
        case 'elite': return { hp: 18 + 7 * L, ac: 14 + third, atkBonus: 5 + half, damage: `${L >= 5 ? 2 : 1}d8+${2 + half}`, attacksPerRound: L >= 5 ? 2 : 1, willpower: 16 + L, legendaryResistances: 0 };
        case 'boss': {
            const t = BOSS_TUNING;
            return { hp: t.hpBase + t.hpPerLevel * L, ac: 13 + third, atkBonus: t.atkBase + half, damage: `${t.dice}+${t.dmgBase + Math.floor(L * t.dmgPerLevel)}`, attacksPerRound: 1, willpower: 25 + 2 * L, legendaryResistances: L >= 10 ? 3 : 2 };
        }
        default: return { hp: 10 + 5 * L, ac: 12 + third, atkBonus: 3 + half, damage: `1d8+${1 + Math.floor(L / 3)}`, attacksPerRound: L >= 8 ? 2 : 1, willpower: 12 + L, legendaryResistances: 0 };
    }
}

export function inferTier(name = '', explicit = '') {
    const t = String(explicit || '').toLowerCase();
    if (['minion', 'soldier', 'elite', 'boss', 'legendary'].includes(t)) return t === 'legendary' ? 'boss' : t;
    if (TIER_RE.boss.test(name)) return 'boss';
    if (TIER_RE.elite.test(name)) return 'elite';
    if (TIER_RE.minion.test(name)) return 'minion';
    return 'soldier';
}

/**
 * One enemy stat block from a name. `overrides` (from the tracker or the architect) win over
 * the generated numbers; anything they leave out is filled in.
 */
export function buildEnemyStatBlock(name, { level = 1, pacing = 'standard', overrides = {}, index = 0, partySize = 3 } = {}) {
    const rules = getPacingRules(pacing);
    const tier = overrides.isBoss ? 'boss' : inferTier(name, overrides.tier);
    const base = tierStats(tier, level);
    const b = {
        name: String(name || `Enemy ${index + 1}`),
        tier,
        isBoss: tier === 'boss',
        leader: tier === 'boss' || tier === 'elite',
        hpMult: 1,
        ac: base.ac,
        atkBonus: base.atkBonus,
        damage: base.damage,
        attacksPerRound: base.attacksPerRound,
        range: 1,
        move: 5,
        damageType: 'slashing',
        row: '',
        fearless: tier === 'boss',
        resistances: [],
        immunities: [],
        vulnerabilities: [],
        abilities: [],
        legendaryResistances: base.legendaryResistances,
        level,
    };
    const archetypes = [];
    for (const a of ARCHETYPES) {
        if (a.re.test(b.name)) {
            a.apply(b, level);
            archetypes.push(a.id);
        }
    }
    if (tier === 'boss' && !b.abilities.length) {
        b.abilities.push({ name: 'Overwhelming Strike', effect: `Melee: ${dice(3, 8, level)} damage. 1/encounter`, category: 'Active', uses: 1, maxUses: 1 });
    }
    // Enemy HP scales with how many allies fight: tuned around a party of three.
    const size = Math.max(1, Number(partySize) || 3);
    // Regular enemies come in groups, so HP grows gently with party size; a lone boss faces the whole party.
    const sizeMult = tier === 'boss'
        ? BOSS_TUNING.sizeHp[Math.min(BOSS_TUNING.sizeHp.length, size) - 1] * (size > BOSS_TUNING.sizeHp.length ? size / BOSS_TUNING.sizeHp.length : 1)
        : Math.max(0.6, Math.min(1.4, 0.55 + 0.15 * size));
    if (tier === 'boss') b.attacksPerRound = BOSS_TUNING.attacksBySize[Math.min(BOSS_TUNING.attacksBySize.length, size) - 1];
    const maxHp = Math.max(1, Math.round(base.hp * b.hpMult * sizeMult * (rules.enemyHpMult || 1)));
    delete b.hpMult;
    const block = {
        ...b,
        hp: maxHp,
        maxHp,
        willpower: base.willpower,
        maxWillpower: base.willpower,
        spellDc: 10 + Math.floor(level / 2) + (tier === 'boss' ? 3 : tier === 'elite' ? 2 : 1),
        saves: { fort: 1 + Math.floor(level / 3), ref: 1 + Math.floor(level / 3), will: 1 + Math.floor(level / 3) },
        archetypes,
    };
    return applyOverrides(block, overrides, rules);
}

function num(v) {
    const n = Number(v);
    return v === null || v === undefined || v === '' || !Number.isFinite(n) ? null : n;
}

function applyOverrides(block, o = {}, rules = getPacingRules()) {
    const out = { ...block };
    const maxHp = num(o.maxHp) ?? num(o.hp);
    if (maxHp && maxHp > 0) {
        out.maxHp = Math.max(1, Math.round(maxHp));
        out.hp = Math.max(1, Math.min(out.maxHp, Math.round(num(o.hp) ?? out.maxHp)));
    }
    const ac = num(o.ac) ?? num(o.defense);
    if (ac !== null) out.ac = ac;
    for (const k of ['atkBonus', 'attacksPerRound', 'range', 'move', 'legendaryResistances', 'spellDc']) {
        if (num(o[k]) !== null) out[k] = num(o[k]);
    }
    const wp = num(o.maxWillpower) ?? num(o.willpower);
    if (wp && wp > 0) { out.maxWillpower = wp; out.willpower = Math.min(wp, num(o.willpower) ?? wp); }
    if (o.damage) out.damage = String(o.damage);
    if (o.damageType) out.damageType = String(o.damageType).toLowerCase();
    if (o.isBoss) { out.isBoss = true; out.tier = 'boss'; out.fearless = true; out.leader = true; }
    if (o.row === 'front' || o.row === 'back') out.row = o.row;
    for (const k of ['resistances', 'immunities', 'vulnerabilities']) {
        if (Array.isArray(o[k]) && o[k].length) out[k] = [...new Set([...out[k], ...o[k].map(x => String(x).toLowerCase())])];
    }
    if (Array.isArray(o.skills) && o.skills.length) {
        const extra = o.skills
            .map(s => (typeof s === 'string' ? { name: s, effect: '' } : { name: s?.name, effect: s?.effect || s?.description || '' }))
            .filter(s => s.name)
            .map(s => ({ ...s, category: 'Active' }));
        const names = new Set(extra.map(s => s.name.toLowerCase()));
        out.abilities = [...extra, ...out.abilities.filter(a => !names.has(a.name.toLowerCase()))];
    }
    if (Array.isArray(o.statuses) && o.statuses.length) out.statuses = o.statuses.map(s => (typeof s === 'string' ? s : s?.name)).filter(Boolean);
    if (o.bossPhase) out.bossPhase = o.bossPhase;
    if (o.telegraph !== undefined) out.telegraph = o.telegraph;
    void rules;
    return out;
}

function uniqueNames(names) {
    const counts = {};
    for (const n of names) counts[n] = (counts[n] || 0) + 1;
    const seen = {};
    return names.map(n => {
        if (counts[n] < 2) return n;
        seen[n] = (seen[n] || 0) + 1;
        return `${n} ${seen[n]}`;
    });
}

const keyOf = (s) => String(s || '').trim().toLowerCase();

/**
 * Builds the enemy roster for a fight.
 * @returns {{ source: 'narrated'|'architect'|'names', enemies: object[], terrainTheme: string|null }}
 */
export function buildEnemyRoster({
    enemyNames = [],
    narrated = null,
    architected = null,
    partyLevel = 1,
    partySize = 3,
    pacing = 'standard',
} = {}) {
    const level = Math.max(1, Math.round(Number(partyLevel) || 1));
    const named = (Array.isArray(enemyNames) ? enemyNames : []).map(n => String(n || '').trim()).filter(Boolean);

    const tracked = narrated?.active
        ? (narrated.enemies || []).filter(e => e?.name && (e.state || 'fighting') === 'fighting')
        : [];
    if (tracked.length) {
        const enemies = tracked.map((e, i) => buildEnemyStatBlock(e.name, {
            level,
            pacing,
            partySize,
            index: i,
            overrides: {
                hp: e.hp,
                maxHp: e.maxHp,
                defense: e.defense,
                skills: e.skills,
                statuses: e.statuses,
                atkBonus: e.stats?.atkBonus ?? e.stats?.ATK,
            },
        }));
        // Names the trigger mentioned that the tracker has not recorded yet join the fight too.
        const have = new Set(tracked.map(e => keyOf(e.name)));
        for (const n of named) {
            if (!have.has(keyOf(n)) && !/^(bandit|enemy|enemies|foe|foes|hostile)$/i.test(n)) {
                enemies.push(buildEnemyStatBlock(n, { level, pacing, partySize, index: enemies.length }));
                have.add(keyOf(n));
            }
        }
        return { source: 'narrated', enemies: finalize(enemies), terrainTheme: null };
    }

    if (architected?.enemies?.length && architected.source === 'llm') {
        const enemies = architected.enemies.map((e, i) => buildEnemyStatBlock(e.name, { level, pacing, partySize, index: i, overrides: e }));
        return { source: 'architect', enemies: finalize(enemies), terrainTheme: architected.terrainTheme || null };
    }

    const list = uniqueNames(named.length ? named : ['Bandit']);
    const enemies = list.map((n, i) => buildEnemyStatBlock(n, { level, pacing, partySize, index: i }));
    return { source: 'names', enemies: finalize(enemies), terrainTheme: architected?.terrainTheme || null };
}

function finalize(enemies) {
    const names = uniqueNames(enemies.map(e => e.name));
    return enemies.map((e, i) => ({ ...e, name: names[i], id: `enemy_${i}`, side: 'enemy', control: 'ai' }));
}

/** Short text describing the roster for the log, e.g. "Orc Brute (elite, 58 HP), Goblin (minion, 9 HP)". */
export function describeRoster(enemies = []) {
    return enemies.map(e => `${e.name} (${e.tier}, ${e.maxHp} HP)`).join(', ');
}
