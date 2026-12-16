/**
 * Visual Skill Codex Tab + Campaign JSON/Lorebook Sync Tab inside #gf-class-codex.
 * Exceeds Combat-Multihog's raw JSON textarea with a full visual Skill Codex:
 * - Search + Intent/Status/Lock filters
 * - Create/Edit Custom Skill form + AI Auto-Compile Mechanics
 * - Scan Sheet & Classes backfill + Batch AI Compile Pending
 * - Lock/Unlock protection, Conflict badge, Delete
 * - Bidirectional SillyTavern Lorebook Mirror/Hydrate + Raw JSON Import/Export
 */

import {
    SKILL_TYPES,
    SKILL_INTENTS,
    normalizeSkillEntry,
    slugifySkill,
} from '../core/rulesets/skill-registry.js';
import { tipAttr, hideRichTooltip } from './tooltip.js';

function esc(s) {
    return String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

export function renderSkillCodexTab({ runtime, state, rerender, setStatus }) {
    const reg = runtime.store.getState('skills') || { skills: {}, forms: {} };
    const allSkills = Object.values(reg.skills || {});
    const q = (state.skillQuery || '').trim().toLowerCase();
    const filter = state.skillFilter || 'all';

    const filtered = allSkills.filter(sk => {
        if (q) {
            const hay = `${sk.name} ${sk.brief || ''} ${sk.effectSummary || ''} ${(sk.tags || []).join(' ')}`.toLowerCase();
            if (!hay.includes(q)) return false;
        }
        if (filter === 'all') return true;
        if (filter === 'locked') return Boolean(sk.locked);
        if (filter === 'pending') return sk.status !== 'resolved';
        return sk.intent === filter;
    }).sort((a, b) => a.name.localeCompare(b.name));

    const pendingCount = allSkills.filter(s => !s.locked && s.status !== 'resolved').length;
    const editing = state.editingSkill;

    const editorHtml = editing ? `
        <div class="gf-inspect-panel" id="gf-skill-editor-panel">
            <div class="gf-card-title">
                <strong>${editing._isNew ? '✨ Create Custom Skill' : `✎ Editing: ${esc(editing.name)}`}</strong>
                <div class="gf-chips" style="margin:0;">
                    <button type="button" class="gf-btn-xs gf-sk-ai-fill"><i class="fa-solid fa-bolt" aria-hidden="true"></i> AI Compile Mechanics</button>
                    <button type="button" class="gf-btn-xs gf-btn-primary gf-sk-save">Save Skill</button>
                    <button type="button" class="gf-btn-xs gf-sk-cancel">Cancel</button>
                </div>
            </div>
            <div class="gf-form-grid" style="margin-top:6px;">
                <div class="gf-form-row"><label>Name</label><input id="sked-name" class="gf-input" value="${esc(editing.name || '')}" placeholder="e.g. Sunburst Cleave" /></div>
                <div class="gf-form-row"><label>Type</label>
                    <select id="sked-type" class="gf-input">${SKILL_TYPES.map(t => `<option value="${t}" ${editing.type === t ? 'selected' : ''}>${t}</option>`).join('')}</select>
                </div>
                <div class="gf-form-row"><label>Intent</label>
                    <select id="sked-intent" class="gf-input">${SKILL_INTENTS.filter(i => i !== 'unknown').map(i => `<option value="${i}" ${editing.intent === i ? 'selected' : ''}>${i}</option>`).join('')}</select>
                </div>
                <div class="gf-form-row"><label>Target & Range</label>
                    <div class="gf-form-inline">
                        <select id="sked-target" class="gf-select-xs">
                            ${['enemy', 'ally', 'self', 'any'].map(t => `<option value="${t}" ${editing.mechanics?.target === t ? 'selected' : ''}>${t}</option>`).join('')}
                        </select>
                        <input id="sked-range" type="number" class="gf-input" value="${editing.mechanics?.range ?? 1}" placeholder="Range" style="width:70px;" />
                    </div>
                </div>
            </div>
            <div class="gf-form-row" style="margin-top:4px;"><label>Description (Flavor / Concept)</label><input id="sked-brief" class="gf-input" value="${esc(editing.brief || '')}" placeholder="What the skill is and looks like" /></div>
            <div class="gf-form-row" style="margin-top:4px;"><label>Mechanical Effect Summary (shown in hover/tap popover)</label><input id="sked-eff" class="gf-input" value="${esc(editing.effectSummary || '')}" placeholder="e.g. Action (2/enc): 3d6 fire damage in r2 burst, Ref DC 14 half" /></div>
            <div class="gf-form-grid" style="margin-top:4px;">
                <div class="gf-form-row"><label>Damage Dice</label><input id="sked-dmg" class="gf-input" value="${esc(editing.mechanics?.damage || '')}" placeholder="e.g. 2d8+3" /></div>
                <div class="gf-form-row"><label>Willpower / Heal Dice</label>
                    <div class="gf-form-inline">
                        <input id="sked-wpdmg" class="gf-input" value="${esc(editing.mechanics?.willpowerDamage || '')}" placeholder="WP dmg" />
                        <input id="sked-heal" class="gf-input" value="${esc(editing.mechanics?.heal || '')}" placeholder="Heal dice" />
                    </div>
                </div>
                <div class="gf-form-row"><label>Save Ability & DC</label>
                    <div class="gf-form-inline">
                        <input id="sked-save" class="gf-input" value="${esc(editing.check?.save || '')}" placeholder="fort/ref/will" />
                        <input id="sked-dc" type="number" class="gf-input" value="${editing.check?.dc ?? ''}" placeholder="DC" style="width:70px;" />
                    </div>
                </div>
                <div class="gf-form-row"><label>Uses/Enc & Tags</label>
                    <div class="gf-form-inline">
                        <input id="sked-uses" type="number" class="gf-input" value="${editing.mechanics?.maxUses ?? ''}" placeholder="Uses" style="width:70px;" />
                        <input id="sked-tags" class="gf-input" value="${esc((editing.tags || []).join(', '))}" placeholder="fire, martial" />
                    </div>
                </div>
            </div>
            <div class="gf-chips" style="margin-top:6px;">
                <label class="gf-toggle-row"><input type="checkbox" id="sked-bonus" ${editing.mechanics?.bonusAction ? 'checked' : ''} /><span>Bonus Action</span></label>
                <label class="gf-toggle-row"><input type="checkbox" id="sked-unlim" ${editing.mechanics?.unlimited ? 'checked' : ''} /><span>Unlimited / At-Will</span></label>
                <label class="gf-toggle-row"><input type="checkbox" id="sked-lock" ${editing.locked ? 'checked' : ''} /><span><i class="fa-solid fa-lock" aria-hidden="true"></i> Lock (protect from auto-overwrite)</span></label>
            </div>
        </div>
    ` : '';

    const html = `
        <div class="gf-toolbar">
            <button type="button" class="gf-btn-xs gf-btn-primary gf-sk-new">+ New Custom Skill</button>
            <button type="button" class="gf-btn-xs gf-sk-scan"><i class="fa-solid fa-arrows-rotate" aria-hidden="true"></i> Scan Sheet & Classes</button>
            <button type="button" class="gf-btn-xs gf-sk-compile-all" ${pendingCount ? '' : 'disabled'}><i class="fa-solid fa-bolt" aria-hidden="true"></i> AI Compile Pending (${pendingCount})</button>
            <button type="button" class="gf-btn-xs gf-sk-clear-rec"><i class="fa-solid fa-recycle" aria-hidden="true"></i> Clear Unlocked Recipes</button>
        </div>

        ${editorHtml}

        <div class="gf-form-inline" style="margin-bottom:6px;">
            <input id="gf-sk-search" class="gf-input" value="${esc(state.skillQuery || '')}" placeholder="Search skills, effects, tags..." style="flex:1;" />
            <select id="gf-sk-filter" class="gf-select-xs">
                <option value="all" ${filter === 'all' ? 'selected' : ''}>All (${allSkills.length})</option>
                <option value="pending" ${filter === 'pending' ? 'selected' : ''}>Uncompiled (${pendingCount})</option>
                <option value="locked" ${filter === 'locked' ? 'selected' : ''}>Locked</option>
                ${SKILL_INTENTS.filter(i => i !== 'unknown').map(i => `<option value="${i}" ${filter === i ? 'selected' : ''}>${i}</option>`).join('')}
            </select>
        </div>

        <div class="gf-tier-grid" style="grid-template-columns: repeat(auto-fill, minmax(230px, 1fr));">
            ${filtered.length ? filtered.map(sk => {
                const m = sk.mechanics || {};
                const metaParts = [
                    `Source: ${sk.source}`,
                    `Status: ${sk.status}`,
                    sk.locked ? 'Locked' : '',
                    m.maxUses ? `${m.maxUses}/enc` : (m.unlimited ? 'At-Will' : ''),
                ].filter(Boolean).join(' • ');
                const tip = tipAttr({
                    title: sk.name,
                    badge: `${sk.type} · ${sk.intent}`,
                    description: sk.brief || 'No flavor description yet.',
                    effect: sk.effectSummary || 'Not yet compiled — click ⚡ AI Compile.',
                    meta: metaParts,
                });
                return `
                    <div class="gf-card" style="margin:0;">
                        <div class="gf-card-title">
                            <span class="gf-has-tip" ${tip}>${sk.locked ? '🔒 ' : ''}<strong>${esc(sk.name)}</strong></span>
                            <span class="gf-badge">${esc(sk.intent)}</span>
                        </div>
                        <div class="gf-muted-sm" style="margin:3px 0;">${esc(sk.effectSummary || sk.brief || 'Uncompiled skill')}</div>
                        <div class="gf-chips" style="margin:4px 0;">
                            <span class="gf-badge">${esc(sk.type)}</span>
                            <span class="gf-badge">${esc(sk.status)}</span>
                            <span class="gf-badge">${esc(sk.source)}</span>
                            ${m.damage ? `<span class="gf-chip">Dmg ${esc(m.damage)}</span>` : ''}
                            ${m.heal ? `<span class="gf-chip">Heal ${esc(m.heal)}</span>` : ''}
                            ${sk.check?.dc ? `<span class="gf-chip">${esc(sk.check.save.toUpperCase())} DC ${sk.check.dc}</span>` : ''}
                            ${sk.conflicts?.length ? `<span class="gf-badge" style="color:var(--gf-warn);"><i class="fa-solid fa-triangle-exclamation" aria-hidden="true"></i> ${sk.conflicts.length} conflict</span>` : ''}
                        </div>
                        <div class="gf-chips" style="margin:4px 0 0;">
                            <button type="button" class="gf-btn-xs gf-sk-compile-one" data-id="${esc(sk.id)}"><i class="fa-solid fa-bolt" aria-hidden="true"></i> Compile</button>
                            <button type="button" class="gf-btn-xs gf-sk-edit-one" data-id="${esc(sk.id)}"><i class="fa-solid fa-pen" aria-hidden="true"></i> Edit</button>
                            <button type="button" class="gf-btn-xs gf-sk-lock-one" data-id="${esc(sk.id)}">${sk.locked ? '🔓 Unlock' : '🔒 Lock'}</button>
                            <button type="button" class="gf-btn-xs gf-sk-del-one" data-id="${esc(sk.id)}"><i class="fa-solid fa-trash-can" aria-hidden="true"></i></button>
                        </div>
                    </div>
                `;
            }).join('') : '<div class="gf-empty">No skills match your filter. Click "+ New Custom Skill" or "🔄 Scan Sheet & Classes".</div>'}
        </div>
    `;

    function bind(root) {
        root.querySelector('#gf-sk-search')?.addEventListener('input', (e) => {
            state.skillQuery = e.target.value;
            rerender();
        });
        root.querySelector('#gf-sk-filter')?.addEventListener('change', (e) => {
            state.skillFilter = e.target.value;
            rerender();
        });
        root.querySelector('.gf-sk-new')?.addEventListener('click', () => {
            state.editingSkill = { _isNew: true, name: '', type: 'ability', intent: 'attack', brief: '', effectSummary: '', tags: [], locked: true, check: {}, mechanics: { target: 'enemy', range: 1 } };
            hideRichTooltip();
            rerender();
        });
        root.querySelector('.gf-sk-scan')?.addEventListener('click', () => {
            runtime.backfillSkillRegistry();
            setStatus('Scanned active RPG Sheet & Class Codex into Skill Registry.');
            rerender();
        });
        root.querySelector('.gf-sk-compile-all')?.addEventListener('click', async () => {
            setStatus('AI-compiling pending skills...');
            rerender();
            const res = await runtime.compilePendingSkills();
            setStatus(`Compiled ${res.compiled?.length || 0} skill(s)${res.fallbackCount ? ` (${res.fallbackCount} offline fallback)` : ''}.`);
            rerender();
        });
        root.querySelector('.gf-sk-clear-rec')?.addEventListener('click', () => {
            runtime.store.recordUserEdit('skills', { delta: { clearResolvedRecipes: true }, summary: 'Cleared unlocked skill recipes' });
            setStatus('Cleared unlocked resolved recipes (locked skills preserved).');
            rerender();
        });

        const readEditorDraft = () => {
            const name = root.querySelector('#sked-name')?.value.trim() || '';
            const saveAb = root.querySelector('#sked-save')?.value.trim().toLowerCase() || '';
            const dcRaw = root.querySelector('#sked-dc')?.value.trim();
            const usesRaw = root.querySelector('#sked-uses')?.value.trim();
            const intent = root.querySelector('#sked-intent')?.value || 'attack';
            return normalizeSkillEntry({
                ...(editing || {}),
                id: editing?._isNew ? slugifySkill(name) : (editing?.id || slugifySkill(name)),
                name,
                type: root.querySelector('#sked-type')?.value || 'ability',
                intent,
                brief: root.querySelector('#sked-brief')?.value.trim() || '',
                effectSummary: root.querySelector('#sked-eff')?.value.trim() || '',
                tags: (root.querySelector('#sked-tags')?.value || '').split(',').map(x => x.trim()).filter(Boolean),
                locked: Boolean(root.querySelector('#sked-lock')?.checked),
                source: 'manual',
                status: 'resolved',
                intentSource: 'manual',
                check: {
                    type: saveAb ? 'save' : (root.querySelector('#sked-dmg')?.value.trim() ? 'attack' : 'none'),
                    save: saveAb,
                    dc: dcRaw ? Number(dcRaw) : null,
                    halfOnSave: Boolean(saveAb),
                },
                mechanics: {
                    ...(editing?.mechanics || {}),
                    target: root.querySelector('#sked-target')?.value || 'enemy',
                    range: Number(root.querySelector('#sked-range')?.value) || 1,
                    damage: root.querySelector('#sked-dmg')?.value.trim() || '',
                    willpowerDamage: root.querySelector('#sked-wpdmg')?.value.trim() || '',
                    heal: root.querySelector('#sked-heal')?.value.trim() || '',
                    maxUses: usesRaw !== '' ? Number(usesRaw) : null,
                    bonusAction: Boolean(root.querySelector('#sked-bonus')?.checked),
                    unlimited: Boolean(root.querySelector('#sked-unlim')?.checked),
                    passive: intent === 'passive',
                    utility: intent === 'utility',
                    noncombat: intent === 'noncombat',
                },
            });
        };

        root.querySelector('.gf-sk-cancel')?.addEventListener('click', () => { state.editingSkill = null; rerender(); });
        root.querySelector('.gf-sk-save')?.addEventListener('click', () => {
            const draft = readEditorDraft();
            if (!draft.name) return;
            runtime.store.recordUserEdit('skills', { delta: { upsertSkill: draft, force: true }, summary: `Saved skill ${draft.name}` });
            state.editingSkill = null;
            setStatus(`Saved custom skill "${draft.name}".`);
            rerender();
        });
        root.querySelector('.gf-sk-ai-fill')?.addEventListener('click', async () => {
            const draft = readEditorDraft();
            if (!draft.name) { setStatus('Enter a Skill Name first to AI-compile.'); rerender(); return; }
            setStatus(`AI-compiling "${draft.name}"...`);
            rerender();
            const res = await runtime.compileSkill(draft.name, draft);
            if (res.ok && res.skill) {
                state.editingSkill = { ...res.skill, _isNew: editing?._isNew, locked: draft.locked };
                setStatus(`Compiled "${res.skill.name}"${res.fallback ? ' (offline fallback)' : ' (AI)'}. Review & Save!`);
                rerender();
            }
        });

        root.querySelectorAll('.gf-sk-compile-one').forEach(b => b.addEventListener('click', async () => {
            const sk = reg.skills?.[b.dataset.id];
            if (!sk) return;
            setStatus(`Compiling "${sk.name}"...`);
            rerender();
            const res = await runtime.compileSkill(sk.name, sk);
            if (res.ok && res.skill) {
                runtime.store.recordUserEdit('skills', { delta: { upsertSkill: res.skill, force: true }, summary: `Compiled ${sk.name}` });
                setStatus(`Compiled "${sk.name}"${res.fallback ? ' (offline fallback)' : ' (AI)'}.`);
                rerender();
            }
        }));
        root.querySelectorAll('.gf-sk-edit-one').forEach(b => b.addEventListener('click', () => {
            const sk = reg.skills?.[b.dataset.id];
            if (!sk) return;
            state.editingSkill = { ...sk, _isNew: false };
            hideRichTooltip();
            rerender();
        }));
        root.querySelectorAll('.gf-sk-lock-one').forEach(b => b.addEventListener('click', () => {
            runtime.store.recordUserEdit('skills', { delta: { toggleLockId: b.dataset.id }, summary: 'Toggled skill lock' });
            rerender();
        }));
        root.querySelectorAll('.gf-sk-del-one').forEach(b => b.addEventListener('click', () => {
            runtime.store.recordUserEdit('skills', { delta: { deleteSkillId: b.dataset.id }, summary: 'Deleted skill' });
            rerender();
        }));
    }

    return { html, bind };
}

export function renderCodexSyncTab({ runtime, rerender, setStatus }) {
    const reg = runtime.store.getState('skills') || { skills: {}, forms: {} };
    const cs = runtime.store.getState('classSystem') || { codex: {} };
    const skillsArr = Object.values(reg.skills || {});
    const classesArr = Object.values(cs.codex || {});
    const resolved = skillsArr.filter(s => s.status === 'resolved').length;
    const locked = skillsArr.filter(s => s.locked).length;
    const conflicts = skillsArr.reduce((acc, s) => acc + (s.conflicts?.length || 0), 0);
    const defaultBook = runtime.getDefaultCodexBookName();

    const exportBundle = JSON.stringify({
        version: 2,
        skills: reg.skills || {},
        forms: reg.forms || {},
        classes: cs.codex || {},
    }, null, 2);

    const html = `
        <div class="gf-card">
            <div class="gf-card-title"><strong><i class="fa-solid fa-chart-simple" aria-hidden="true"></i> Campaign Codex Summary</strong></div>
            <div class="gf-chips" style="margin-top:4px;">
                <span class="gf-chip">${skillsArr.length} Skill(s)</span>
                <span class="gf-chip">${resolved} Resolved</span>
                <span class="gf-chip">${locked} Locked</span>
                <span class="gf-chip">${classesArr.length} Class Card(s)</span>
                <span class="gf-chip">${Object.keys(reg.forms || {}).length} Form(s)</span>
                ${conflicts ? `<span class="gf-badge" style="color:var(--gf-warn);">${conflicts} Conflict(s)</span>` : ''}
            </div>
        </div>

        <div class="gf-card">
            <div class="gf-card-title"><strong><i class="fa-solid fa-book" aria-hidden="true"></i> SillyTavern Lorebook Mirror & Hydration</strong></div>
            <div class="gf-muted-sm" style="margin:4px 0;">Mirrors custom/compiled Skills & Class Cards into a dedicated World Info lorebook with human-readable <code>[CORE]</code> entries + lossless JSON backup.</div>
            <div class="gf-form-inline" style="margin-top:6px;">
                <input id="gf-sync-book" class="gf-input" value="${esc(defaultBook)}" style="flex:1;" />
                <button type="button" class="gf-btn-xs gf-btn-primary gf-sync-mirror"><i class="fa-solid fa-floppy-disk" aria-hidden="true"></i> Mirror to Lorebook</button>
                <button type="button" class="gf-btn-xs gf-sync-hydrate"><i class="fa-solid fa-file-import" aria-hidden="true"></i> Hydrate from Lorebook</button>
            </div>
            <label class="gf-toggle-row" style="margin-top:6px;"><input type="checkbox" id="gf-sync-kw" /><span>Allow skill/class names to keyword-activate mirror entries in ST World Info</span></label>
        </div>

        <div class="gf-card">
            <div class="gf-card-title">
                <strong><i class="fa-solid fa-box-archive" aria-hidden="true"></i> Raw Codex JSON (Import / Export)</strong>
                <div class="gf-chips" style="margin:0;">
                    <button type="button" class="gf-btn-xs gf-btn-primary gf-json-import">Import JSON</button>
                    <button type="button" class="gf-btn-xs gf-json-reset">Reset Campaign Registry</button>
                </div>
            </div>
            <textarea id="gf-codex-json" class="gf-input gf-code" rows="12" style="width:100%;margin-top:6px;">${esc(exportBundle)}</textarea>
        </div>
    `;

    function bind(root) {
        root.querySelector('.gf-sync-mirror')?.addEventListener('click', async () => {
            const bookName = root.querySelector('#gf-sync-book')?.value.trim() || defaultBook;
            const enableKeywords = Boolean(root.querySelector('#gf-sync-kw')?.checked);
            setStatus(`Mirroring Codex to lorebook "${bookName}"...`);
            rerender();
            const res = await runtime.mirrorCodexToLorebook({ bookName, enableKeywords });
            setStatus(res.ok ? `Mirrored ${res.written} entry(ies) to "${res.bookName}" (pruned ${res.pruned}).` : `Mirror failed: ${res.error}`);
            rerender();
        });
        root.querySelector('.gf-sync-hydrate')?.addEventListener('click', async () => {
            const bookName = root.querySelector('#gf-sync-book')?.value.trim() || defaultBook;
            setStatus(`Hydrating Codex from "${bookName}"...`);
            rerender();
            const res = await runtime.hydrateCodexFromLorebook({ bookName });
            setStatus(res.ok ? `Hydrated ${res.count} entry(ies) from "${res.bookName}".` : `Hydrate failed: ${res.error}`);
            rerender();
        });
        root.querySelector('.gf-json-import')?.addEventListener('click', () => {
            try {
                const parsed = JSON.parse(root.querySelector('#gf-codex-json')?.value || '{}');
                if (parsed.skills || parsed.forms) {
                    runtime.store.recordUserEdit('skills', { delta: { importJson: parsed, force: true }, summary: 'Imported Skill Registry JSON' });
                }
                if (parsed.classes && typeof parsed.classes === 'object') {
                    runtime.store.recordUserEdit('classSystem', { delta: { hydrateCards: parsed.classes }, summary: 'Imported Class Codex JSON' });
                }
                setStatus('Imported Codex JSON successfully.');
            } catch (err) {
                setStatus(`Invalid JSON: ${err.message}`);
            }
            rerender();
        });
        root.querySelector('.gf-json-reset')?.addEventListener('click', () => {
            runtime.store.recordUserEdit('skills', { delta: { clearRegistry: true }, summary: 'Reset Skill Registry' });
            setStatus('Campaign Skill Registry reset to starter defaults.');
            rerender();
        });
    }

    return { html, bind };
}
