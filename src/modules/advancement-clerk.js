/**
 * Clerk prompt pieces for the advancement profile: the rpgSheet JSON fields (awardXp sizes,
 * proposeLevelUp, skillProgress) and the earned-only rubric text per mode.
 * Pure JS — zero DOM/SillyTavern dependencies.
 */

import {
    earnsXp,
    isCurrencyMode,
    skillGrowthByUse,
    partyEarnsXp,
    DEFAULT_SKILL_TICKS,
} from '../core/rulesets/advancement.js';

/**
 * JSON schema lines for the rpgSheet block. Each line starts with "\n  " and ends with ",",
 * so the result can replace the old `"awardXp": 0,` line in place ('' when nothing applies).
 */
export function advancementClerkFields(adv) {
    if (!adv) return '\n  "awardXp": { "size": "minor|moderate|major|milestone", "reason": "short in-story reason" },';
    const lines = [];
    if (earnsXp(adv)) {
        lines.push(`"awardXp": { "size": "minor|moderate|major|milestone", "reason": "short in-story reason"${partyEarnsXp(adv) ? ', "unit": "optional: pc or one party member key (omit = whole party)"' : ''} },`);
    }
    if (adv.mode === 'milestone') {
        lines.push('"proposeLevelUp": { "reason": "the milestone the story just reached" },');
    }
    if (skillGrowthByUse(adv)) {
        lines.push('"skillProgress": [{ "unit": "pc", "skill": "exact sheet skill name", "amount": "minor|moderate|major", "reason": "how the skill was used" }],');
    }
    return lines.map(l => `\n  ${l}`).join('');
}

/** Rubric lines (each starting with "- ") for the Clerk system prompt. */
export function advancementClerkRules(adv) {
    if (!adv) return [];
    const out = [];
    const src = adv.xp?.sources || {};
    if (adv.mode === 'xp_levels' && earnsXp(adv)) {
        if (src.clerk) {
            out.push(`- ${adv.xpLabel} Rubric (Earned-Only): send rpgSheet.awardXp only when the latest reply shows a real accomplishment; omit it for idle chatter, travel, shopping or recaps. "minor" = small win (clever solution, minor discovery, tense scene survived), "moderate" = a scene goal achieved, "major" = a hard victory or key discovery, "milestone" = an arc-defining achievement. At most one award per turn; the system turns the size into points.`);
        } else {
            out.push(`- Do not send rpgSheet.awardXp: ${adv.xpLabel} only comes from the game's own sources.`);
        }
        const auto = [
            src.combat ? 'winning a fight on the combat board' : '',
            src.quests ? 'completing a quest (questsUpdate status "completed"; questsAdd entries may carry "xpReward": "minor|moderate|major|milestone")' : '',
        ].filter(Boolean);
        if (auto.length && src.clerk) out.push(`- ${adv.xpLabel} for ${auto.join(' and ')} is granted automatically: never award extra for the same thing.`);
        if (partyEarnsXp(adv) && src.clerk) out.push(`- Party ${adv.xpLabel} is ${adv.partyXp === 'split' ? 'split between' : 'shared by'} the whole party automatically; set "unit" only for a personal achievement of one member.`);
    } else if (isCurrencyMode(adv) && src.clerk) {
        out.push(`- ${adv.currencyLabel} Rubric (Earned-Only): rpgSheet.awardXp grants ${adv.currencyLabel} (the points the player spends on growth) for real accomplishments only: "minor" small win, "moderate" scene goal achieved, "major" hard victory or key discovery, "milestone" arc-defining achievement. Nothing for idle chatter. There are no character levels.`);
    } else if (adv.mode === 'milestone') {
        out.push('- Milestone leveling (no XP): send rpgSheet.proposeLevelUp { "reason" } ONLY when the latest reply completes a major story milestone (an arc resolved, a boss defeated, a key goal achieved). Never for ordinary progress, and never while the sheet already shows [LEVEL UP READY]. The player confirms the level-up.');
    } else if (adv.mode === 'none') {
        out.push('- This system has no XP or levels: never send rpgSheet.awardXp or level changes.');
    }
    if (skillGrowthByUse(adv)) {
        const t = adv.skillGrowth?.sizes || DEFAULT_SKILL_TICKS;
        out.push(`- Skill Growth Rubric (Earned-Only): rpgSheet.skillProgress ticks a sheet skill the character actually USED meaningfully in the latest reply: "minor" (+${t.minor}) routine success under pressure, "moderate" (+${t.moderate}) decisive use in a scene, "major" (+${t.major}) a remarkable feat or dedicated training. Nothing for idle mentions, skills that were not used, or skills already [READY TO IMPROVE]. Use exact sheet skill names and "unit": "pc" or a party member key.`);
    }
    return out;
}
