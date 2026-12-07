/**
 * Starter Script Templates for Script Studio (Tier 1 Declarative, Tier 2 JS, Tier 2 Python).
 * Pure JS — zero DOM/SillyTavern dependencies.
 */

import { MY_SUCCUBUS_COMPANION_SCRIPT } from './succubus-companion-script.js';

export const SCRIPT_TEMPLATES = {
    succubus_companion: MY_SUCCUBUS_COMPANION_SCRIPT,
    declarative_companion: {
        name: 'Declarative EventPack Companion',
        icon: '✨',
        language: 'declarative',
        scope: 'global',
        commandPrefix: '!bond',
        schema: {
            con: { type: 'number', default: 12, min: 1, max: 30 },
            maxHp: { type: 'number', default: 80, min: 10, max: 500 },
            affection: { type: 'meter', default: 25, min: 0, max: 100 },
            energy: { type: 'meter', default: 80, min: 0, max: 100 },
            stage: { type: 'string', default: 'Acquaintance' },
        },
        formulas: {
            maxHp: '20 + con * 5',
        },
        eventPacks: [
            {
                id: 'unlock_close_friend',
                name: 'Close Friend Milestone',
                once: true,
                when: [{ path: 'affection', op: '>=', value: 50 }],
                then: {
                    set: { stage: 'Close Friend' },
                    injectEvent: 'Milestone reached: Your bond has deepened to Close Friend!',
                },
            },
        ],
        hudLayout: {
            title: 'Companion Status',
            tabs: [
                {
                    id: 'main',
                    label: 'Status',
                    widgets: [
                        { type: 'badge', label: 'Stage', path: 'stage' },
                        { type: 'meter', label: 'Affection', path: 'affection', max: 100 },
                        { type: 'meter', label: 'Energy', path: 'energy', max: 100 },
                        { type: 'stat', label: 'Max HP (Formula)', path: 'maxHp' },
                    ],
                },
            ],
        },
        customHtml: '<html><body style="font-family:sans-serif;color:#e8ecf4;background:#141722;padding:10px;"><h3 style="margin:0 0 6px;">Custom Iframe HUD</h3><div id="out">Waiting for state...</div><script>window.addEventListener("message",e=>{if(e.data&&e.data.type==="gf_state"){document.getElementById("out").textContent=JSON.stringify(e.data.data,null,2);}});</script></body></html>',
    },

    js_companion: {
        name: 'JS Command + Tool Companion',
        icon: '⚡',
        language: 'javascript',
        scope: 'global',
        commandPrefix: '!comp',
        stripCommand: true,
        toolEnabled: true,
        actions: [
            { name: 'gift', description: 'Give a gift to boost affection' },
            { name: 'rest', description: 'Restore energy to 100' },
        ],
        schema: {
            affection: { type: 'meter', default: 30, min: 0, max: 100 },
            energy: { type: 'meter', default: 75, min: 0, max: 100 },
            giftsGiven: { type: 'number', default: 0, min: 0, max: 999 },
        },
        hudLayout: {
            title: 'JS Companion HUD',
            tabs: [
                {
                    id: 'main',
                    label: 'Overview',
                    widgets: [
                        { type: 'meter', label: 'Affection', path: 'affection', max: 100 },
                        { type: 'meter', label: 'Energy', path: 'energy', max: 100 },
                        { type: 'stat', label: 'Gifts Given', path: 'giftsGiven' },
                        { type: 'button', label: '🎁 Give Gift (!comp gift)', command: '!comp gift' },
                        { type: 'button', label: '💤 Rest (!comp rest)', command: '!comp rest' },
                    ],
                },
            ],
        },
        code: `function initState() {
  return { affection: 30, energy: 75, giftsGiven: 0 };
}

function onBeforeGenerate(state, ctx) {
  const next = Object.assign({}, state);
  if (ctx.command && ctx.command.action === 'gift') {
    next.affection = Math.min(100, (next.affection || 0) + 10);
    next.giftsGiven = (next.giftsGiven || 0) + 1;
    console.log('Gift given! Affection ->', next.affection);
    return { state: next, promptInjection: 'Player gave a thoughtful gift (+10 Affection).', stripCommand: true };
  }
  if (ctx.command && ctx.command.action === 'rest') {
    next.energy = 100;
    return { state: next, promptInjection: 'Rested and recovered full energy.', stripCommand: true };
  }
  return { state: next };
}

function onToolCall(state, call) {
  const next = Object.assign({}, state);
  if (call.action === 'gift') {
    next.affection = Math.min(100, (next.affection || 0) + 10);
    next.giftsGiven = (next.giftsGiven || 0) + 1;
    return { state: next, toolResult: { ok: true, affection: next.affection } };
  }
  if (call.action === 'rest') {
    next.energy = 100;
    return { state: next, toolResult: { ok: true, energy: 100 } };
  }
  return { state: next, toolResult: { ok: false, reason: 'Unknown action' } };
}`,
    },

    python_hearth: {
        name: 'Python (Pyodide) Hearth Tracker',
        icon: '🐍',
        language: 'python',
        scope: 'global',
        commandPrefix: '!hearth',
        schema: {
            warmth: { type: 'meter', default: 60, min: 0, max: 100 },
            wood: { type: 'number', default: 5, min: 0, max: 99 },
        },
        hudLayout: {
            title: 'Hearth Fire',
            tabs: [{ id: 'main', label: 'Fire', widgets: [
                { type: 'meter', label: 'Warmth', path: 'warmth', max: 100 },
                { type: 'stat', label: 'Firewood', path: 'wood' },
                { type: 'button', label: '🔥 Add Wood', command: '!hearth stoke' },
            ] }],
        },
        code: `def init_state(ctx):
    return {'warmth': 60, 'wood': 5}

def on_before_generate(state, ctx):
    nxt = dict(state or {})
    cmd = ctx.get('command') if ctx else None
    if cmd and cmd.get('action') == 'stoke' and nxt.get('wood', 0) > 0:
        nxt['wood'] = nxt.get('wood', 0) - 1
        nxt['warmth'] = min(100, nxt.get('warmth', 0) + 25)
        print('Stoked hearth! Warmth =', nxt['warmth'])
        return {'state': nxt, 'promptInjection': 'The hearth blazes warmly (+25 Warmth).', 'stripCommand': True}
    return {'state': nxt}`,
    },
};
