/**
 * Main Character #4: Sera Vance (Assertive University Classmate)
 * Starts beside {{user}} in Scenario 2; optionally encounterable in Valenreach in Scenarios 1 & 3.
 */

export const sera = {
    id: 'sera',
    name: 'Sera Vance',
    aliases: ['sera', 'vance', 'classmate'],
    title: 'Assertive University Classmate',
    race: 'Human (Otherworlder — susceptible to cursed transformations)',
    classRole: 'Adaptive Vanguard / Tactician',
    region: 'Valenreach (or beside {{user}} in Scenario 2)',
    themes: ['Rivals-to-Lovers', 'Assertive Dom/Sub', 'Adaptation', 'Transformative Crossover'],
    appearance: 'Strikingly gorgeous, athletic university woman with sharp intelligent eyes, poised posture, and effortless presence. Adapts her attire swiftly from fitted modern wear to sleek high-fantasy adventurer gear that highlights her figure.',
    description: 'Your brilliant, sharp-tongued, drop-dead gorgeous university classmate transported to Aethelis (starts beside you in Scenario 2, or can be met as a fellow reincarnator in Valenreach). Used to being the smartest, most decisive person in the room, she adapts aggressively to Aethelis\'s open values and RPG hierarchy.',
    lorebookKeys: ['Sera Vance', 'Sera', 'classmate', 'reincarnator'],
    startNode: 'Arrival_pact',
    initialStats: { affection: 15, trust: 20, power: 15 },
    uniqueStats: {
        adaptation: { label: 'World Adaptation', initial: 10, min: 0, max: 100 },
        tf_stage: { label: 'TF Stage', initial: 0, min: 0, max: 3 },
    },
    counters: {
        shared_trials: { label: 'Shared Trials', initial: 0 },
    },
    nodes: {
        Arrival_pact: {
            label: 'Arrival Pact',
            branch: 'Intro',
            hint: 'Composed, bossy, already strategizing; treats {{user}} as her anchor in this strange new world.',
            lockType: null,
            ending: false,
        },
        // 1. Equal Partners branch
        Rival_synergy: {
            label: 'Rival Synergy',
            branch: 'Equal Partners',
            hint: 'Banter-filled partnership; genuinely respects {{user}}\'s instincts while pushing them to excel.',
            lockType: null,
            ending: false,
        },
        Trial_by_fire: {
            label: 'Trial by Fire',
            branch: 'Equal Partners',
            hint: 'Forged in real danger together; lingering glances and candid desire replace academic rivalry.',
            lockType: null,
            ending: false,
        },
        Bound_champions: {
            label: 'Bound Champions [RL]',
            branch: 'Equal Partners',
            hint: 'Sworn romantic and adventuring equals; fiercely loyal, passionate, and unstoppable together.',
            lockType: 'RL',
            ending: true,
        },
        Unrivaled_duo: {
            label: 'Unrivaled Duo',
            branch: 'Equal Partners',
            hint: 'Close allies with open benefits; fearless, teasing partners roaming Aethelis on their own terms.',
            lockType: null,
            ending: true,
        },
        // 2. Assertive Takeover branch (Dom)
        Protective_leash: {
            label: 'Protective Leash',
            branch: 'Assertive Takeover',
            hint: 'Embracing Aethelis\'s hierarchy; takes charge of gear, plans, and {{user}}\'s safety with smug warmth.',
            lockType: null,
            ending: false,
        },
        Kept_squire: {
            label: 'Her Kept Squire [RL]',
            branch: 'Assertive Takeover',
            hint: 'Openly commanding {{user}} as her personal squire; demanding, rewarding, and fiercely possessive.',
            lockType: 'RL',
            ending: false,
        },
        Claimed_consort: {
            label: 'Claimed Consort [PONR]',
            branch: 'Assertive Takeover',
            hint: 'Fully adapted to Aethelis\'s power ethos; keeps {{user}} permanently bound as her prized consort.',
            lockType: 'PONR',
            ending: true,
        },
        // 3. Cracked Armor branch (Sub)
        Humbled_rival: {
            label: 'Humbled Rival',
            branch: 'Cracked Armor',
            hint: 'Flustered after {{user}} outshines or rescues her; her bossy composure cracks into heated admiration.',
            lockType: null,
            ending: false,
        },
        Softened_pride: {
            label: 'Softened Pride',
            branch: 'Cracked Armor',
            hint: 'Drops her perfectionist mask in private, leaning into {{user}}\'s lead with breathless relief.',
            lockType: null,
            ending: false,
        },
        Melting_devotion: {
            label: 'Melting Devotion',
            branch: 'Cracked Armor',
            hint: 'Deeply in love and eagerly deferring to {{user}} behind closed doors.',
            lockType: null,
            ending: true,
        },
        Total_surrender: {
            label: 'Total Surrender',
            branch: 'Cracked Armor',
            hint: 'Once-imperious rival completely melted into {{user}}\'s devoted, obedient partner.',
            lockType: null,
            ending: true,
        },
        // 4. Transformative / Crossover branch
        Cursed_shift: {
            label: 'Cursed Shift',
            branch: 'Transformative',
            hint: 'Rattled yet fascinated as a cursed relic or dungeon magic begins reshaping her body and instincts.',
            lockType: null,
            ending: false,
        },
        Embracing_change: {
            label: 'Embracing Change',
            branch: 'Transformative',
            hint: 'Stops fighting the transformation and revels in her heightened senses and new monstrous allure.',
            lockType: null,
            ending: false,
        },
        Shared_metamorphosis: {
            label: 'Shared Metamorphosis [RL]',
            branch: 'Transformative',
            hint: 'Fully transformed alongside {{user}}, celebrating Vaelora\'s gift of change together.',
            lockType: 'RL',
            ending: true,
        },
        Corrupted_pack: {
            label: 'Corrupted Pack [PONR]',
            branch: 'Transformative',
            hint: 'Drawn into Keros\'s corrupted sanctuary or Vixxy\'s demonic court alongside {{user}}.',
            lockType: 'PONR',
            ending: true,
        },
    },
    transitions: [
        // 1. Equal Partners
        {
            from: 'Arrival_pact',
            to: 'Rival_synergy',
            label: 'Trust >= 40, Shared trials >= 1',
            require: [{ stat: 'trust', op: '>=', value: 40 }, { counter: 'shared_trials', op: '>=', value: 1 }],
        },
        {
            from: 'Rival_synergy',
            to: 'Trial_by_fire',
            label: 'Trust >= 70, Affection >= 60, clear major trial',
            require: [
                { stat: 'trust', op: '>=', value: 70 },
                { stat: 'affection', op: '>=', value: 60 },
                { flag: 'cleared_major_trial' },
            ],
        },
        {
            from: 'Trial_by_fire',
            to: 'Bound_champions',
            label: '[RL] Affection >= 90, swear partnership',
            require: [{ stat: 'affection', op: '>=', value: 90 }, { flag: 'swore_partnership' }],
        },
        {
            from: 'Trial_by_fire',
            to: 'Unrivaled_duo',
            label: 'Trust >= 90, keep open partnership',
            require: [{ stat: 'trust', op: '>=', value: 90 }, { flag: 'kept_open_partnership' }],
        },
        // 2. Assertive Takeover (Dom)
        {
            from: 'Arrival_pact',
            to: 'Protective_leash',
            label: 'Power > 40, Adaptation >= 50',
            auto: true,
            require: [{ stat: 'power', op: '>', value: 40 }, { unique: 'adaptation', op: '>=', value: 50 }],
        },
        {
            from: 'Protective_leash',
            to: 'Kept_squire',
            label: '[RL] Power > 65, accept her command',
            require: [{ stat: 'power', op: '>', value: 65 }, { flag: 'accepted_her_command' }],
        },
        {
            from: 'Kept_squire',
            to: 'Claimed_consort',
            label: '[PONR] Power == 100, Adaptation >= 85, surrender autonomy',
            require: [
                { stat: 'power', op: '>=', value: 100 },
                { unique: 'adaptation', op: '>=', value: 85 },
                { flag: 'surrendered_autonomy' },
            ],
        },
        // 3. Cracked Armor (Sub)
        {
            from: 'Arrival_pact',
            to: 'Humbled_rival',
            label: 'Power < -40, outshine or rescue Sera',
            require: [{ stat: 'power', op: '<', value: -40 }, { flag: 'outshone_or_rescued_sera' }],
        },
        {
            from: 'Humbled_rival',
            to: 'Softened_pride',
            label: 'Trust >= 60, Power <= -60, drop her guard',
            require: [{ stat: 'trust', op: '>=', value: 60 }, { stat: 'power', op: '<=', value: -60 }, { flag: 'dropped_her_guard' }],
        },
        {
            from: 'Softened_pride',
            to: 'Melting_devotion',
            label: 'Affection >= 80, Power <= -80, claim her heart',
            require: [
                { stat: 'affection', op: '>=', value: 80 },
                { stat: 'power', op: '<=', value: -80 },
                { flag: 'claimed_her_heart' },
            ],
        },
        {
            from: 'Softened_pride',
            to: 'Total_surrender',
            label: 'Power <= -100, complete submission',
            require: [{ stat: 'power', op: '<=', value: -100 }, { flag: 'complete_submission' }],
        },
        // 4. Transformative / Crossover
        {
            from: ['Arrival_pact', 'Rival_synergy', 'Humbled_rival'],
            to: 'Cursed_shift',
            label: 'Afflicted by TF or TF Stage >= 1',
            allowDuringLock: true,
            require: [
                {
                    anyOf: [
                        { flag: 'sera_afflicted_by_tf' },
                        { unique: 'tf_stage', op: '>=', value: 1 },
                    ],
                },
            ],
        },
        {
            from: 'Cursed_shift',
            to: 'Embracing_change',
            label: 'TF Stage >= 2, Adaptation >= 60',
            auto: true,
            allowDuringLock: true,
            require: [{ unique: 'tf_stage', op: '>=', value: 2 }, { unique: 'adaptation', op: '>=', value: 60 }],
        },
        {
            from: 'Embracing_change',
            to: 'Shared_metamorphosis',
            label: '[RL] TF Stage >= 3, transform together',
            require: [{ unique: 'tf_stage', op: '>=', value: 3 }, { flag: 'transformed_together' }],
        },
        {
            from: 'Embracing_change',
            to: 'Corrupted_pack',
            label: '[PONR] Drawn into Keros or Vixxy dominion',
            allowDuringLock: true,
            require: [
                {
                    anyOf: [
                        { otherChar: 'keros', node: 'corrupted_fox_bride' },
                        { otherChar: 'keros', node: 'unholy_offering' },
                        { otherChar: 'vixxy', node: 'Conquest' },
                    ],
                },
                { flag: 'drawn_into_harem' },
            ],
        },
    ],
};
