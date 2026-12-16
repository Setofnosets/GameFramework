/**
 * 3-Tab Declarative Card HUD Layout for Aethelis Paths.
 * - Tab 1: Scene (active lock/PONR banner, player sync, present/pinned MCs)
 * - Tab 2: Roster (unmet MCs masked as "???", met MCs with blurred spoiler route hints)
 * - Tab 3: Controls (manual !aethelis overrides for flags, stats, advancing, and unlocking RL)
 */

export const AETHELIS_HUD_LAYOUT = {
    title: 'Aethelis — Paths & Bonds',
    tabs: [
        {
            id: 'scene',
            label: '✨ Scene',
            widgets: [
                {
                    type: 'badge',
                    label: 'Route Lock',
                    path: 'hud.lockBanner',
                    when: { path: 'hud.hasLock', op: '==', value: true },
                },
                {
                    type: 'stat',
                    label: 'Player Sync',
                    path: 'hud.playerSummary',
                },
                {
                    type: 'stat',
                    label: 'Roster',
                    path: 'hud.metSummary',
                },
                {
                    type: 'stat',
                    label: 'Notice',
                    path: 'hud.notice',
                    when: { path: 'hud.hasNotice', op: '==', value: true },
                },
                { type: 'divider' },
                {
                    type: 'repeat',
                    label: 'Active Main Characters',
                    path: 'hud.activeCards',
                    empty: 'No Main Characters in focus yet. Meet one in play or pin from Roster.',
                    title: '{title}',
                    subtitle: '{subtitle}',
                    widgets: [
                        { type: 'badge', label: 'Current Node', path: 'nodeLabel' },
                        { type: 'meter', label: 'Affection', path: 'affection', max: 100, color: 'pink' },
                        { type: 'meter', label: 'Trust', path: 'trust', max: 100, color: 'green' },
                        {
                            type: 'meter',
                            label: 'Power (Sub ↔ Dom)',
                            path: 'powerMeter',
                            max: 100,
                            colorThresholds: [
                                { gte: 70, color: 'red' },
                                { lte: 30, color: 'blue' },
                                { gte: 0, color: 'purple' },
                            ],
                        },
                        { type: 'badge', label: 'Dynamic', path: 'powerLabel' },
                        { type: 'stat', label: 'Unique / Counters', path: 'uniqueSummary' },
                        { type: 'spoiler_list', label: 'Next Transitions', path: 'spoilerNext' },
                        { type: 'button', label: '{pinLabel}', command: '{pinCmd}', direct: true },
                    ],
                },
            ],
        },
        {
            id: 'roster',
            label: '👥 Roster',
            widgets: [
                {
                    type: 'repeat',
                    label: 'Main Characters',
                    path: 'hud.rosterCards',
                    empty: 'No characters registered.',
                    title: '{title}',
                    subtitle: '{subtitle}',
                    widgets: [
                        { type: 'badge', label: 'Node', path: 'nodeLabel' },
                        { type: 'meter', label: 'Affection', path: 'affection', max: 100, color: 'pink', when: { path: 'met', op: '==', value: true } },
                        { type: 'meter', label: 'Trust', path: 'trust', max: 100, color: 'green', when: { path: 'met', op: '==', value: true } },
                        { type: 'badge', label: 'Dynamic', path: 'powerLabel', when: { path: 'met', op: '==', value: true } },
                        { type: 'stat', label: 'Unique / Counters', path: 'uniqueSummary', when: { path: 'met', op: '==', value: true } },
                        { type: 'stat', label: 'Closest Path', path: 'closestPath', spoiler: true, when: { path: 'met', op: '==', value: true } },
                        { type: 'spoiler_list', label: 'Next Transitions', path: 'spoilerNext', when: { path: 'met', op: '==', value: true } },
                        { type: 'button', label: '{pinLabel}', command: '{pinCmd}', direct: true, when: { path: 'met', op: '==', value: true } },
                    ],
                },
            ],
        },
        {
            id: 'controls',
            label: '🛠 Controls',
            widgets: [
                {
                    type: 'input_action',
                    label: 'Meet Character',
                    placeholder: 'vixxy | yukari | keros | sera',
                    buttonLabel: 'Meet',
                    command: '!aethelis meet {value}',
                    direct: true,
                },
                {
                    type: 'input_action',
                    label: 'Adjust Stat / Counter',
                    placeholder: 'e.g. yukari power +20 or vixxy level +50',
                    buttonLabel: 'Apply',
                    command: '!aethelis stat {value}',
                    direct: true,
                },
                {
                    type: 'input_action',
                    label: 'Set Story Flag',
                    placeholder: 'e.g. keros completed_exorcism_task',
                    buttonLabel: 'Set Flag',
                    command: '!aethelis flag {value}',
                    direct: true,
                },
                {
                    type: 'input_action',
                    label: 'Advance Node',
                    placeholder: 'e.g. vixxy Alliance_route',
                    buttonLabel: 'Advance',
                    command: '!aethelis advance {value}',
                    direct: true,
                },
                {
                    type: 'input_action',
                    label: 'Inspect Characters',
                    placeholder: 'all or vixxy, yukari',
                    buttonLabel: 'Inspect',
                    command: '!aethelis get {value}',
                },
                { type: 'divider' },
                {
                    type: 'buttons',
                    label: 'State Management',
                    direct: true,
                    buttons: [
                        { label: '🔓 Clear Route Lock', command: '!aethelis unlock' },
                        { label: '↺ Reset Script State', command: '!aethelis reset' },
                    ],
                },
            ],
        },
    ],
};
