/**
 * Full Character Sheet Editor Modal (#gf-sheet-editor).
 * Directly edits PC attributes, skills, traits, categorized abilities, cantrips/spells, HD, and statuses.
 */

import { deepClone } from '../core/store/json-patch.js';
import { computeDerivedSheetStats } from '../core/rulesets/rulesets.js';
import { NO_SKILL_STAT, defaultSkillStat } from '../core/rulesets/skill-stats.js';
import { resolveSectionLayout } from '../core/entities/card-sections.js';
import { sectionInputsHtml, readSectionInputs, mergeSectionInputs, addCardSectionFormHtml, readAddCardSectionForm } from './card-sections-ui.js';
import { resolveCardProfile } from '../core/entities/card-profiles.js';
import { cardOverrideEditorHtml, readCardOverrideInputs, bindCardOverrideEditor } from './card-profile-editor.js';

function esc(s) {
    return String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

export function openSheetEditor({ runtime }) {
    const schema = runtime.getActiveSchema();
    const rpg = runtime.store.getState('rpgSheet');
    const draftPc = deepClone(rpg?.pc || {});
    const draftParty = deepClone(rpg?.party || {});
    let activeKey = 'pc';

    const backdrop = document.createElement('div');
    backdrop.id = 'gf-sheet-editor';
    backdrop.className = 'gf-modal-backdrop';

    function getActiveUnit() {
        return activeKey === 'pc' ? draftPc : (draftParty[activeKey] || draftPc);
    }

    function syncInputsToUnit(unit) {
        const nameEl = backdrop.querySelector('#se-name');
        if (!nameEl) return;
        unit.name = nameEl.value.trim() || 'Hero';
        unit.className = backdrop.querySelector('#se-class')?.value.trim() || '';
        const spEl = backdrop.querySelector('#se-species');
        if (spEl) unit.species = spEl.value.trim();
        const genderEl = backdrop.querySelector('#se-gender');
        if (genderEl) unit.gender = genderEl.value.trim();
        const bioEl = backdrop.querySelector('#se-bio');
        if (bioEl) unit.bio = bioEl.value.trim();
        const appEl = backdrop.querySelector('#se-appearance');
        if (appEl) unit.appearance = appEl.value.trim();
        const persEl = backdrop.querySelector('#se-personality');
        if (persEl) unit.personality = persEl.value.trim();
        const portEl = backdrop.querySelector('#se-portrait');
        if (portEl) unit.portrait = portEl.value.trim();
        if (backdrop.querySelector('.se-card-section')) {
            unit.sections = mergeSectionInputs(unit.sections, readSectionInputs(backdrop, 'se-card-section'));
        }
        unit.hp = Number(backdrop.querySelector('#se-hp')?.value) || 0;
        unit.maxHp = Math.max(1, Number(backdrop.querySelector('#se-maxhp')?.value) || 25);
        unit.willpower = Number(backdrop.querySelector('#se-wp')?.value) || 0;
        unit.maxWillpower = Math.max(1, Number(backdrop.querySelector('#se-maxwp')?.value) || 20);
        const hdDie = backdrop.querySelector('#se-hd-die')?.value.trim();
        if (hdDie !== undefined) {
            unit.hitDice = {
                die: hdDie || 'd8',
                cur: Number(backdrop.querySelector('#se-hd-cur')?.value) || 0,
                max: Math.max(1, Number(backdrop.querySelector('#se-hd-max')?.value) || 1),
            };
        }
        readCardOverrideInputs(backdrop, unit, schema);
        backdrop.querySelectorAll('.se-slot-spells').forEach(inp => {
            const lvl = inp.dataset.lvl;
            const pool = unit.spellSlots?.[lvl];
            if (!pool) return;
            const prev = new Map((pool.spells || []).map(sp => [String(typeof sp === 'string' ? sp : sp?.name || '').toLowerCase(), sp]));
            pool.spells = inp.value.split(',').map(x => x.trim()).filter(Boolean)
                .map(name => prev.get(name.toLowerCase()) || { name, category: `L${lvl} Spell`, description: '', effect: '' });
        });
        const cantripVal = backdrop.querySelector('#se-cantrips')?.value;
        if (cantripVal !== undefined) {
            const prevCantrips = new Map((unit.cantrips || []).map(c => [typeof c === 'string' ? c.toLowerCase() : String(c.name || '').toLowerCase(), c]));
            unit.cantrips = cantripVal.split(',').map(x => x.trim()).filter(Boolean)
                .map(name => prevCantrips.get(name.toLowerCase()) || { name, category: 'Cantrip', description: '', effect: '' });
        }
    }

    /** `auto` = what "Auto" resolves to; undefined for a skill that has no name yet. */
    function statOptions(current, auto) {
        const opt = (v, label) => `<option value="${esc(v)}" ${v === current ? 'selected' : ''}>${esc(label)}</option>`;
        return [
            opt('', auto === undefined ? 'Auto stat' : `Auto (${auto || 'none'})`),
            opt(NO_SKILL_STAT, 'No stat'),
            ...(schema.attributes || []).map(a => opt(a.id, a.id)),
        ].join('');
    }

    function render() {
        const pc = getActiveUnit();
        const derived = computeDerivedSheetStats(pc, schema, {}, pc.classBonuses || {});
        const partyEntries = Object.entries(draftParty);
        const saveDefs = (schema.saves || []).length
            ? schema.saves.map(s => (typeof s === 'string' ? { id: s, label: s.toUpperCase() } : s))
            : Object.keys(pc.saves || { fort: 2, ref: 2, will: 2 }).map(id => ({ id, label: id.toUpperCase() }));
        const slotEntries = Object.entries(pc.spellSlots || {});
        const hd = pc.hitDice || { die: 'd8', cur: 1, max: 1 };
        const vit = resolveCardProfile(schema, pc).vitals;

        backdrop.innerHTML = `
            <div class="gf-modal gf-combat-modal">
                <div class="gf-modal-header">
                    <strong><i class="fa-solid fa-pen" aria-hidden="true"></i> Full Character Sheet Editor — ${esc(pc.name || 'Hero')}</strong>
                    <div class="gf-header-right">
                        <button type="button" class="gf-btn-xs gf-btn-primary gf-se-save">Save Sheet</button>
                        <button type="button" class="gf-icon-btn gf-se-close"><i class="fa-solid fa-xmark" aria-hidden="true"></i></button>
                    </div>
                </div>
                <div class="gf-modal-body">
                    <div class="gf-chips" style="margin-bottom:8px;">
                        <button type="button" class="gf-btn-xs se-tab ${activeKey === 'pc' ? 'gf-btn-primary' : ''}" data-key="pc">PC: ${esc(draftPc.name || 'Hero')}</button>
                        ${partyEntries.map(([k, m]) => `<button type="button" class="gf-btn-xs se-tab ${activeKey === k ? 'gf-btn-primary' : ''}" data-key="${esc(k)}">${esc(m.name || k)}</button>`).join('')}
                    </div>

                    <div class="gf-form-grid">
                        <div class="gf-form-row"><label>Name</label><input id="se-name" class="gf-input" value="${esc(pc.name || '')}" /></div>
                        <div class="gf-form-row"><label>Class</label><input id="se-class" class="gf-input" value="${esc(pc.className || '')}" /></div>
                        <div class="gf-form-row"><label>Species / Race</label><input id="se-species" class="gf-input" value="${esc(pc.species || '')}" placeholder="e.g. High Elf, Human..." /></div>
                        <div class="gf-form-row"><label>Gender</label><input id="se-gender" class="gf-input" value="${esc(pc.gender || '')}" placeholder="e.g. Woman, Man, Non-binary..." /></div>
                        <div class="gf-form-row"><label>Portrait URL</label><input id="se-portrait" class="gf-input" value="${esc(pc.portrait || '')}" placeholder="https:// or /characters/..." /></div>
                        <div class="gf-form-row"><label>${vit.hp.label === 'HP' ? 'HP / Max HP' : `${esc(vit.hp.label)} / Max`}</label><div class="gf-form-inline"><input id="se-hp" type="number" class="gf-input" value="${pc.hp ?? 25}" /><input id="se-maxhp" type="number" class="gf-input" value="${pc.maxHp ?? 25}" /></div></div>
                        <div class="gf-form-row"><label>${esc(vit.willpower.label)} / Max</label><div class="gf-form-inline"><input id="se-wp" type="number" class="gf-input" value="${pc.willpower ?? 20}" /><input id="se-maxwp" type="number" class="gf-input" value="${pc.maxWillpower ?? 20}" /></div></div>
                    </div>
                    <div class="gf-form-grid" style="margin-top:6px;">
                        <div class="gf-form-row"><label>Appearance</label><input id="se-appearance" class="gf-input" value="${esc(pc.appearance || '')}" /></div>
                        <div class="gf-form-row"><label>Personality</label><input id="se-personality" class="gf-input" value="${esc(pc.personality || '')}" /></div>
                    </div>
                    <div class="gf-form-row" style="margin-top:4px;"><label>Bio / Background</label><textarea id="se-bio" class="gf-input" rows="2">${esc(pc.bio || '')}</textarea></div>
                    <details class="gf-card-sections" ${Object.keys(pc.sections || {}).length ? 'open' : ''} style="margin-top:6px;">
                        <summary class="gf-section-label" style="cursor:pointer;">Character Card (goals, likes, flaws, ...)</summary>
                        <div class="gf-grid-2" style="gap:6px;margin-top:4px;">
                            ${sectionInputsHtml(resolveSectionLayout(runtime.getConfig?.(), pc), pc.sections, { cls: 'se-card-section' })}
                            ${addCardSectionFormHtml('se-cs')}
                        </div>
                    </details>
                    ${cardOverrideEditorHtml(schema, pc)}

                    <div class="gf-section-label">Attributes (${esc(schema.name)} · ${esc(schema.modifierMode)})</div>
                    <div class="gf-stat-grid gf-stat-grid-edit">
                        ${(schema.attributes || []).map(a => {
                            const mod = derived.modifiers[a.id] ?? 0;
                            return `
                                <div class="gf-card" style="margin:0;">
                                    <div class="gf-muted-sm">${esc(a.label)} (${esc(a.id)})</div>
                                    <div class="gf-form-inline" style="margin:4px 0 0;">
                                        <input type="number" class="gf-input se-attr" data-id="${a.id}" value="${derived.scores[a.id]}" style="width:60px;flex:1 1 auto;" />
                                        <span class="gf-badge">${mod >= 0 ? '+' : ''}${mod}</span>
                                    </div>
                                </div>
                            `;
                        }).join('')}
                    </div>

                    <div class="gf-section-label">Saving Throws & Hit Dice</div>
                    <div class="gf-form-inline" style="flex-wrap:wrap;gap:6px;">
                        ${saveDefs.map(s => `
                            <label class="gf-muted-sm">${esc(s.label || s.id)}
                                <input type="number" class="gf-input se-save-inp" data-id="${esc(s.id)}" value="${pc.saves?.[s.id] ?? 0}" style="width:58px;" />
                            </label>
                        `).join('')}
                        <label class="gf-muted-sm">Hit Die <input id="se-hd-die" class="gf-input" value="${esc(hd.die || 'd8')}" style="width:55px;" /></label>
                        <label class="gf-muted-sm">HD Cur/Max <input id="se-hd-cur" type="number" class="gf-input" value="${hd.cur ?? 1}" style="width:50px;" />/<input id="se-hd-max" type="number" class="gf-input" value="${hd.max ?? 1}" style="width:50px;" /></label>
                    </div>

                    <div class="gf-section-label">Spell Slots</div>
                    <div style="display:flex;flex-direction:column;gap:6px;">
                        ${slotEntries.map(([lvl, pool]) => `
                            <div class="gf-form-inline" style="gap:6px;align-items:center;">
                                <span class="gf-chip">L${esc(lvl)}:
                                    <input type="number" class="gf-input se-slot-cur" data-lvl="${esc(lvl)}" value="${pool.cur ?? 0}" style="width:45px;" /> /
                                    <input type="number" class="gf-input se-slot-max" data-lvl="${esc(lvl)}" value="${pool.max ?? 0}" style="width:45px;" />
                                </span>
                                <input class="gf-input se-slot-spells" data-lvl="${esc(lvl)}" placeholder="Spells (comma-separated)" value="${esc((pool.spells || []).map(sp => (typeof sp === 'string' ? sp : sp?.name)).filter(Boolean).join(', '))}" style="flex:1;" />
                                <button type="button" class="gf-icon-btn se-del-slot" data-lvl="${esc(lvl)}" title="Remove slot level"><i class="fa-solid fa-xmark" aria-hidden="true"></i></button>
                            </div>
                        `).join('')}
                        <div><button type="button" id="se-add-slot" class="gf-btn-xs">+ Add Slot Level</button></div>
                    </div>

                    <div class="gf-section-label">Timed Statuses (${(pc.statuses || []).length})</div>
                    <div class="gf-form-inline">
                        <input id="se-st-name" class="gf-input" placeholder="Status name (e.g. Exhausted)" style="flex:1;" />
                        <input id="se-st-hrs" type="number" class="gf-input" placeholder="Hours (optional)" style="width:110px;" />
                        <button type="button" id="se-add-st" class="gf-btn-xs">+ Add Status</button>
                    </div>
                    <div class="gf-chips">${(pc.statuses || []).map((st, i) => {
                        const label = typeof st === 'string' ? st : `${st.name}${st.remainingHours != null ? ` (${st.remainingHours}h)` : ''}`;
                        return `<span class="gf-chip">${esc(label)} <button type="button" class="gf-icon-btn se-del-st" data-i="${i}"><i class="fa-solid fa-xmark" aria-hidden="true"></i></button></span>`;
                    }).join('')}</div>

                    <div class="gf-section-label">Skills (${(pc.skills || []).length})</div>
                    <div class="gf-form-inline">
                        <input id="se-sk-name" class="gf-input" placeholder="Skill name" style="flex:1;" />
                        <input id="se-sk-bonus" type="number" class="gf-input" value="2" style="width:65px;" />
                        <select id="se-sk-stat" class="gf-input" style="width:110px;" title="Attribute added to this skill">${statOptions('')}</select>
                        <input id="se-sk-desc" class="gf-input" placeholder="Description" style="flex:1;" />
                        <input id="se-sk-eff" class="gf-input" placeholder="Mechanical effect" style="flex:1;" />
                        <button type="button" id="se-add-sk" class="gf-btn-xs">+ Add Skill</button>
                    </div>
                    <div class="gf-chips">${(pc.skills || []).map((s, i) => `<span class="gf-chip">${esc(typeof s === 'string' ? s : s.name)} ${derived.skills[i].total >= 0 ? '+' : ''}${derived.skills[i].total} <select class="gf-input se-sk-stat" data-i="${i}" style="width:auto;padding:0 4px;" title="Attribute added to this skill" aria-label="Attribute for ${esc(typeof s === 'string' ? s : s.name)}">${statOptions(s?.statId || '', defaultSkillStat(typeof s === 'string' ? s : s.name, schema))}</select> <button type="button" class="gf-icon-btn se-del-sk" data-i="${i}"><i class="fa-solid fa-xmark" aria-hidden="true"></i></button></span>`).join('')}</div>

                    <div class="gf-section-label">Traits (${(pc.traits || []).length})</div>
                    <div class="gf-form-inline">
                        <input id="se-tr-name" class="gf-input" placeholder="Trait name" />
                        <input id="se-tr-desc" class="gf-input" placeholder="Description" style="flex:1;" />
                        <input id="se-tr-eff" class="gf-input" placeholder="Mechanical effect" style="flex:1;" />
                        <button type="button" id="se-add-tr" class="gf-btn-xs">+ Add Trait</button>
                    </div>
                    <div class="gf-chips">${(pc.traits || []).map((t, i) => `<span class="gf-chip">${esc(t.name)} <button type="button" class="gf-icon-btn se-del-tr" data-i="${i}"><i class="fa-solid fa-xmark" aria-hidden="true"></i></button></span>`).join('')}</div>

                    <div class="gf-section-label">Abilities (${(pc.abilities || []).length})</div>
                    <div class="gf-form-inline">
                        <select id="se-ab-cat" class="gf-select-xs"><option>Active</option><option>Passive</option><option>Utility</option><option>Noncombat</option></select>
                        <input id="se-ab-name" class="gf-input" placeholder="Ability name" />
                        <input id="se-ab-desc" class="gf-input" placeholder="Description" style="flex:1;" />
                        <input id="se-ab-eff" class="gf-input" placeholder="Mechanical effect" style="flex:1;" />
                        <button type="button" id="se-add-ab" class="gf-btn-xs">+ Add Ability</button>
                    </div>
                    <div class="gf-chips">${(pc.abilities || []).map((a, i) => `<span class="gf-chip">[${esc(a.category || 'Active')}] ${esc(a.name)} <button type="button" class="gf-icon-btn se-del-ab" data-i="${i}"><i class="fa-solid fa-xmark" aria-hidden="true"></i></button></span>`).join('')}</div>

                    <div class="gf-section-label">Cantrips (comma-separated)</div>
                    <input id="se-cantrips" class="gf-input" value="${esc((pc.cantrips || []).map(c => typeof c === 'string' ? c : c.name).join(', '))}" />
                </div>
            </div>
        `;

        backdrop.querySelector('.gf-se-close').addEventListener('click', () => backdrop.remove());
        bindCardOverrideEditor(backdrop, getActiveUnit, () => syncInputsToUnit(getActiveUnit()), render);
        backdrop.querySelectorAll('.se-tab').forEach(btn => btn.addEventListener('click', () => {
            syncInputsToUnit(getActiveUnit());
            activeKey = btn.dataset.key;
            render();
        }));
        backdrop.querySelector('.gf-se-save').addEventListener('click', () => {
            syncInputsToUnit(getActiveUnit());
            const before = activeKey === 'pc' ? rpg?.pc : rpg?.party?.[activeKey];
            const unit = getActiveUnit();
            const classChanged = String(unit.className || '').trim() !== String(before?.className || '').trim();
            if (activeKey === 'pc') {
                runtime.store.recordUserEdit('rpgSheet', { delta: { pc: draftPc }, summary: `Edited ${draftPc.name}'s sheet` });
            } else {
                const member = draftParty[activeKey];
                runtime.store.recordUserEdit('rpgSheet', { delta: { partyAdd: [member] }, summary: `Edited party member ${member.name}` });
            }
            // A class typed on the sheet becomes that character's class in the Class System.
            const cfg = runtime.getConfig?.() || {};
            if (classChanged && unit.className && cfg.modules?.classSystem) {
                const cs = runtime.store.getState('classSystem')?.state;
                const comp = activeKey === 'pc' ? null : Object.values(cs?.companions || {})
                    .find(c => String(c?.name || '').toLowerCase().trim() === String(unit.name || '').toLowerCase().trim());
                if (activeKey === 'pc' || comp) {
                    runtime.store.recordUserEdit('classSystem', {
                        delta: { ...(comp ? { targetCompanionId: comp.id } : {}), transition: { targetName: unit.className, kind: 'base' } },
                        summary: `Class set on sheet: ${unit.className}`,
                    });
                }
                runtime.syncClassToRpgSheet?.();
            }
            backdrop.remove();
        });
        backdrop.querySelector('#se-cs-add')?.addEventListener('click', () => {
            syncInputsToUnit(pc);
            const def = readAddCardSectionForm(backdrop, 'se-cs', resolveSectionLayout(runtime.getConfig?.(), pc, { includeHidden: true }).map(e => e.id));
            if (!def) return;
            pc.customSections = [...(pc.customSections || []), def];
            render();
        });
        backdrop.querySelectorAll('.gf-card-section-remove').forEach(b => b.addEventListener('click', (e) => {
            e.preventDefault();
            syncInputsToUnit(pc);
            const id = b.dataset.section;
            pc.customSections = (pc.customSections || []).filter(d => d.id !== id);
            if (pc.sections) delete pc.sections[id];
            render();
        }));
        backdrop.querySelectorAll('.se-attr').forEach(inp => inp.addEventListener('change', () => {
            pc.attributes = { ...(pc.attributes || {}), [inp.dataset.id]: Number(inp.value) || 0 };
            render();
        }));
        backdrop.querySelectorAll('.se-save-inp').forEach(inp => inp.addEventListener('change', () => {
            pc.saves = { ...(pc.saves || {}), [inp.dataset.id]: Number(inp.value) || 0 };
        }));
        backdrop.querySelectorAll('.se-slot-cur').forEach(inp => inp.addEventListener('change', () => {
            pc.spellSlots = pc.spellSlots || {};
            pc.spellSlots[inp.dataset.lvl] = { ...(pc.spellSlots[inp.dataset.lvl] || { max: 1 }), cur: Number(inp.value) || 0 };
        }));
        backdrop.querySelectorAll('.se-slot-max').forEach(inp => inp.addEventListener('change', () => {
            pc.spellSlots = pc.spellSlots || {};
            pc.spellSlots[inp.dataset.lvl] = { ...(pc.spellSlots[inp.dataset.lvl] || { cur: 0 }), max: Math.max(0, Number(inp.value) || 0) };
        }));
        backdrop.querySelectorAll('.se-del-slot').forEach(btn => btn.addEventListener('click', () => {
            syncInputsToUnit(getActiveUnit());
            if (pc.spellSlots) delete pc.spellSlots[btn.dataset.lvl];
            render();
        }));
        backdrop.querySelector('#se-add-slot')?.addEventListener('click', () => {
            syncInputsToUnit(pc);
            pc.spellSlots = pc.spellSlots || {};
            const nextLvl = String(Math.max(0, ...Object.keys(pc.spellSlots).map(Number).filter(Number.isFinite)) + 1);
            pc.spellSlots[nextLvl] = { cur: 1, max: 1, spells: [] };
            render();
        });
        backdrop.querySelector('#se-add-st')?.addEventListener('click', () => {
            const name = backdrop.querySelector('#se-st-name').value.trim();
            if (!name) return;
            const hrsRaw = backdrop.querySelector('#se-st-hrs').value;
            const entry = hrsRaw !== '' && Number.isFinite(Number(hrsRaw))
                ? { name, remainingHours: Math.max(1, Number(hrsRaw)), durationHours: Math.max(1, Number(hrsRaw)) }
                : name;
            pc.statuses = [...(pc.statuses || []), entry];
            render();
        });
        backdrop.querySelectorAll('.se-del-st').forEach(b => b.addEventListener('click', () => { pc.statuses.splice(Number(b.dataset.i), 1); render(); }));
        backdrop.querySelector('#se-add-sk').addEventListener('click', () => {
            const name = backdrop.querySelector('#se-sk-name').value.trim();
            if (!name) return;
            pc.skills = [...(pc.skills || []), {
                name,
                statId: backdrop.querySelector('#se-sk-stat').value,
                bonus: Number(backdrop.querySelector('#se-sk-bonus').value) || 0,
                description: backdrop.querySelector('#se-sk-desc').value.trim(),
                effect: backdrop.querySelector('#se-sk-eff').value.trim(),
            }];
            render();
        });
        backdrop.querySelectorAll('.se-sk-stat').forEach(sel => sel.addEventListener('change', () => {
            syncInputsToUnit(pc);
            const sk = pc.skills[Number(sel.dataset.i)];
            pc.skills[Number(sel.dataset.i)] = { ...(typeof sk === 'string' ? { name: sk, bonus: 0 } : sk), statId: sel.value };
            render();
        }));
        backdrop.querySelectorAll('.se-del-sk').forEach(b => b.addEventListener('click', () => { pc.skills.splice(Number(b.dataset.i), 1); render(); }));
        backdrop.querySelector('#se-add-tr').addEventListener('click', () => {
            const name = backdrop.querySelector('#se-tr-name').value.trim();
            if (!name) return;
            pc.traits = [...(pc.traits || []), {
                name,
                category: 'Trait',
                description: backdrop.querySelector('#se-tr-desc').value.trim(),
                effect: backdrop.querySelector('#se-tr-eff').value.trim(),
            }];
            render();
        });
        backdrop.querySelectorAll('.se-del-tr').forEach(b => b.addEventListener('click', () => { pc.traits.splice(Number(b.dataset.i), 1); render(); }));
        backdrop.querySelector('#se-add-ab').addEventListener('click', () => {
            const name = backdrop.querySelector('#se-ab-name').value.trim();
            if (!name) return;
            pc.abilities = [...(pc.abilities || []), {
                id: `ab_${Date.now()}`,
                name,
                category: backdrop.querySelector('#se-ab-cat').value,
                description: backdrop.querySelector('#se-ab-desc').value.trim(),
                effect: backdrop.querySelector('#se-ab-eff').value.trim(),
            }];
            render();
        });
        backdrop.querySelectorAll('.se-del-ab').forEach(b => b.addEventListener('click', () => { pc.abilities.splice(Number(b.dataset.i), 1); render(); }));
    }

    document.body.appendChild(backdrop);
    render();
}
