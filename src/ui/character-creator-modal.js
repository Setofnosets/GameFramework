/**
 * Character Creator Modal & Game Cartridge Export/Import Modal.
 */

import {
    CREATOR_GENRES,
    generateCharacterWithAi,
    buildQuickStartCampaign,
} from '../host/character-creator.js';
import {
    CARTRIDGE_GROUPS,
    exportCartridge,
    validateCartridge,
    applyCartridgeSelective,
} from '../core/config/cartridges.js';

function esc(s) {
    return String(s ?? '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;');
}

function createModalShell(title) {
    const overlay = document.createElement('div');
    overlay.className = 'gf-modal-overlay';
    overlay.style.cssText = 'position:fixed;inset:0;background:rgba(0,0,0,0.68);z-index:9999;display:flex;align-items:center;justify-content:center;padding:16px;';

    const dialog = document.createElement('div');
    dialog.className = 'gf-modal-dialog gf-card';
    dialog.style.cssText = 'width:min(580px,96vw);max-height:88vh;overflow:auto;padding:14px;border-radius:10px;background:#161925;color:#eef2ff;border:1px solid rgba(255,255,255,0.14);';

    dialog.innerHTML = `
        <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:10px;">
            <strong style="font-size:15px;">${esc(title)}</strong>
            <button type="button" class="gf-btn-xs gf-modal-close">✕</button>
        </div>
        <div class="gf-modal-body"></div>
    `;

    overlay.appendChild(dialog);
    const close = () => overlay.remove();
    dialog.querySelector('.gf-modal-close')?.addEventListener('click', close);
    overlay.addEventListener('click', e => {
        if (e.target === overlay) close();
    });
    document.body.appendChild(overlay);
    return { overlay, dialog, body: dialog.querySelector('.gf-modal-body'), close };
}

export function openCharacterCreatorModal(runtime = {}) {
    const { body, close } = createModalShell('Character Creator & Quick Start');
    let draft = null;

    const genreOptions = CREATOR_GENRES.map(g => `<option value="${esc(g)}">${esc(g.toUpperCase())}</option>`).join('');

    body.innerHTML = `
        <div style="display:grid;grid-template-columns:1fr 1fr;gap:8px;margin-bottom:10px;">
            <label>Genre<br/><select class="gf-input gf-cc-genre" style="width:100%;">${genreOptions}</select></label>
            <label>Name<br/><input type="text" class="gf-input gf-cc-name" placeholder="Optional name..." style="width:100%;" /></label>
            <label>Archetype<br/><input type="text" class="gf-input gf-cc-archetype" placeholder="e.g. Spellblade, Fixer..." style="width:100%;" /></label>
            <label>Level<br/><input type="number" class="gf-input gf-cc-level" min="1" max="20" value="1" style="width:100%;" /></label>
            <label style="grid-column:1 / -1;">Gear Tier<br/>
                <select class="gf-input gf-cc-gear" style="width:100%;">
                    <option value="starter">Starter</option>
                    <option value="standard">Standard</option>
                    <option value="veteran">Veteran</option>
                </select>
            </label>
        </div>
        <div style="display:flex;gap:8px;flex-wrap:wrap;margin-bottom:10px;">
            <button type="button" class="gf-btn gf-cc-ai">✨ Generate with AI</button>
            <button type="button" class="gf-btn gf-cc-quick">⚡ Instant Action Quick Start</button>
            <button type="button" class="gf-btn gf-cc-apply" disabled>Apply to Sheet &amp; Class System</button>
        </div>
        <div class="gf-cc-status gf-muted-sm" style="margin-bottom:8px;"></div>
        <pre class="gf-cc-preview" style="background:rgba(0,0,0,0.3);padding:8px;border-radius:6px;font-size:11px;max-height:220px;overflow:auto;white-space:pre-wrap;">No character generated yet.</pre>
    `;

    const statusEl = body.querySelector('.gf-cc-status');
    const previewEl = body.querySelector('.gf-cc-preview');
    const applyBtn = body.querySelector('.gf-cc-apply');

    function renderDraft(pc, worldSeed = null) {
        draft = { pc, worldSeed };
        applyBtn.disabled = false;
        previewEl.textContent = JSON.stringify(worldSeed ? { pc, world: worldSeed } : pc, null, 2);
    }

    body.querySelector('.gf-cc-ai')?.addEventListener('click', async () => {
        statusEl.textContent = 'Generating character...';
        const cfg = runtime.getConfig?.() || {};
        const pc = await generateCharacterWithAi({
            genre: body.querySelector('.gf-cc-genre')?.value || 'fantasy',
            name: body.querySelector('.gf-cc-name')?.value || '',
            archetype: body.querySelector('.gf-cc-archetype')?.value || '',
            level: Number(body.querySelector('.gf-cc-level')?.value || 1),
            gearTier: body.querySelector('.gf-cc-gear')?.value || 'starter',
            profileId: cfg.workers?.overrides?.wizards || cfg.workers?.defaultClerkProfileId || '',
            maxTokens: cfg.workers?.maxTokens || 1600,
        });
        statusEl.textContent = `Generated ${pc.name} (${pc.className}, Lv.${pc.level}) [${pc.source}]`;
        renderDraft(pc, null);
    });

    body.querySelector('.gf-cc-quick')?.addEventListener('click', () => {
        const genre = body.querySelector('.gf-cc-genre')?.value || 'fantasy';
        const campaign = buildQuickStartCampaign({ genre });
        statusEl.textContent = `Quick Start ready: ${campaign.pc.name} @ ${campaign.world.location}`;
        renderDraft(campaign.pc, campaign.world);
    });

    applyBtn?.addEventListener('click', () => {
        if (!draft?.pc) return;
        const pc = draft.pc;
        const store = runtime.store;
        if (store?.recordUserEdit) {
            store.recordUserEdit('rpg', {
                delta: {
                    pc: {
                        name: pc.name,
                        className: pc.className,
                        level: pc.level,
                        bio: pc.bio,
                        hp: pc.hp,
                        mp: pc.mp,
                        stats: pc.stats,
                        traits: pc.traits,
                        abilities: pc.abilities,
                    },
                },
                summary: `Character Creator: ${pc.name}`,
            });
            if (draft.worldSeed) {
                store.recordUserEdit('world', {
                    delta: draft.worldSeed,
                    summary: `Quick Start World: ${draft.worldSeed.location}`,
                });
            }
        }
        runtime.onUpdated?.();
        close();
    });

    return { close };
}

export function openCartridgeModal(runtime = {}) {
    const { body, close } = createModalShell('Game Cartridges — Export & Selective Import');

    const groupCheckboxes = CARTRIDGE_GROUPS.map(g =>
        `<label style="display:inline-flex;align-items:center;gap:4px;margin-right:10px;font-size:12px;">
            <input type="checkbox" class="gf-cart-group" value="${esc(g)}" checked /> ${esc(g)}
        </label>`
    ).join('');

    body.innerHTML = `
        <div style="display:flex;flex-direction:column;gap:10px;">
            <div style="display:grid;grid-template-columns:1fr 1fr;gap:8px;">
                <input type="text" class="gf-input gf-cart-name" placeholder="Cartridge Name" value="My Campaign Cartridge" />
                <input type="text" class="gf-input gf-cart-desc" placeholder="Short description..." />
            </div>
            <div>
                <div style="font-size:12px;margin-bottom:4px;opacity:0.85;">Select Groups (for Export or Selective Import):</div>
                <div style="display:flex;flex-wrap:wrap;gap:4px;">${groupCheckboxes}</div>
            </div>
            <div style="display:flex;gap:8px;flex-wrap:wrap;">
                <button type="button" class="gf-btn gf-cart-export">Export Cartridge JSON</button>
                <button type="button" class="gf-btn gf-cart-copy">Copy JSON</button>
                <button type="button" class="gf-btn gf-cart-download">Download .json</button>
                <button type="button" class="gf-btn gf-cart-import">Import Selected Groups</button>
            </div>
            <div class="gf-cart-status gf-muted-sm"></div>
            <textarea class="gf-input gf-cart-json" rows="10" placeholder="Cartridge JSON appears here on export, or paste a cartridge JSON to import..."></textarea>
        </div>
    `;

    const statusEl = body.querySelector('.gf-cart-status');
    const jsonEl = body.querySelector('.gf-cart-json');

    function getSelectedGroups() {
        return [...body.querySelectorAll('.gf-cart-group:checked')].map(cb => cb.value);
    }

    body.querySelector('.gf-cart-export')?.addEventListener('click', () => {
        const cfg = runtime.getConfig?.() || {};
        const groups = getSelectedGroups();
        const cart = exportCartridge({
            name: body.querySelector('.gf-cart-name')?.value || 'Game Cartridge',
            description: body.querySelector('.gf-cart-desc')?.value || '',
            config: cfg,
            groups,
        });
        jsonEl.value = JSON.stringify(cart, null, 2);
        statusEl.textContent = `Exported cartridge "${cart.name}" (${cart.groups.length} group(s)).`;
    });

    body.querySelector('.gf-cart-copy')?.addEventListener('click', async () => {
        if (!jsonEl.value.trim()) return;
        try {
            await navigator.clipboard?.writeText(jsonEl.value);
            statusEl.textContent = 'Copied cartridge JSON to clipboard.';
        } catch {
            statusEl.textContent = 'Clipboard unavailable — copy directly from the text box.';
        }
    });

    body.querySelector('.gf-cart-download')?.addEventListener('click', () => {
        if (!jsonEl.value.trim()) return;
        const name = (body.querySelector('.gf-cart-name')?.value || 'cartridge').replace(/[^a-zA-Z0-9_-]/g, '_');
        const blob = new Blob([jsonEl.value], { type: 'application/json' });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = `${name}.cartridge.json`;
        a.click();
        URL.revokeObjectURL(url);
        statusEl.textContent = `Downloaded ${a.download}`;
    });

    body.querySelector('.gf-cart-import')?.addEventListener('click', () => {
        const raw = jsonEl.value.trim();
        const check = validateCartridge(raw);
        if (!check.ok) {
            statusEl.textContent = `Validation failed: ${check.error}`;
            return;
        }
        const cfg = runtime.getConfig?.() || {};
        const selected = getSelectedGroups();
        const applied = applyCartridgeSelective(cfg, check.cartridge, selected);
        if (!applied.ok) {
            statusEl.textContent = `Import failed: ${applied.error}`;
            return;
        }
        runtime.saveConfig?.(applied.config);
        runtime.onUpdated?.();
        statusEl.textContent = `Imported ${applied.appliedGroups.length} group(s): ${applied.appliedGroups.join(', ')}`;
    });

    return { close };
}
