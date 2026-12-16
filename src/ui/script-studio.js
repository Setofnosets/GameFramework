/**
 * 4-Tab Script Studio Modal:
 * 1. Setup & Binding
 * 2. Tier 1 Declarative Schema, Formulas, EventPacks & HUD Layout
 * 3. Tier 2 Code, Starter Templates, Sandbox Validator & AI Script Wizard
 * 4. Live Simulator (!command + elapsed hours + live Custom HUD preview)
 */

import { normalizeScriptDef, normalizeExtraTrackerTags, sanitizeTrackerTag, exportScriptJson, importScriptJson } from '../core/scripting/script-schema.js';
import { SCRIPT_TEMPLATES } from '../core/scripting/script-templates.js';
import { initializeScriptState, runScriptBeforeGenerate } from '../core/scripting/script-engine.js';
import { renderCustomCardHud, renderMemoCards } from './custom-hud-renderer.js';
import { alertDialog } from './dialogs.js';

function esc(s) {
    return String(s ?? '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;');
}

export function openScriptStudio({ runtime, initialScript = null, onSave }) {
    let draft = normalizeScriptDef(initialScript || SCRIPT_TEMPLATES.declarative_companion);
    let activeTab = 'setup';
    let simState = null;
    let simOutput = '';
    const sandboxOpts = { pyodideBaseUrl: runtime?.getConfig?.().scripts?.pyodideBaseUrl };

    const backdrop = document.createElement('div');
    backdrop.id = 'gf-script-studio';
    backdrop.className = 'gf-modal-backdrop';

    function render() {
        backdrop.innerHTML = `
            <div class="gf-modal gf-combat-modal">
                <div class="gf-modal-header">
                    <strong>Script Studio — ${esc(draft.icon)} ${esc(draft.name)}</strong>
                    <div class="gf-header-right">
                        <button type="button" class="gf-btn-xs gf-st-import"><i class="fa-solid fa-upload" aria-hidden="true"></i> Import .script.json</button>
                        <button type="button" class="gf-btn-xs gf-st-export"><i class="fa-solid fa-download" aria-hidden="true"></i> Export .script.json</button>
                        <button type="button" class="gf-btn-xs gf-btn-primary gf-st-save">Save Script</button>
                        <button type="button" class="gf-icon-btn gf-st-close"><i class="fa-solid fa-xmark" aria-hidden="true"></i></button>
                    </div>
                </div>
                <div class="gf-hud-tabs">
                    <button type="button" class="gf-tab-btn ${activeTab === 'setup' ? 'active' : ''}" data-st-tab="setup">1. Setup & Binding</button>
                    <button type="button" class="gf-tab-btn ${activeTab === 'tier1' ? 'active' : ''}" data-st-tab="tier1">2. Schema, EventPacks & HUD</button>
                    <button type="button" class="gf-tab-btn ${activeTab === 'tier2' ? 'active' : ''}" data-st-tab="tier2">3. Code, Templates & AI Wizard</button>
                    <button type="button" class="gf-tab-btn ${activeTab === 'sim' ? 'active' : ''}" data-st-tab="sim">4. Live Simulator</button>
                </div>
                <div class="gf-modal-body gf-st-body"></div>
            </div>
        `;

        backdrop.querySelector('.gf-st-close').addEventListener('click', () => backdrop.remove());
        backdrop.querySelector('.gf-st-export')?.addEventListener('click', () => {
            const json = exportScriptJson(draft);
            const blob = new Blob([json], { type: 'application/json' });
            const url = URL.createObjectURL(blob);
            const a = document.createElement('a');
            a.href = url;
            a.download = `${draft.id || 'script'}.script.json`;
            a.click();
            URL.revokeObjectURL(url);
            navigator.clipboard?.writeText(json).catch(() => {});
        });
        backdrop.querySelector('.gf-st-import')?.addEventListener('click', () => {
            const inp = document.createElement('input');
            inp.type = 'file';
            inp.accept = '.json,.script.json,application/json';
            inp.addEventListener('change', async () => {
                const file = inp.files?.[0];
                if (!file) return;
                const text = await file.text();
                const res = importScriptJson(text);
                if (!res.ok) { alertDialog(res.error, { title: 'Import failed' }); return; }
                draft = res.script;
                render();
            });
            inp.click();
        });
        backdrop.querySelector('.gf-st-save').addEventListener('click', () => {
            const normalized = normalizeScriptDef(draft);
            onSave?.(normalized);
            backdrop.remove();
        });
        backdrop.querySelectorAll('[data-st-tab]').forEach(b => {
            b.addEventListener('click', () => { activeTab = b.dataset.stTab; render(); });
        });

        const body = backdrop.querySelector('.gf-st-body');

        if (activeTab === 'setup') {
            body.innerHTML = `
                <div class="gf-form-grid">
                    <div class="gf-form-row"><label>Script Name</label><input id="st-name" class="gf-input" value="${esc(draft.name)}" /></div>
                    <div class="gf-form-row"><label>Language / Tier</label>
                        <select id="st-lang" class="gf-input">
                            <option value="declarative" ${draft.language === 'declarative' ? 'selected' : ''}>Tier 1: Declarative EventPack (Zero Code)</option>
                            <option value="javascript" ${draft.language === 'javascript' ? 'selected' : ''}>Tier 2: Sandboxed JavaScript (Blob Worker)</option>
                            <option value="python" ${draft.language === 'python' ? 'selected' : ''}>Tier 2: Sandboxed Python (Pyodide WASM)</option>
                        </select>
                    </div>
                    <div class="gf-form-row"><label>Scope</label>
                        <select id="st-scope" class="gf-input">
                            <option value="global" ${draft.scope === 'global' ? 'selected' : ''}>Global</option>
                            <option value="character" ${draft.scope === 'character' ? 'selected' : ''}>Character-Bound</option>
                            <option value="chat" ${draft.scope === 'chat' ? 'selected' : ''}>Chat Only</option>
                        </select>
                    </div>
                    <div class="gf-form-row"><label>Command Prefix (e.g. !comp)</label><input id="st-prefix" class="gf-input" value="${esc(draft.commandPrefix)}" /></div>
                    <div class="gf-form-row" style="grid-column:1 / -1;"><label>Bound Characters (comma-separated, for Character-Bound scope)</label><input id="st-bound" class="gf-input" value="${esc((draft.boundCharacters || []).join(', '))}" placeholder="e.g. My Succubus Companion" /></div>
                    <div class="gf-form-row"><label>Tracker Tag (for scripts with a renderMemo hook)</label><input id="st-tag" class="gf-input" value="${esc(draft.trackerTag)}" placeholder="e.g. FARM_LEDGER" /></div>
                    <div class="gf-form-row"><label>Tracker Card Label</label><input id="st-tag-label" class="gf-input" value="${esc(draft.trackerLabel)}" placeholder="Defaults to the script name" /></div>
                    <div class="gf-form-row" style="grid-column:1 / -1;"><label>Extra Tracker Cards (comma-separated TAG:Label:Icon)</label><input id="st-extra-tags" class="gf-input" value="${esc(draft.extraTrackerTags.map(t => [t.tag, t.label, t.icon].join(':').replace(/:+$/, '')).join(', '))}" placeholder="e.g. FARM_RELATIONSHIPS:Farm Relationships:💞" /></div>
                </div>
                <label class="gf-toggle-row"><input id="st-enabled" type="checkbox" ${draft.enabled !== false ? 'checked' : ''} /><span>Enabled (uncheck to keep the script saved but inactive)</span></label>
                <label class="gf-toggle-row"><input id="st-strip" type="checkbox" ${draft.stripCommand ? 'checked' : ''} /><span>Strip raw !command line from prompt</span></label>
                <label class="gf-toggle-row"><input id="st-tool" type="checkbox" ${draft.toolEnabled ? 'checked' : ''} /><span>Register Narrator Tool (${esc(draft.toolName)})</span></label>
                <div class="gf-form-row"><label>Narrator GM Prompt</label><textarea id="st-gm" class="gf-input" rows="3">${esc(draft.gmPrompt)}</textarea></div>
            `;
            body.querySelector('#st-name').addEventListener('change', e => { draft.name = e.target.value; });
            body.querySelector('#st-lang').addEventListener('change', e => { draft.language = e.target.value; });
            body.querySelector('#st-scope').addEventListener('change', e => { draft.scope = e.target.value; });
            body.querySelector('#st-prefix').addEventListener('change', e => { draft.commandPrefix = e.target.value; });
            body.querySelector('#st-bound')?.addEventListener('change', e => {
                draft.boundCharacters = e.target.value.split(',').map(x => x.trim()).filter(Boolean);
            });
            body.querySelector('#st-tag').addEventListener('change', e => { draft.trackerTag = sanitizeTrackerTag(e.target.value); });
            body.querySelector('#st-tag-label').addEventListener('change', e => { draft.trackerLabel = e.target.value.trim(); });
            body.querySelector('#st-extra-tags').addEventListener('change', e => { draft.extraTrackerTags = normalizeExtraTrackerTags(e.target.value, draft.trackerTag); });
            body.querySelector('#st-enabled').addEventListener('change', e => { draft.enabled = e.target.checked; });
            body.querySelector('#st-strip').addEventListener('change', e => { draft.stripCommand = e.target.checked; });
            body.querySelector('#st-tool').addEventListener('change', e => { draft.toolEnabled = e.target.checked; });
            body.querySelector('#st-gm').addEventListener('change', e => { draft.gmPrompt = e.target.value; });
            return;
        }

        if (activeTab === 'tier1') {
            body.innerHTML = `
                <div class="gf-form-row"><label>Typed Schema (JSON)</label><textarea id="st-schema" class="gf-input gf-code" rows="5">${esc(JSON.stringify(draft.schema, null, 2))}</textarea></div>
                <div class="gf-form-row"><label>Computed Formulas (JSON)</label><textarea id="st-formulas" class="gf-input gf-code" rows="3">${esc(JSON.stringify(draft.formulas, null, 2))}</textarea></div>
                <div class="gf-form-row"><label>EventPacks (JSON array of when/then rules)</label><textarea id="st-events" class="gf-input gf-code" rows="5">${esc(JSON.stringify(draft.eventPacks, null, 2))}</textarea></div>
                <div class="gf-form-row"><label>Declarative HUD Layout (JSON)</label><textarea id="st-hud" class="gf-input gf-code" rows="5">${esc(JSON.stringify(draft.hudLayout, null, 2))}</textarea></div>
                <div id="st-json-err" class="gf-muted-sm"></div>
            `;
            const bindJson = (sel, key) => {
                body.querySelector(sel).addEventListener('change', e => {
                    try {
                        draft[key] = JSON.parse(e.target.value || '{}');
                        body.querySelector('#st-json-err').textContent = '✓ Valid JSON';
                    } catch (err) {
                        body.querySelector('#st-json-err').textContent = `⚠ JSON Error in ${key}: ${err.message}`;
                    }
                });
            };
            bindJson('#st-schema', 'schema');
            bindJson('#st-formulas', 'formulas');
            bindJson('#st-events', 'eventPacks');
            bindJson('#st-hud', 'hudLayout');
            return;
        }

        if (activeTab === 'tier2') {
            body.innerHTML = `
                <div class="gf-section-label">Starter Templates</div>
                <div class="gf-chips">
                    ${Object.entries(SCRIPT_TEMPLATES).map(([k, t]) => `<button type="button" class="gf-btn-xs" data-tpl="${k}">${esc(t.icon)} ${esc(t.name)}</button>`).join('')}
                </div>
                <div class="gf-section-label"><i class="fa-solid fa-wand-magic-sparkles" aria-hidden="true"></i> AI Script Wizard (Auto-Validates & Self-Repairs)</div>
                <div class="gf-form-inline">
                    <input id="st-wiz-prompt" class="gf-input" style="flex:1;" placeholder="Describe the game mechanic (e.g. a stamina & bond tracker with !train command)" />
                    <button type="button" id="st-wiz-go" class="gf-btn-xs gf-btn-primary">Draft with AI</button>
                </div>
                <div class="gf-form-row">
                    <label>Script Code (${esc(draft.language)})</label>
                    <textarea id="st-code" class="gf-input gf-code" rows="10">${esc(draft.code)}</textarea>
                </div>
                <button type="button" id="st-validate" class="gf-btn gf-btn-primary">▶ Validate in Sandbox</button>
                <pre id="st-val-out" class="gf-pre"></pre>
            `;
            body.querySelectorAll('[data-tpl]').forEach(btn => {
                btn.addEventListener('click', () => {
                    draft = normalizeScriptDef(SCRIPT_TEMPLATES[btn.dataset.tpl]);
                    render();
                });
            });
            body.querySelector('#st-code').addEventListener('change', e => { draft.code = e.target.value; });
            body.querySelector('#st-validate').addEventListener('click', async () => {
                draft.code = body.querySelector('#st-code').value;
                const outEl = body.querySelector('#st-val-out');
                outEl.textContent = 'Running in sandbox...';
                const res = await initializeScriptState(draft, {}, sandboxOpts);
                outEl.textContent = res.error
                    ? `❌ Error: ${res.error}\nLogs: ${(res.logs || []).join('\n')}`
                    : `✓ Sandbox OK!\nInitial State:\n${JSON.stringify(res.data, null, 2)}${res.logs?.length ? `\nLogs:\n${res.logs.join('\n')}` : ''}`;
            });
            body.querySelector('#st-wiz-go').addEventListener('click', async () => {
                const prompt = body.querySelector('#st-wiz-prompt').value.trim();
                if (!prompt) return;
                const outEl = body.querySelector('#st-val-out');
                outEl.textContent = 'AI Script Wizard drafting & validating...';
                const res = await runtime.draftScriptWithAi({ prompt, language: draft.language });
                if (res.ok && res.script) {
                    draft = res.script;
                    render();
                } else {
                    outEl.textContent = `❌ Wizard failed: ${res.error}`;
                }
            });
            return;
        }

        if (activeTab === 'sim') {
            body.innerHTML = `
                <div class="gf-form-inline">
                    <input id="st-sim-cmd" class="gf-input" style="flex:1;" value="${esc(draft.commandPrefix ? `${draft.commandPrefix} gift` : '')}" placeholder="Enter test !command or message..." />
                    <button type="button" id="st-sim-run" class="gf-btn gf-btn-primary">▶ Run Simulated Turn</button>
                </div>
                <div id="st-sim-hud"></div>
                <pre id="st-sim-out" class="gf-pre">${esc(simOutput || 'Click "Run Simulated Turn" to test.')}</pre>
            `;
            const hudMount = body.querySelector('#st-sim-hud');
            if (!draft.hudLayout && Object.values(simState?.memoBlocks || {}).some(Boolean)) {
                hudMount.appendChild(renderMemoCards({ script: draft, memoBlocks: simState.memoBlocks, portraitUrl: simState.portraitUrl }));
            } else if (simState?.data) {
                hudMount.appendChild(renderCustomCardHud({ script: draft, stateData: simState.data }));
            }
            body.querySelector('#st-sim-run').addEventListener('click', async () => {
                const userText = body.querySelector('#st-sim-cmd').value;
                if (!simState) simState = await initializeScriptState(draft, {}, sandboxOpts);
                const res = await runScriptBeforeGenerate({ script: draft, scriptState: simState, userText, opts: sandboxOpts });
                simState = res.state;
                simOutput = [
                    res.error ? `Error: ${res.error}` : '✓ Turn OK',
                    res.promptInjection ? `[SCRIPT_EVENT]: ${res.promptInjection}` : '',
                    res.logs?.length ? `Logs: ${res.logs.join(' | ')}` : '',
                    `State:\n${JSON.stringify(res.state.data, null, 2)}`,
                ].filter(Boolean).join('\n');
                render();
            });
        }
    }

    document.body.appendChild(backdrop);
    render();
}
