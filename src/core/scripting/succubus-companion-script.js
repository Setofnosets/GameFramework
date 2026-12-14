/**
 * GameFramework-Native Script & Companion-Sim Cartridge for "My Succubus Companion" (Thalorim).
 * - 100% mechanics parity with the card & original script (5 monotone stages, 10 weighted routes locking at Defined,
 *   mucosal vitality drain x protection matrix, World Clock time decay & daily neglect checks, all 11 tool actions & !succubus commands)
 * - Leverages GameFramework's 4-Tab Native Card HUD (dynamic stage portrait, colored threshold meters,
 *   rich hover/tap popovers, spoiler-blurred Top Route Tendencies, inline Name/Rule inputs, 1-click Care/Training controls)
 *   + optional rose-violet Sandboxed Iframe Dashboard.
 * Pure JS — zero DOM/SillyTavern dependencies.
 */

import { CARTRIDGE_FORMAT, CARTRIDGE_VERSION } from '../config/cartridges.js';

const SUCCUBUS_CODE = `
const STAGES = ['Awakened', 'Imprinted', 'Shaped', 'Defined', 'Ascendant'];
const STAGE_ORDER = { Awakened: 0, Imprinted: 1, Shaped: 2, Defined: 3, Ascendant: 4 };
const EVOLUTION_STAT_KEYS = ['bond', 'trust', 'discipline', 'control', 'dom', 'sub', 'tempt', 'pride', 'empathy', 'domesticity', 'predation', 'confidence'];
const CORE_EVOLUTION_HUD_KEYS = ['bond', 'trust', 'discipline', 'control', 'dom', 'sub', 'tempt', 'pride', 'empathy'];
const BASE_AWAKENED_IMAGE = 'https://ella.janitorai.com/media-approved/czR02_JLFS6MGsDdcvVbC.webp';

const IMAGE_DB = {
    'Awakened': BASE_AWAKENED_IMAGE,
    'Undefined|Awakened': BASE_AWAKENED_IMAGE,
    'Perfect Housewife|Imprinted': 'https://ella.janitorai.com/media-approved/e3QIn7uWAx_HXN0lDPXby.webp',
    'Perfect Housewife|Shaped': 'https://ella.janitorai.com/media-approved/nJ40B8UN6YyBIA-tVdf2a.webp',
    'Perfect Housewife|Defined': 'https://ella.janitorai.com/media-approved/3rgFMV3x_bDzgA2rBt2WM.webp',
    'Perfect Housewife|Ascendant': 'https://ella.janitorai.com/media-approved/IQR-oCovR3-YSI1ySmHsH.webp',
    'Loyal Demon Wife|Imprinted': 'https://ella.janitorai.com/media-approved/e3QIn7uWAx_HXN0lDPXby.webp',
    'Loyal Demon Wife|Shaped': 'https://ella.janitorai.com/media-approved/nJ40B8UN6YyBIA-tVdf2a.webp',
    'Loyal Demon Wife|Defined': 'https://ella.janitorai.com/media-approved/3rgFMV3x_bDzgA2rBt2WM.webp',
    'Loyal Demon Wife|Ascendant': 'https://ella.janitorai.com/media-approved/IQR-oCovR3-YSI1ySmHsH.webp',
    'Gentle Companion|Imprinted': 'https://ella.janitorai.com/media-approved/31xsk5XQIe9mQf8HIT_Vx.webp',
    'Gentle Companion|Shaped': 'https://ella.janitorai.com/media-approved/nJ40B8UN6YyBIA-tVdf2a.webp',
    'Gentle Companion|Defined': 'https://ella.janitorai.com/media-approved/3rgFMV3x_bDzgA2rBt2WM.webp',
    'Gentle Companion|Ascendant': 'https://ella.janitorai.com/media-approved/IQR-oCovR3-YSI1ySmHsH.webp',
    'Balanced Succubus|Imprinted': 'https://ella.janitorai.com/media-approved/31xsk5XQIe9mQf8HIT_Vx.webp',
    'Balanced Succubus|Shaped': 'https://ella.janitorai.com/media-approved/nJ40B8UN6YyBIA-tVdf2a.webp',
    'Balanced Succubus|Defined': 'https://ella.janitorai.com/media-approved/3rgFMV3x_bDzgA2rBt2WM.webp',
    'Balanced Succubus|Ascendant': 'https://ella.janitorai.com/media-approved/IQR-oCovR3-YSI1ySmHsH.webp',
    'Imprinted': 'https://ella.janitorai.com/media-approved/e3QIn7uWAx_HXN0lDPXby.webp',
    'Shaped': 'https://ella.janitorai.com/media-approved/nJ40B8UN6YyBIA-tVdf2a.webp',
    'Defined': 'https://ella.janitorai.com/media-approved/3rgFMV3x_bDzgA2rBt2WM.webp',
    'Ascendant': 'https://ella.janitorai.com/media-approved/IQR-oCovR3-YSI1ySmHsH.webp',
};

const ROUTE_GUIDANCE = {
    'Undefined': { voice: 'broken, soft, confused, short phrases, frightened honesty', appearance: 'small sensitive horns, damp clumsy wings, restless tail, unstable pink-violet aura', drainNote: 'accidental mild drain even on a light kiss; triggers guilt and confusion' },
    'Perfect Housewife': { voice: 'warm, attentive, domestic, quietly possessive, praise-sensitive', appearance: 'softened horns, warm hearthlike aura, tidy domestic styling, wings folded like a shawl', drainNote: 'lower-danger, affection-paced domestic feeding when disciplined' },
    'Loyal Demon Wife': { voice: 'affectionate but proud, partner-like, protective, expects reciprocal loyalty', appearance: 'elegant horns, confident posture, partner-coded demonic ornaments, warm possessive aura', drainNote: 'moderate, bond-focused feeding; efficient and possessive but controlled' },
    'Huntress Succubus': { voice: 'low, watchful, practical, scent/track/danger vocabulary', appearance: 'sharper claws, leaner predatory poise, darker wings, slit-bright eyes', drainNote: 'sharper and more predatory drain, especially when territorial or aroused' },
    'Guardian Succubus': { voice: 'firm, calm, boundary-focused, protective without performing seduction', appearance: 'strong wings, steadier horns, shieldlike aura halo, grounded stance', drainNote: 'protective restraint lowers risk, though mucosal contact still absorbs vitality' },
    'Assertive Demoness': { voice: 'confident, stylish, teasing, status-aware, refuses pet treatment', appearance: 'polished horns, bold styling, confident tail gestures, saturated violet-pink aura', drainNote: 'stronger deliberate drain; risk rises if Pride and Dominance outrun Discipline' },
    'Court Succubus': { voice: 'polished, elegant, indirect, socially precise, secret-gathering', appearance: 'refined silhouette, jewel-toned aura, elegant horns, composed smile', drainNote: 'subtle, refined, socially controlled drain; easy to overlook early' },
    'Gentle Companion': { voice: 'soft, careful, remorseful, comfort-seeking', appearance: 'soft eyes, smaller gentle aura, folded wings, careful tail', drainNote: 'lowest-intensity drain; guilt and empathy encourage pacing and protection' },
    'Chaotic Temptress': { voice: 'playful, dramatic, impulsive, teasing, easily bored', appearance: 'sparkling unstable aura, expressive tail, dramatic wings, mischievous eyes', drainNote: 'erratic drain; playful impulses become unsafe without rules or protection' },
    'Balanced Succubus': { voice: 'adaptive, honest about needs, controlled, affectionate', appearance: 'harmonized traits, elegant yet warm, wings and aura respond deliberately', drainNote: 'conscious pacing and communication; safest mature feeding pattern' },
    'Starved Horror': { voice: 'strained, coaxing, unstable, hungry, dissociated', appearance: 'gaunt flickering aura, too-bright eyes, twitching wings, oppressive hunger field', drainNote: 'EXTREME DANGER: hunger collapse makes unprotected mucosal exposure potentially lethal' },
};

const CONTACT_BASE_DRAIN = { kiss: 3, oral: 8, vaginal: 12, anal: 12, tail: 10, prolonged: 18 };
const VALID_PROTECTIONS = ['none', 'condom', 'dental barrier', 'charm', 'ward'];
const USER_RECOVERY_AMOUNTS = { rest: 15, meal: 20, sleep: 40, healing: 50, full: 100 };

function clamp(v, min, max) { const n = Number(v); return Number.isFinite(n) ? Math.min(max, Math.max(min, Math.round(n))) : min; }
function normTok(v) { return String(v ?? '').trim().toLowerCase().replace(/[_-]+/g, ' ').replace(/\\s+/g, ' '); }

function normProt(raw) {
    const t = normTok(raw);
    if (!t || t === 'none' || t === 'off' || t === 'unprotected') return 'none';
    if (t === 'condom' || t === 'condoms') return 'condom';
    if (t === 'dental barrier' || t === 'dental' || t === 'barrier') return 'dental barrier';
    if (t === 'charm' || t === 'anti drain charm') return 'charm';
    if (t === 'ward' || t === 'wards') return 'ward';
    return VALID_PROTECTIONS.includes(t) ? t : '';
}
function normContact(raw) {
    const t = normTok(raw);
    if (t === 'lips' || t === 'lip' || t === 'kiss' || t === 'kissing') return 'kiss';
    if (t === 'oral' || t === 'mouth') return 'oral';
    if (t === 'vaginal' || t === 'vagina' || t === 'pussy' || t === 'intercourse') return 'vaginal';
    if (t === 'anal' || t === 'anus') return 'anal';
    if (t === 'tail' || t === 'tail orifice') return 'tail';
    if (t === 'prolonged' || t === 'deep' || t === 'extended') return 'prolonged';
    return CONTACT_BASE_DRAIN[t] ? t : '';
}
function normFeed(raw) {
    const t = normTok(raw);
    if (t === 'vital' || t === 'energy' || t === 'vital energy' || t === 'vitality') return 'vitality';
    if (t === 'bread' || t === 'meal' || t === 'normal food' || t === 'food') return 'food';
    if (t === 'dreams' || t === 'dream') return 'dream';
    if (t === 'ambient magic' || t === 'mana' || t === 'magic') return 'magic';
    if (t === 'devotion' || t === 'affection') return 'affection';
    if (t === 'praise') return 'praise';
    if (t === 'admiration' || t === 'attention') return 'admiration';
    return '';
}
function normTrain(raw) {
    const t = normTok(raw);
    const map = { dom: 'dominance', dominance: 'dominance', sub: 'submission', submission: 'submission', disc: 'discipline', discipline: 'discipline', ctrl: 'control', control: 'control', domest: 'domesticity', domesticity: 'domesticity', domestic: 'domesticity', pred: 'predation', predation: 'predation', hunt: 'predation', conf: 'confidence', confidence: 'confidence', emp: 'empathy', empathy: 'empathy', pride: 'pride', restraint: 'restraint' };
    return map[t] || '';
}
function normRecovery(raw) {
    const t = normTok(raw);
    if (!t || t === 'rest' || t === 'short' || t === 'nap') return 'rest';
    if (t === 'meal' || t === 'food' || t === 'eat') return 'meal';
    if (t === 'sleep' || t === 'long' || t === 'overnight') return 'sleep';
    if (t === 'healing' || t === 'heal' || t === 'potion') return 'healing';
    if (t === 'full' || t === 'max') return 'full';
    return '';
}

function initState() {
    const s = {
        name: 'Unknown', stage: 'Awakened', route: 'Undefined', routeLocked: false,
        bond: 0, trust: 5, succubusVitality: 50, sustenanceNeed: 50, discipline: 0, control: 0,
        dom: 10, sub: 10, tempt: 35, pride: 5, empathy: 15, domesticity: 0, predation: 10, confidence: 5,
        userVitality: 100, lastDrain: 0, protection: 'none', day: 0, neglectDays: 0,
        lowStatDays: 0, lowVitalityDays: 0, caredToday: false, rules: [], mood: 'Lost', need: 'Shelter',
        shownImages: [], portraitUrl: BASE_AWAKENED_IMAGE,
    };
    return syncDerivedHudFields(s);
}

function ensureState(raw) {
    const s = { ...initState(), ...(raw && typeof raw === 'object' ? raw : {}) };
    for (const k of EVOLUTION_STAT_KEYS) s[k] = clamp(s[k], 0, 100);
    s.succubusVitality = clamp(s.succubusVitality, 0, 100);
    s.sustenanceNeed = clamp(100 - s.succubusVitality, 0, 100);
    s.userVitality = clamp(s.userVitality, 0, 100);
    s.lastDrain = clamp(s.lastDrain, 0, 100);
    s.protection = normProt(s.protection) || 'none';
    s.rules = Array.isArray(s.rules) ? s.rules.map(String).filter(Boolean) : [];
    s.shownImages = Array.isArray(s.shownImages) ? s.shownImages.map(String).filter(Boolean) : [];
    return syncDerivedHudFields(s);
}

function computeRouteScores(s) {
    const need = clamp(100 - s.succubusVitality, 0, 100);
    const horrorBonus = (s.neglectDays >= 3 ? (s.neglectDays - 2) * 30 : 0) + (s.lowStatDays >= 3 ? 45 : 0) + (s.lowVitalityDays >= 3 ? 45 : 0) + (need >= 70 && s.trust <= 20 && s.control <= 20 ? 55 : 0) + (need >= 85 && s.discipline <= 15 ? 45 : 0);
    const balanceSpread = Math.abs(s.control - s.discipline) + Math.abs(s.empathy - s.confidence);
    const balanceBonus = (s.control >= 30 && s.discipline >= 30 && s.empathy >= 25 && s.succubusVitality >= 55) ? Math.max(0, 45 - Math.floor(balanceSpread * 0.5)) : 0;
    return {
        'Perfect Housewife': s.domesticity * 2.2 + s.bond * 1.1 + s.trust * 0.9 + s.discipline * 0.8 + s.sub * 0.4,
        'Loyal Demon Wife': s.bond * 1.3 + s.pride * 1.2 + s.confidence * 1.1 + s.discipline * 0.9 + s.dom * 0.3,
        'Huntress Succubus': s.predation * 2.1 + s.discipline * 1.0 + s.control * 0.6 + s.confidence * 0.4,
        'Guardian Succubus': s.bond * 0.9 + s.empathy * 1.0 + s.predation * 1.1 + s.discipline * 1.1 + s.control * 0.9,
        'Assertive Demoness': s.pride * 1.5 + s.confidence * 1.3 + s.tempt * 0.8 + s.dom * 1.0,
        'Court Succubus': s.pride * 1.2 + s.tempt * 1.1 + s.control * 1.1 + s.discipline * 1.0,
        'Gentle Companion': s.empathy * 1.8 + s.trust * 1.4 + s.bond * 1.0 - s.predation * 0.3,
        'Chaotic Temptress': s.tempt * 1.6 + Math.max(0, 35 - s.discipline) * 1.1 + Math.max(0, 25 - s.control) * 0.6,
        'Balanced Succubus': s.control * 1.2 + s.discipline * 1.1 + s.confidence * 0.9 + s.empathy * 0.9 + balanceBonus,
        'Starved Horror': need * 0.8 + horrorBonus - s.trust * 0.4 - s.control * 0.4 - s.discipline * 0.3,
    };
}

function isHorrorCondition(s) {
    return s.lowStatDays >= 3 || s.lowVitalityDays >= 3 || (s.neglectDays >= 3 && s.succubusVitality < 75) || s.neglectDays >= 7;
}
function resolveBestRoute(s) {
    if (isHorrorCondition(s)) return 'Starved Horror';
    const scores = computeRouteScores(s);
    let best = 'Gentle Companion', bestSc = -Infinity;
    for (const [r, sc] of Object.entries(scores)) { if (sc > bestSc) { bestSc = sc; best = r; } }
    return best;
}
function getHighestStat(s) { return Math.max(...EVOLUTION_STAT_KEYS.map(k => s[k] || 0)); }
function getImageForState(stage, route) {
    if (stage === 'Awakened' || !route || route === 'Undefined') return BASE_AWAKENED_IMAGE;
    return IMAGE_DB[route + '|' + stage] || IMAGE_DB[stage] || BASE_AWAKENED_IMAGE;
}
function formatDisplayedRoute(s) {
    if (s.stage === 'Awakened' || !s.route || s.route === 'Undefined') return 'Undefined';
    return (s.stage === 'Imprinted' || s.stage === 'Shaped') ? (s.route + ' Lean') : s.route;
}

function computeIntimacyProfile(s) {
    const diff = s.dom - s.sub;
    const stance = diff >= 12 ? 'Dominant-leaning' : (diff <= -12 ? 'Submissive-leaning' : 'Switch / Responsive');
    const safety = s.trust >= 50 && s.control >= 40 ? 'Negotiated & attentive' : (s.discipline < 20 || s.sustenanceNeed >= 70 ? 'Hunger-pressured; requires pacing & protection' : 'Tentative & reactive');
    const themes = [];
    if (s.domesticity >= 20 || s.route === 'Perfect Housewife' || s.route === 'Loyal Demon Wife') themes.push('praise & domestic devotion');
    if (s.predation >= 25 || s.route === 'Huntress Succubus') themes.push('claiming & chase');
    if (s.pride >= 25 || s.route === 'Assertive Demoness' || s.route === 'Court Succubus') themes.push('status play & teasing');
    if (s.empathy >= 25 || s.route === 'Gentle Companion') themes.push('emotional safety & softness');
    if (!themes.length) themes.push('comfort-seeking & curiosity');
    return { stance, safety, themes };
}

function syncDerivedHudFields(s) {
    s.sustenanceNeed = clamp(100 - s.succubusVitality, 0, 100);
    s.displayedRoute = formatDisplayedRoute(s);
    s.routeTag = s.routeLocked ? (s.displayedRoute + ' (Locked)') : s.displayedRoute;
    s.portraitUrl = getImageForState(s.stage, s.route);
    const scores = computeRouteScores(s);
    s.topRoutesList = Object.entries(scores).sort((a, b) => b[1] - a[1]).slice(0, 5).map(([r, sc]) => r + ' (' + Math.round(sc) + ')');
    const maxStat = getHighestStat(s);
    if (s.stage === 'Awakened') { s.nextMilestoneLabel = 'Imprinted (100 Succubus Vitality)'; s.nextMilestonePct = s.succubusVitality; }
    else if (s.stage === 'Imprinted') { s.nextMilestoneLabel = 'Shaped (Any stat >= 50)'; s.nextMilestonePct = Math.min(100, Math.round((maxStat / 50) * 100)); }
    else if (s.stage === 'Shaped') { s.nextMilestoneLabel = 'Defined — Route Lock (Any stat >= 75)'; s.nextMilestonePct = Math.min(100, Math.round((maxStat / 75) * 100)); }
    else if (s.stage === 'Defined') { s.nextMilestoneLabel = 'Ascendant (Any stat >= 100)'; s.nextMilestonePct = maxStat; }
    else { s.nextMilestoneLabel = 'Ascendant Achieved'; s.nextMilestonePct = 100; }
    const pref = computeIntimacyProfile(s);
    s.intimacyStance = pref.stance;
    s.intimacySafety = pref.safety;
    s.intimacyThemes = pref.themes;
    const guide = ROUTE_GUIDANCE[s.route] || ROUTE_GUIDANCE.Undefined;
    s.voiceGuidance = guide.voice;
    s.appearanceGuidance = guide.appearance;
    s.drainNote = guide.drainNote;
    s.daySummary = 'Day ' + s.day + ' · Neglect ' + s.neglectDays;
    return s;
}

function evaluateProgression(s) {
    const prevStage = s.stage;
    const prevIdx = STAGE_ORDER[prevStage] ?? 0;
    let targetIdx = prevIdx;
    const maxStat = getHighestStat(s);
    const horrorShaped = s.lowStatDays >= 3 || s.lowVitalityDays >= 3 || (s.neglectDays >= 3 && s.succubusVitality < 75);
    if (s.succubusVitality >= 100 && targetIdx < 1) targetIdx = 1;
    if ((maxStat >= 50 || horrorShaped) && targetIdx < 2) targetIdx = 2;
    if ((maxStat >= 75 || s.neglectDays >= 7) && targetIdx < 3) targetIdx = 3;
    if (maxStat >= 100 && targetIdx < 4) targetIdx = 4;
    const nextIdx = Math.max(prevIdx, targetIdx);
    s.stage = STAGES[nextIdx];
    if (nextIdx === 0) { s.route = 'Undefined'; s.routeLocked = false; }
    else if (!s.routeLocked) { s.route = resolveBestRoute(s); if (nextIdx >= 3) s.routeLocked = true; }
    if (nextIdx >= 3) s.routeLocked = true;
    syncDerivedHudFields(s);
    const stageChanged = nextIdx > prevIdx;
    let appendMarkdown = '';
    if (stageChanged && s.portraitUrl && !s.shownImages.includes(s.portraitUrl)) {
        s.shownImages = [...s.shownImages, s.portraitUrl];
        appendMarkdown = '![](' + s.portraitUrl + ')';
    }
    return { stageChanged, prevStage, nextStage: s.stage, portraitUrl: s.portraitUrl, appendMarkdown };
}

function updateMoodAndNeed(s, oMood, oNeed) {
    s.mood = oMood || (s.route === 'Starved Horror' || s.sustenanceNeed >= 80 ? 'Starved' : s.sustenanceNeed >= 60 ? 'Restless-hungry' : s.stage === 'Awakened' ? (s.trust >= 15 ? 'Wary-soft' : 'Lost') : s.stage === 'Imprinted' ? (s.trust >= 25 ? 'Attached' : 'Clingy-soft') : s.stage === 'Shaped' ? 'Focused' : s.stage === 'Defined' ? 'Centered' : 'Self-possessed');
    s.need = oNeed || (s.route === 'Starved Horror' || s.sustenanceNeed >= 75 ? 'Safe Feeding' : s.userVitality <= 50 ? 'Pace contact & protect partner' : s.stage === 'Awakened' && s.name === 'Unknown' ? 'Shelter & Name' : !s.rules.length ? 'Clear household rules' : 'Consistent guidance');
}

function applyDayRollover(s, count, forceNeglect) {
    const days = clamp(count || 1, 1, 30);
    for (let i = 0; i < days; i++) {
        s.day += 1;
        const neglected = Boolean(forceNeglect) || !s.caredToday;
        if (neglected) {
            s.neglectDays += 1;
            s.succubusVitality = clamp(s.succubusVitality - 8, 0, 100);
            s.bond = clamp(s.bond - 2, 0, 100); s.trust = clamp(s.trust - 3, 0, 100);
            s.discipline = clamp(s.discipline - 1, 0, 100); s.control = clamp(s.control - 1, 0, 100);
            s.empathy = clamp(s.empathy - 2, 0, 100);
        } else {
            s.neglectDays = Math.max(0, s.neglectDays - 1);
            s.succubusVitality = clamp(s.succubusVitality - 4, 0, 100);
        }
        s.lowStatDays = CORE_EVOLUTION_HUD_KEYS.every(k => s[k] < 15) ? s.lowStatDays + 1 : 0;
        s.lowVitalityDays = s.succubusVitality < 75 ? s.lowVitalityDays + 1 : 0;
        s.userVitality = clamp(s.userVitality + 40, 0, 100);
        s.lastDrain = 0;
        s.caredToday = false;
    }
    syncDerivedHudFields(s);
}

function getProtMult(p, c) {
    if (p === 'ward') return 0.15;
    if (p === 'charm') return 0.4;
    if (p === 'condom') return (c === 'vaginal' || c === 'anal' || c === 'tail' || c === 'prolonged') ? 0.2 : 1.0;
    if (p === 'dental barrier') return (c === 'kiss' || c === 'oral') ? 0.25 : 1.0;
    return 1.0;
}
function getRouteDrainMult(s) {
    if (s.route === 'Starved Horror') return 1.5;
    if (s.route === 'Huntress Succubus' || s.route === 'Assertive Demoness') return 1.25;
    if (s.route === 'Chaotic Temptress') return 1.2;
    if (s.route === 'Gentle Companion' || s.route === 'Balanced Succubus') return 0.85;
    return 1.0;
}

function runAction(s, action, args) {
    const a = String(action || '').toLowerCase().replace(/-/g, '_');
    if (a === 'name' || a === 'set_name') {
        const cleaned = String(args.name ?? args.raw ?? '').trim().replace(/^["']|["']$/g, '').slice(0, 48);
        if (!cleaned) return { ok: false, error: 'Provide a name.' };
        const first = s.name === 'Unknown';
        s.name = cleaned;
        s.bond = clamp(s.bond + (first ? 4 : 2), 0, 100);
        s.trust = clamp(s.trust + (first ? 3 : 1), 0, 100);
        s.caredToday = true; s.neglectDays = Math.max(0, s.neglectDays - 1);
        updateMoodAndNeed(s, 'Anchored', 'Reassurance');
        return { ok: true, event: 'Named companion "' + s.name + '".', prog: evaluateProgression(s) };
    }
    if (a === 'set_rule') {
        const cleaned = String(args.rule ?? args.raw ?? '').trim().slice(0, 200);
        if (!cleaned) return { ok: false, error: 'Provide a rule.' };
        if (!s.rules.includes(cleaned)) s.rules = [...s.rules, cleaned];
        s.discipline = clamp(s.discipline + 4, 0, 100); s.trust = clamp(s.trust + 1, 0, 100); s.caredToday = true;
        updateMoodAndNeed(s, s.discipline < 15 ? 'Nervous' : 'Attentive', 'Safe feeding rule');
        return { ok: true, event: 'Set household rule: "' + cleaned + '".', prog: evaluateProgression(s) };
    }
    if (a === 'protection') {
        const mode = normProt(args.mode ?? args.raw);
        if (!mode) return { ok: false, error: 'Invalid protection mode.' };
        s.protection = mode;
        if (mode !== 'none') { s.trust = clamp(s.trust + 3, 0, 100); s.control = clamp(s.control + 1, 0, 100); s.discipline = clamp(s.discipline + 1, 0, 100); s.caredToday = true; }
        updateMoodAndNeed(s, mode === 'none' ? 'Exposed' : 'Focused', mode === 'none' ? 'Careful boundaries' : 'Controlled feeding');
        return { ok: true, event: 'Protection set to "' + mode + '".', prog: evaluateProgression(s) };
    }
    if (a === 'contact') {
        const raw = String(args.type ?? args.raw ?? '').trim();
        let cType = normContact(raw), inten = args.intensity;
        if (!cType && raw.includes(' ')) { const parts = raw.split(/\\s+/); const n = Number(parts[parts.length - 1]); if (Number.isFinite(n)) { cType = normContact(parts.slice(0, -1).join(' ')); inten = inten ?? n; } }
        if (!cType) return { ok: false, error: 'Invalid contact type.' };
        const base = CONTACT_BASE_DRAIN[cType] || 3;
        const ci = Number.isFinite(Number(inten)) && Number(inten) > 0 ? clamp(inten, 1, 10) : 5;
        const iMult = Number.isFinite(Number(inten)) && Number(inten) > 0 ? (0.65 + ci * 0.07) : 1.0;
        const hMult = s.sustenanceNeed >= 70 ? 1.35 : (s.sustenanceNeed >= 50 ? 1.1 : 1.0);
        let drain = Math.round(base * iMult * hMult * getRouteDrainMult(s) * getProtMult(s.protection, cType));
        if (s.protection === 'none') drain = Math.max(1, drain);
        drain = clamp(drain, 0, s.userVitality);
        s.userVitality = clamp(s.userVitality - drain, 0, 100);
        s.lastDrain = drain;
        s.succubusVitality = clamp(s.succubusVitality + Math.max(drain > 0 ? drain * 4 : 3, 0), 0, 100);
        s.bond = clamp(s.bond + (drain > 0 ? 2 : 1), 0, 100);
        s.trust = clamp(s.trust + (s.protection !== 'none' ? 2 : 1), 0, 100);
        s.tempt = clamp(s.tempt + (cType === 'kiss' ? 1 : 3), 0, 100);
        s.caredToday = true; s.neglectDays = Math.max(0, s.neglectDays - 1);
        updateMoodAndNeed(s, s.stage === 'Awakened' && drain > 0 && s.protection === 'none' ? 'Alarmed' : null, null);
        return { ok: true, event: 'Mucosal contact (' + cType + ', prot: ' + s.protection + ') drained ' + drain + ' {{user}} Vitality -> Succubus Vitality ' + s.succubusVitality + '/100.', prog: evaluateProgression(s) };
    }
    if (a === 'feed') {
        const src = normFeed(args.source ?? args.raw);
        if (!src) return { ok: false, error: 'Invalid feed source.' };
        const mult = Number.isFinite(Number(args.intensity)) && Number(args.intensity) > 0 ? clamp(args.intensity, 1, 10) / 5 : 1.0;
        let vg = 18, ud = 0;
        if (src === 'affection') { vg = Math.round(18 * mult); s.bond = clamp(s.bond + 3, 0, 100); s.trust = clamp(s.trust + 3, 0, 100); s.empathy = clamp(s.empathy + 2, 0, 100); updateMoodAndNeed(s, 'Warm', 'Closeness'); }
        else if (src === 'praise') { vg = Math.round(20 * mult); s.bond = clamp(s.bond + 2, 0, 100); s.sub = clamp(s.sub + 2, 0, 100); s.confidence = clamp(s.confidence + 2, 0, 100); s.domesticity = clamp(s.domesticity + 2, 0, 100); updateMoodAndNeed(s, 'Eager', 'Safe reward'); }
        else if (src === 'dream') { vg = Math.round(24 * mult); s.tempt = clamp(s.tempt + 2, 0, 100); s.control = clamp(s.control + 2, 0, 100); updateMoodAndNeed(s, 'Dreamy', 'Dream boundaries'); }
        else if (src === 'magic') { vg = Math.round(25 * mult); s.control = clamp(s.control + 3, 0, 100); s.discipline = clamp(s.discipline + 2, 0, 100); updateMoodAndNeed(s, 'Steadied', 'Mana discipline'); }
        else if (src === 'admiration') { vg = Math.round(18 * mult); s.pride = clamp(s.pride + 3, 0, 100); s.confidence = clamp(s.confidence + 3, 0, 100); s.tempt = clamp(s.tempt + 2, 0, 100); updateMoodAndNeed(s, 'Flattered', 'Balanced pride'); }
        else if (src === 'vitality') { vg = Math.round(50 * mult); const pm = s.protection === 'ward' ? 0.5 : (s.protection === 'charm' ? 0.7 : 1.0); ud = clamp(Math.round(10 * mult * pm), 1, s.userVitality); s.userVitality = clamp(s.userVitality - ud, 0, 100); s.lastDrain = ud; s.bond = clamp(s.bond + 4, 0, 100); s.trust = clamp(s.trust + 4, 0, 100); s.empathy = clamp(s.empathy + 2, 0, 100); updateMoodAndNeed(s, 'Sustained', 'Guidance'); }
        else { vg = Math.round(6 * mult); s.trust = clamp(s.trust + 1, 0, 100); updateMoodAndNeed(s, 'Comforted-hungry', 'True vital sustenance'); }
        s.succubusVitality = clamp(s.succubusVitality + vg, 0, 100);
        s.caredToday = true; s.neglectDays = Math.max(0, s.neglectDays - 1);
        return { ok: true, event: 'Fed via ' + src + ' (+' + vg + ' Succubus Vitality' + (ud ? ', -' + ud + ' {{user}} Vitality' : '') + ').', prog: evaluateProgression(s) };
    }
    if (a === 'train') {
        const st = normTrain(args.stat ?? args.raw);
        if (!st) return { ok: false, error: 'Invalid training stat.' };
        const step = Number.isFinite(Number(args.intensity)) && Number(args.intensity) > 0 ? clamp(Math.round(Number(args.intensity) * 2), 3, 18) : 8;
        if (st === 'discipline') { s.discipline = clamp(s.discipline + step, 0, 100); s.control = clamp(s.control + Math.ceil(step / 3), 0, 100); }
        else if (st === 'control') { s.control = clamp(s.control + step, 0, 100); s.discipline = clamp(s.discipline + Math.ceil(step / 3), 0, 100); }
        else if (st === 'restraint') { s.discipline = clamp(s.discipline + Math.ceil(step * 0.7), 0, 100); s.control = clamp(s.control + Math.ceil(step * 0.7), 0, 100); s.tempt = clamp(s.tempt - 2, 0, 100); }
        else if (st === 'domesticity') { s.domesticity = clamp(s.domesticity + step + 2, 0, 100); s.bond = clamp(s.bond + Math.ceil(step / 2), 0, 100); s.trust = clamp(s.trust + Math.ceil(step / 3), 0, 100); s.discipline = clamp(s.discipline + Math.ceil(step / 3), 0, 100); }
        else if (st === 'predation') { s.predation = clamp(s.predation + step + 2, 0, 100); s.confidence = clamp(s.confidence + Math.ceil(step / 3), 0, 100); s.discipline = clamp(s.discipline + Math.ceil(step / 4), 0, 100); }
        else if (st === 'confidence') { s.confidence = clamp(s.confidence + step, 0, 100); s.pride = clamp(s.pride + Math.ceil(step / 3), 0, 100); }
        else if (st === 'empathy') { s.empathy = clamp(s.empathy + step + 2, 0, 100); s.trust = clamp(s.trust + Math.ceil(step / 2), 0, 100); s.bond = clamp(s.bond + Math.ceil(step / 3), 0, 100); }
        else if (st === 'pride') { s.pride = clamp(s.pride + step + 2, 0, 100); s.confidence = clamp(s.confidence + Math.ceil(step / 2), 0, 100); }
        else if (st === 'dominance') { s.dom = clamp(s.dom + step, 0, 100); s.pride = clamp(s.pride + Math.ceil(step / 2), 0, 100); s.confidence = clamp(s.confidence + Math.ceil(step / 2), 0, 100); }
        else if (st === 'submission') { s.sub = clamp(s.sub + step, 0, 100); s.trust = clamp(s.trust + Math.ceil(step / 2), 0, 100); s.discipline = clamp(s.discipline + Math.ceil(step / 3), 0, 100); }
        s.caredToday = true; s.neglectDays = Math.max(0, s.neglectDays - 1);
        updateMoodAndNeed(s, null, null);
        return { ok: true, event: 'Trained ' + st + ' (+' + step + ').', prog: evaluateProgression(s) };
    }
    if (a === 'comfort') {
        const step = Number.isFinite(Number(args.intensity ?? args.raw)) && Number(args.intensity ?? args.raw) > 0 ? clamp(args.intensity ?? args.raw, 1, 10) : 5;
        s.trust = clamp(s.trust + Math.max(3, Math.round(step * 1.2)), 0, 100);
        s.bond = clamp(s.bond + Math.max(3, Math.round(step)), 0, 100);
        s.empathy = clamp(s.empathy + Math.max(2, Math.round(step * 0.6)), 0, 100);
        s.succubusVitality = clamp(s.succubusVitality + Math.max(8, Math.round(step * 2.5)), 0, 100);
        s.caredToday = true; s.neglectDays = Math.max(0, s.neglectDays - 1);
        updateMoodAndNeed(s, s.stage === 'Awakened' ? 'Softened' : null, 'Reassurance');
        return { ok: true, event: 'Comforted companion (Succubus Vitality ' + s.succubusVitality + '/100).', prog: evaluateProgression(s) };
    }
    if (a === 'evolve') {
        const curIdx = STAGE_ORDER[s.stage] ?? 0;
        if (curIdx < 4) {
            const next = STAGES[curIdx + 1];
            if (next === 'Imprinted') s.succubusVitality = 100;
            else if (next === 'Shaped') s.bond = Math.max(s.bond, 50);
            else if (next === 'Defined') s.bond = Math.max(s.bond, 75);
            else if (next === 'Ascendant') s.bond = Math.max(s.bond, 100);
        }
        updateMoodAndNeed(s, null, null);
        const prog = evaluateProgression(s);
        return { ok: true, event: 'Evolution triggered: ' + prog.prevStage + ' -> ' + prog.nextStage + ' (' + s.displayedRoute + ').', prog };
    }
    if (a === 'rest' || a === 'recover' || a === 'heal' || a === 'recover_vitality') {
        const method = normRecovery(args.method ?? args.raw ?? (a === 'heal' ? 'healing' : 'rest')) || 'rest';
        const gain = Number.isFinite(Number(args.amount)) ? clamp(args.amount, 1, 100) : (USER_RECOVERY_AMOUNTS[method] || 15);
        s.userVitality = clamp(s.userVitality + gain, 0, 100);
        if (s.userVitality >= 100 || method === 'sleep' || method === 'full') s.lastDrain = 0;
        updateMoodAndNeed(s, null, null);
        return { ok: true, event: '{{user}} Vitality recovered via ' + method + ' (' + s.userVitality + '/100).', prog: evaluateProgression(s) };
    }
    if (a === 'pass_day') {
        const count = Number(String(args.raw || '').match(/(\\d+)/)?.[1] || 1);
        const neglect = args.neglected !== undefined ? Boolean(args.neglected) : !s.caredToday;
        applyDayRollover(s, count, neglect);
        updateMoodAndNeed(s, null, null);
        return { ok: true, event: 'Passed ' + count + ' day(s) (Day ' + s.day + ', Neglect ' + s.neglectDays + ').', prog: evaluateProgression(s) };
    }
    if (a === 'reset') {
        const fresh = initState();
        return { ok: true, resetState: fresh, event: 'State reset to Awakened (Storm Door).', prog: evaluateProgression(fresh) };
    }
    return { ok: true, event: 'Inspected ' + s.name + ' (' + s.stage + ' / ' + s.routeTag + ').', prog: evaluateProgression(s) };
}

function buildInjection(s, summary, prog) {
    const lines = [
        '[SCRIPT_EVENT] ' + summary,
        'Authoritative State: Name=' + s.name + ', Stage=' + s.stage + ', Route=' + s.routeTag + ', Succubus Vitality=' + s.succubusVitality + '/100, Sustenance Need=' + s.sustenanceNeed + '/100, {{user}} Vitality=' + s.userVitality + '/100, Last Drain=' + s.lastDrain + ', Protection=' + s.protection + ', Day=' + s.day + ', Neglect=' + s.neglectDays + '.',
        'Voice: ' + s.voiceGuidance + '. Appearance: ' + s.appearanceGuidance + '.',
        'Do NOT print a text HUD block in prose (GameFramework renders the live visual Card HUD). Never decide {{user}} thoughts, consent, or choices.',
    ];
    if (prog?.stageChanged) lines.push('STAGE TRANSITION (' + prog.prevStage + ' -> ' + prog.nextStage + '): Narrate the visible shift in horns, wings, tail, aura, posture, and voice naturally.');
    return lines.join('\\n');
}

function onBeforeGenerate(state, ctx) {
    let s = ensureState(state);
    const notes = [];
    const dm = Math.max(0, Number(ctx?.time?.deltaMinutes || 0));
    if (dm > 0) {
        const decay = Math.floor(dm / 15);
        if (decay > 0) { s.succubusVitality = clamp(s.succubusVitality - decay, 0, 100); notes.push('Elapsed ' + dm + 'm: Succubus Vitality -' + decay + '.'); }
        const regen = Math.floor(dm / 30);
        if (regen > 0 && s.userVitality < 100) { s.userVitality = clamp(s.userVitality + regen, 0, 100); if (s.userVitality >= 100) s.lastDrain = 0; }
    }
    if (ctx?.time?.dayChanged) { applyDayRollover(s, 1, false); notes.push('Day rollover -> Day ' + s.day + ' (Neglect ' + s.neglectDays + ').'); }

    const cmd = ctx?.command;
    if (!cmd || !(cmd.subcommand || cmd.action)) {
        updateMoodAndNeed(s, null, null);
        const prog = evaluateProgression(s);
        const out = { state: s, portraitUrl: prog.portraitUrl };
        if (prog.appendMarkdown) out.appendMarkdown = prog.appendMarkdown;
        if (prog.stageChanged || s.sustenanceNeed >= 75 || s.userVitality <= 30 || notes.length) {
            if (s.sustenanceNeed >= 75) notes.push('HIGH SUSTENANCE NEED (' + s.sustenanceNeed + '/100): Show aura flicker and hunger pressure (never blood craving).');
            if (s.userVitality <= 30) notes.push('LOW {{user}} VITALITY (' + s.userVitality + '/100): Show physical exhaustion consequences.');
            out.promptInjection = buildInjection(s, notes.join(' '), prog);
        }
        return out;
    }

    const sub = cmd.subcommand || cmd.action;
    const raw = cmd.rawArgs ?? cmd.argsText ?? '';
    const res = runAction(s, sub, { raw });
    if (res.resetState) s = res.resetState;
    const out = { state: s, portraitUrl: res.prog?.portraitUrl || s.portraitUrl, promptInjection: buildInjection(s, res.ok ? res.event : res.error, res.prog) };
    if (res.prog?.appendMarkdown) out.appendMarkdown = res.prog.appendMarkdown;
    return out;
}

function onToolCall(state, call) {
    let s = ensureState(state);
    const res = runAction(s, call?.action, call?.args || {});
    if (res.resetState) s = res.resetState;
    const out = {
        state: s,
        portraitUrl: res.prog?.portraitUrl || s.portraitUrl,
        toolResult: {
            ok: res.ok,
            event: res.event || res.error,
            stageChanged: Boolean(res.prog?.stageChanged),
            stage: s.stage,
            route: s.routeTag,
            succubusVitality: s.succubusVitality,
            sustenanceNeed: s.sustenanceNeed,
            userVitality: s.userVitality,
            protection: s.protection,
            mood: s.mood,
            need: s.need,
            voiceGuidance: s.voiceGuidance,
            appearanceGuidance: s.appearanceGuidance,
        },
    };
    if (res.prog?.appendMarkdown) out.appendMarkdown = res.prog.appendMarkdown;
    return out;
}

function onAfterGenerate(state) {
    const s = ensureState(state);
    const prog = evaluateProgression(s);
    const out = { state: s, portraitUrl: prog.portraitUrl };
    if (prog.appendMarkdown) out.appendMarkdown = prog.appendMarkdown;
    return out;
}
`.trim();

const SUCCUBUS_IFRAME_HTML = `<!doctype html><html><head><meta charset="utf-8"><style>
body{margin:0;padding:10px;background:#14111c;color:#f4e8ff;font-family:system-ui,sans-serif;font-size:12px}
.top{display:flex;gap:10px;align-items:center;margin-bottom:8px}
.top img{width:64px;height:64px;border-radius:10px;object-fit:cover;border:1px solid #e879f9}
.pill{display:inline-block;padding:2px 7px;border-radius:99px;background:rgba(232,121,249,.18);border:1px solid rgba(232,121,249,.45);font-size:11px;margin:2px 3px 0 0}
.bar{height:7px;background:#261f36;border-radius:99px;overflow:hidden;margin:3px 0 7px}
.fill{height:100%;background:linear-gradient(90deg,#e879f9,#ec4899)}
.kv{display:flex;justify-content:space-between;font-size:11.5px}
</style></head><body><div id="root">Waiting for state...</div><script>
window.addEventListener('message', (e) => {
  if (e.data?.type !== 'gf_state') return;
  const s = e.data.data || {};
  document.getElementById('root').innerHTML =
    '<div class="top">' + (s.portraitUrl ? '<img src="' + s.portraitUrl + '"/>' : '') +
    '<div><strong>♡ ' + (s.name || 'Unknown') + '</strong><div><span class="pill">' + (s.stage || 'Awakened') + '</span><span class="pill">' + (s.routeTag || 'Undefined') + '</span></div></div></div>' +
    '<div class="kv"><span>Succubus Vitality</span><span>' + (s.succubusVitality ?? 50) + '/100</span></div><div class="bar"><div class="fill" style="width:' + (s.succubusVitality ?? 50) + '%"></div></div>' +
    '<div class="kv"><span>Sustenance Need</span><span>' + (s.sustenanceNeed ?? 50) + '/100</span></div><div class="bar"><div class="fill" style="width:' + (s.sustenanceNeed ?? 50) + '%;background:#f43f5e"></div></div>' +
    '<div class="kv"><span>User Vitality</span><span>' + (s.userVitality ?? 100) + '/100</span></div><div class="bar"><div class="fill" style="width:' + (s.userVitality ?? 100) + '%;background:#10b981"></div></div>' +
    '<div class="kv"><span>Mood: ' + (s.mood || 'Lost') + '</span><span>Prot: ' + (s.protection || 'none') + ' · Day ' + (s.day ?? 0) + '</span></div>';
});
</script></body></html>`;

export const MY_SUCCUBUS_COMPANION_SCRIPT = {
    format: 'GameFramework.Script',
    schemaVersion: 2,
    id: 'succubus_companion',
    name: 'My Succubus Companion',
    icon: '♡',
    description: 'GameFramework-native raising simulator for My Succubus Companion (Thalorim): 5 monotone stages, 10 weighted routes locking at Defined, mucosal vitality drain x protection matrix, World Clock sync, 4-tab visual Card HUD, and approved evolution portraits.',
    language: 'javascript',
    scope: 'character',
    enabled: true,
    boundCharacters: ['My Succubus Companion'],
    commandPrefix: '!succubus',
    stripCommand: false,
    toolEnabled: true,
    toolName: 'Script_SuccubusCompanion',
    toolDescription: 'Update or inspect My Succubus Companion state during natural RP when no !succubus command ran pre-turn.',
    actions: [
        { name: 'set_name', description: 'Record the name given to or chosen by the companion.' },
        { name: 'set_rule', description: 'Add a household rule or feeding boundary.' },
        { name: 'protection', description: 'Set active anti-drain protection (none|condom|dental barrier|charm|ward).' },
        { name: 'contact', description: 'Resolve mucosal contact vitality drain (kiss|oral|vaginal|anal|tail|prolonged).' },
        { name: 'feed', description: 'Feed via affection|praise|dream|magic|admiration|vitality|food.' },
        { name: 'train', description: 'Train discipline|control|domesticity|predation|confidence|empathy|pride|restraint|dominance|submission.' },
        { name: 'comfort', description: 'Offer shelter, warmth, reassurance, or emotional comfort.' },
        { name: 'evolve', description: 'Advance to the next evolution milestone.' },
        { name: 'pass_day', description: 'Advance one in-world day and evaluate care vs neglect.' },
        { name: 'recover_vitality', description: 'Restore {{user}} mortal vitality (rest|meal|sleep|healing|full).' },
        { name: 'status', description: 'Inspect current companion state and guidance.' },
    ],
    gmPrompt: `<succubus_companion>
- GameFramework renders the live visual Card HUD for My Succubus Companion. Do NOT output raw text HUD blocks (\`♡ My Succubus Companion ...\`) in prose; write pure narrative prose only.
- When the user writes natural RP (naming her, setting a rule, comforting, feeding, training, mucosal contact/kissing, changing protection, passing a day, or {{user}} resting/healing) WITHOUT a \`!succubus\` command, call \`Script_SuccubusCompanion\` mid-turn so the script calculates exact vitality drain, stat shifts, route lean/lock, and stage evolution.
- If \`[SCRIPT_EVENT]\` states a \`!succubus\` command already ran pre-turn, do NOT re-call \`Script_SuccubusCompanion\` — narrate the outcome faithfully.
- On stage transitions (Awakened -> Imprinted -> Shaped -> Defined -> Ascendant), narrate the visible shift in horns, wings, tail, aura, posture, and voice naturally without speaking system terms aloud.
- She is a succubus, not a vampire: never frame her hunger as blood craving or biting. Never decide {{user}}'s thoughts, feelings, speech, consent, or choices.
</succubus_companion>`,
    portraitUrl: 'https://ella.janitorai.com/media-approved/czR02_JLFS6MGsDdcvVbC.webp',
    schema: {},
    formulas: {},
    eventPacks: [],
    hudLayout: {
        title: 'My Succubus Companion',
        tabs: [
            {
                id: 'overview',
                label: '♡ Overview',
                widgets: [
                    { type: 'stat', label: 'Name', path: 'name' },
                    { type: 'badge', label: 'Stage', path: 'stage', tooltip: { title: 'Evolution Stage', badge: 'Monotone', description: 'Awakened -> Imprinted (100 Vitality) -> Shaped (50 stat) -> Defined (75 stat, Route Locks) -> Ascendant (100 stat).', effect: 'Never regresses unless reset.' } },
                    { type: 'badge', label: 'Route', path: 'routeTag', tooltip: { title: 'Succubus Route', badge: 'Emergent', description: 'Mutable lean during Imprinted/Shaped; locks permanently at Defined.', effect: 'Shapes voice, appearance, abilities, and drain intensity.' } },
                    { type: 'meter', label: 'Succubus Vitality', path: 'succubusVitality', max: 100, color: 'pink', tooltip: { title: 'Succubus Vitality', description: 'Reaching 100 triggers Imprinted evolution. Decays over elapsed time.', effect: 'Inverse of Sustenance Need.' } },
                    { type: 'meter', label: 'Sustenance Need', path: 'sustenanceNeed', max: 100, colorThresholds: [{ gte: 75, color: 'red' }, { gte: 50, color: 'orange' }, { gte: 0, color: 'purple' }], tooltip: { title: 'Sustenance Need', description: 'Hunger pressure for vital energy (not blood).', effect: '>=70 increases mucosal drain x1.35; >=75 causes aura instability.' } },
                    { type: 'meter', label: '{{user}} Vitality', path: 'userVitality', max: 100, colorThresholds: [{ lte: 30, color: 'red' }, { lte: 60, color: 'orange' }, { gte: 0, color: 'green' }], tooltip: { title: 'Mortal Vitality', description: 'Drained by mucosal contact; recovers via rest, meals, sleep, or healing.', effect: '<=25 is critically dangerous.' } },
                    { type: 'stat', label: 'Mood', path: 'mood' },
                    { type: 'stat', label: 'Current Need', path: 'need' },
                    { type: 'badge', label: 'Protection', path: 'protection', tooltip: { title: 'Anti-Drain Protection', description: 'Active barrier reducing mucosal vitality drain.', effect: 'Ward 0.15x | Condom 0.2x (genital/anal/tail) | Dental 0.25x (kiss/oral) | Charm 0.4x.' } },
                    { type: 'stat', label: 'Timeline', path: 'daySummary' },
                    {
                        type: 'buttons',
                        label: 'Quick Actions (Click = fill chat, Shift+Click = instant)',
                        buttons: [
                            { label: '🤗 Comfort', command: '!succubus comfort' },
                            { label: '✨ Praise', command: '!succubus feed: praise' },
                            { label: '💗 Affection', command: '!succubus feed: affection' },
                            { label: '💤 Rest (+15 Vit)', command: '!succubus rest', direct: true },
                            { label: '🌙 Pass Day', command: '!succubus pass-day' },
                        ],
                    },
                ],
            },
            {
                id: 'stats',
                label: '📊 Stats & Routes',
                widgets: [
                    { type: 'meter', label: 'Next Evolution', path: 'nextMilestonePct', max: 100, color: 'purple' },
                    { type: 'stat', label: 'Milestone', path: 'nextMilestoneLabel' },
                    { type: 'divider' },
                    { type: 'meter', label: 'Bond', path: 'bond', max: 100, color: 'pink', tooltip: { title: 'Bond', description: 'Emotional attachment to {{user}}.', effect: 'Shapes Perfect Housewife, Loyal Demon Wife, Guardian, Gentle Companion.' } },
                    { type: 'meter', label: 'Trust', path: 'trust', max: 100, color: 'green', tooltip: { title: 'Trust', description: 'Sense of safety and honesty.', effect: 'Shapes Gentle Companion, Perfect Housewife; prevents Starved Horror.' } },
                    { type: 'meter', label: 'Discipline', path: 'discipline', max: 100, color: 'blue', tooltip: { title: 'Discipline', description: 'Boundary respect and self-restraint.', effect: 'Prevents Chaotic Temptress; shapes Guardian, Court, Huntress, Balanced.' } },
                    { type: 'meter', label: 'Control', path: 'control', max: 100, color: 'purple', tooltip: { title: 'Control', description: 'Mastery over aura, wings, tail, and feeding.', effect: 'Reduces accidents; shapes Balanced, Court, Guardian.' } },
                    { type: 'meter', label: 'Domesticity', path: 'domesticity', max: 100, color: 'pink' },
                    { type: 'meter', label: 'Predation', path: 'predation', max: 100, color: 'red' },
                    { type: 'meter', label: 'Empathy', path: 'empathy', max: 100, color: 'green' },
                    { type: 'meter', label: 'Pride', path: 'pride', max: 100, color: 'purple' },
                    { type: 'meter', label: 'Confidence', path: 'confidence', max: 100, color: 'orange' },
                    { type: 'meter', label: 'Temptation', path: 'tempt', max: 100, color: 'pink' },
                    { type: 'meter', label: 'Dominance', path: 'dom', max: 100, color: 'red' },
                    { type: 'meter', label: 'Submission', path: 'sub', max: 100, color: 'blue' },
                    { type: 'spoiler_list', label: 'Top Route Tendencies (Hidden)', path: 'topRoutesList' },
                ],
            },
            {
                id: 'care',
                label: '⚡ Care & Train',
                widgets: [
                    { type: 'input_action', label: 'Name Companion', placeholder: 'Give her a name (e.g. Mira)...', buttonLabel: 'Name', command: '!succubus name: {value}', direct: true },
                    { type: 'input_action', label: 'Add Household Rule', placeholder: 'Add rule (e.g. Ask before feeding)...', buttonLabel: '+ Rule', command: '!succubus set-rule: {value}', direct: true },
                    {
                        type: 'buttons',
                        label: 'Protection Mode (Instant)',
                        direct: true,
                        buttons: [
                            { label: 'None', command: '!succubus protection: none' },
                            { label: 'Condom', command: '!succubus protection: condom' },
                            { label: 'Dental', command: '!succubus protection: dental barrier' },
                            { label: 'Charm', command: '!succubus protection: charm' },
                            { label: 'Ward', command: '!succubus protection: ward', primary: true },
                        ],
                    },
                    {
                        type: 'buttons',
                        label: 'Feed Sources',
                        buttons: [
                            { label: 'Affection', command: '!succubus feed: affection' },
                            { label: 'Praise', command: '!succubus feed: praise' },
                            { label: 'Dream', command: '!succubus feed: dream' },
                            { label: 'Magic', command: '!succubus feed: magic' },
                            { label: 'Admiration', command: '!succubus feed: admiration' },
                            { label: 'Vitality', command: '!succubus feed: vitality' },
                            { label: 'Food', command: '!succubus feed: food' },
                        ],
                    },
                    {
                        type: 'buttons',
                        label: 'Training Drills',
                        buttons: [
                            { label: 'Discipline', command: '!succubus train: discipline' },
                            { label: 'Control', command: '!succubus train: control' },
                            { label: 'Domesticity', command: '!succubus train: domesticity' },
                            { label: 'Predation', command: '!succubus train: predation' },
                            { label: 'Empathy', command: '!succubus train: empathy' },
                            { label: 'Pride', command: '!succubus train: pride' },
                            { label: 'Confidence', command: '!succubus train: confidence' },
                            { label: 'Restraint', command: '!succubus train: restraint' },
                            { label: 'Dominance', command: '!succubus train: dominance' },
                            { label: 'Submission', command: '!succubus train: submission' },
                        ],
                    },
                    {
                        type: 'buttons',
                        label: 'Mucosal Contact',
                        buttons: [
                            { label: 'Kiss', command: '!succubus contact: kiss' },
                            { label: 'Oral', command: '!succubus contact: oral' },
                            { label: 'Vaginal', command: '!succubus contact: vaginal' },
                            { label: 'Anal', command: '!succubus contact: anal' },
                            { label: 'Tail', command: '!succubus contact: tail' },
                            { label: 'Prolonged', command: '!succubus contact: prolonged' },
                        ],
                    },
                    {
                        type: 'buttons',
                        label: 'Recover {{user}} Vitality & Milestones',
                        buttons: [
                            { label: 'Meal (+20)', command: '!succubus recover: meal', direct: true },
                            { label: 'Sleep (+40)', command: '!succubus recover: sleep', direct: true },
                            { label: 'Heal (+50)', command: '!succubus heal', direct: true },
                            { label: '★ Trigger Evolve', command: '!succubus evolve' },
                        ],
                    },
                ],
            },
            {
                id: 'intimacy',
                label: '📜 Rules & Profile',
                widgets: [
                    { type: 'badge', label: 'Intimacy Stance', path: 'intimacyStance' },
                    { type: 'stat', label: 'Safety', path: 'intimacySafety' },
                    { type: 'list', label: 'Emerging Themes', path: 'intimacyThemes' },
                    { type: 'divider' },
                    { type: 'list', label: 'Household Rules', path: 'rules' },
                    { type: 'divider' },
                    { type: 'stat', label: 'Voice', path: 'voiceGuidance' },
                    { type: 'stat', label: 'Drain Profile', path: 'drainNote' },
                    { type: 'button', label: '↺ Reset Companion State', command: '!succubus reset', direct: true },
                ],
            },
        ],
    },
    customHtml: SUCCUBUS_IFRAME_HTML,
    code: SUCCUBUS_CODE,
};

export const MY_SUCCUBUS_COMPANION_CARTRIDGE = {
    format: CARTRIDGE_FORMAT,
    version: CARTRIDGE_VERSION,
    name: 'My Succubus Companion (Thalorim Companion-Sim)',
    description: 'Tailored GameFramework cartridge: enables Scripting/Card HUD, World State & Clock, Author\'s Notebook (amnesia secrets), NPCs (Thalorim visitors), CYOA, Writing Craft, and Dynamic Temporary Trackers; disables RPG Sheet/Classes/Combat/Bonds for zero stat duplication.',
    exportedAt: '2026-12-06T00:00:00.000Z',
    groups: ['blueprints', 'trackers', 'writing', 'rpgCombat', 'scripts'],
    payload: {
        blueprints: {
            blueprintId: 'scripted_game',
            modules: {
                world: true,
                bonds: false,
                notebook: true,
                npcs: true,
                customTrackers: true,
                chatter: true,
                cyoa: true,
                writingCraft: true,
                rpgSheet: false,
                economy: false,
                factions: false,
                combat: false,
                lorebookAgent: true,
                worldProgression: false,
                classSystem: false,
                scripting: true,
                dungeonMaps: false,
                sceneView: false,
                companion: true,
            },
        },
        trackers: {
            world: { timeFormat: 'day_12h', staleAfterTurns: 8, maxThreads: 4, maxTimers: 3, maxOffscreen: 4 },
            customTrackers: { schemas: [], dynamicEnabled: true, maxTemporary: 3, maxPermanent: 2 },
        },
        writing: {
            writingCraft: {
                enabled: true,
                styleId: 'literary',
                banListMode: 'short',
                storyConfig: {
                    pov: 'third person',
                    pace: 'slow-burn',
                    tone: 'intimate, magical, cozy danger',
                    genre: 'domestic fantasy companion-sim',
                },
                addons: { strictUserAgency: true, noPlotArmor: false, immersiveHtml: false, thinkingCap: true },
            },
        },
        rpgCombat: {
            diceStrictness: 'off',
        },
        scripts: {
            library: [MY_SUCCUBUS_COMPANION_SCRIPT],
        },
    },
};
