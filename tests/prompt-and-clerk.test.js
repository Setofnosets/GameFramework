import { describe, it, expect } from 'vitest';
import { createDefaultConfig } from '../src/core/config/blueprints.js';
import { composePromptZones } from '../src/core/prompt/composer.js';
import { applyContextBudget } from '../src/core/prompt/budgeter.js';
import { buildCyoaDirective, parseCyoaChoices, stripOldCyoaFromChat } from '../src/core/prompt/cyoa.js';
import { buildClerkMessages, parseClerkResponse, shouldAutoTriggerClerk } from '../src/modules/clerk-protocol.js';
import { worldModule } from '../src/modules/world.js';
import { bondsModule } from '../src/modules/bonds.js';
import { npcsModule } from '../src/modules/npcs.js';
import { writingCraftModule } from '../src/modules/writing-craft.js';

describe('Two-Zone Prompt Composer & Smart Context Budgeter', () => {
    it('separates Static and Dynamic zones and never asks narrator to emit state blocks', () => {
        const cfg = createDefaultConfig('narrative_adventure');
        cfg.writingCraft.enabled = true;
        const world = worldModule.apply(worldModule.empty(), {
            time: 'Day 1, 10:00 AM',
            location: 'Harbor',
            pc: { outfit: 'Wool sweater' },
        }, { seq: 1 }).state;

        const out = composePromptZones({
            config: cfg,
            state: { world },
            modules: { world: worldModule, bonds: bondsModule, npcs: npcsModule, writingCraft: writingCraftModule },
            userName: 'Alex',
        });

        expect(out.staticText).toContain('do NOT output tracker blocks');
        expect(out.dynamicText).toContain('<Current_Info>');
        expect(out.dynamicText).toContain('Wool sweater');
        expect(out.dynamicText).toContain('<CYOA_Instructions>');
        expect(out.xray.totalTokens).toBeGreaterThan(0);
    });

    it('compacts and omits lower-priority sections when token budget is tight', () => {
        const res = applyContextBudget([
            { id: 'world', label: 'World', priority: 10, required: true, fullText: 'A'.repeat(400), compactText: 'A'.repeat(120) },
            { id: 'chatter', label: 'Chatter', priority: 2, fullText: 'B'.repeat(400) },
        ], 120);
        expect(res.omitted.map(x => x.id)).toContain('chatter');
        expect(res.totalTokens).toBeLessThanOrEqual(120);
    });
});

describe('Inline CYOA & T-4 Stripper', () => {
    it('builds directives, parses choices, and strips older choices without mutating input', () => {
        const dir = buildCyoaDirective({ slots: [{ type: 'NORMAL', label: 'Talk' }] });
        expect(dir).toContain('exactly 1');

        const parsed = parseCyoaChoices('Story text.\n<choices><button>Ask her</button><button>Leave</button></choices>');
        expect(parsed).toEqual(['Ask her', 'Leave']);

        const chat = Array.from({ length: 6 }, (_, i) => ({
            is_user: false,
            mes: `Turn ${i} <choices><button>Opt ${i}</button></choices>`,
        }));
        const stripped = stripOldCyoaFromChat(chat, 4);
        expect(stripped[0].mes).not.toContain('<choices>');
        expect(stripped[1].mes).not.toContain('<choices>');
        expect(stripped[2].mes).toContain('<choices>');
        expect(chat[0].mes).toContain('<choices>'); // original untouched
    });
});

describe('Batched Clerk Protocol', () => {
    it('builds a single batched prompt and recovers fenced/trailing-comma JSON', () => {
        const cfg = createDefaultConfig('lite_rp');
        const msgs = buildClerkMessages({ config: cfg, state: {}, latestAssistantText: 'Elena smiled.' });
        expect(msgs.length).toBe(2);
        expect(msgs[0].content).toContain('"world"');

        const parsed = parseClerkResponse('```json\n{"summary": "Met Elena", "world": {"location": "Cafe",},}\n```');
        expect(parsed.ok).toBe(true);
        expect(parsed.summary).toBe('Met Elena');
        expect(parsed.updates.world.location).toBe('Cafe');
    });

    it('guards auto-Clerk against firing on greetings or during chat setup', () => {
        const greetingOnly = [{ is_user: false, mes: 'Welcome!' }];
        expect(shouldAutoTriggerClerk({ chat: greetingOnly, msgIndex: 0, clerkArmed: false })).toBe(false);
        expect(shouldAutoTriggerClerk({ chat: greetingOnly, msgIndex: 0, clerkArmed: true })).toBe(false);

        const activeChat = [
            { is_user: false, mes: 'Welcome!' },
            { is_user: true, mes: 'Hello there.' },
            { is_user: false, mes: 'She waves back.' },
        ];
        // Chat loaded/setup before user sends a message -> blocked
        expect(shouldAutoTriggerClerk({ chat: activeChat, msgIndex: 2, clerkArmed: false })).toBe(false);
        // Target is user message -> blocked
        expect(shouldAutoTriggerClerk({ chat: activeChat, msgIndex: 1, clerkArmed: true })).toBe(false);
        // Armed + assistant reply after a real user message -> allowed
        expect(shouldAutoTriggerClerk({ chat: activeChat, msgIndex: 2, clerkArmed: true })).toBe(true);

        // No prior non-system user message -> blocked
        const systemOnlyChat = [
            { is_user: false, mes: 'Intro' },
            { is_user: true, is_system: true, mes: 'System note' },
            { is_user: false, mes: 'Narrator continuation' },
        ];
        expect(shouldAutoTriggerClerk({ chat: systemOnlyChat, msgIndex: 2, clerkArmed: true })).toBe(false);
    });
});
