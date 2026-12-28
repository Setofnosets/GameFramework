/**
 * GameFramework — Thin SillyTavern Extension Entrypoint.
 * Zero-build native ESM. All business logic lives in src/core/, src/modules/, src/host/, and src/ui/.
 */

import { eventSource, event_types } from './src/host/st.js';
import { createGameFrameworkRuntime } from './src/host/lifecycle.js';
import { applyTheme } from './src/ui/themes.js';
import { createHudController } from './src/ui/hud.js';
import { createPresentBarController } from './src/ui/present-bar.js';
import { createReplyPillController } from './src/ui/reply-pill.js';
import { decorateCyoaMessage, decorateAllCyoaMessages, setCyoaSkillSource } from './src/ui/cyoa-ui.js';
import { createSettingsModalController } from './src/ui/settings-modal.js';
import { createCombatBoardController } from './src/ui/combat-board.js';
import { renderLewdCombatModal } from './src/ui/lewd-combat-board.js';
import { createCompanionDrawerController } from './src/ui/companion-drawer.js';
import { createFloatingClassWidget, showNarrativeToasts } from './src/ui/class-codex.js';
import { initRichTooltips } from './src/ui/tooltip.js';
import { initMobileLayout } from './src/ui/mobile.js';
import { initModalKeys } from './src/ui/modal-keys.js';

let initialized = false;

function initGameFramework() {
    if (initialized) return;
    initialized = true;

    let hud = null;
    let presentBar = null;
    let replyPill = null;
    let settingsModal = null;
    let combatBoard = null;
    let classWidget = null;

    const runtime = createGameFrameworkRuntime({
        uiCallbacks: {
            onRefresh: () => {
                const cfg = runtime.getConfig();
                applyTheme(cfg.ui?.theme, cfg.ui?.accentColor);
                hud?.render();
                presentBar?.render();
                decorateAllCyoaMessages(); // skill bonuses on the choices follow the sheet
                replyPill?.renderAll();
                settingsModal?.refreshHeader();
                classWidget?.render();
            },
            onToasts: (toasts) => showNarrativeToasts(toasts),
            onCombatChanged: () => {
                combatBoard?.render();
                hud?.render();
            },
            onDecorateMessage: (idx) => {
                decorateCyoaMessage(idx);
                replyPill?.renderForIndex(idx);
            },
            onDecorateAll: () => {
                decorateAllCyoaMessages();
                replyPill?.renderAll();
            },
        },
    });

    setCyoaSkillSource(() => runtime.getCheckSkills());
    runtime.wireEvents();

    const cfg = runtime.getConfig();
    applyTheme(cfg.ui?.theme, cfg.ui?.accentColor);

    settingsModal = createSettingsModalController(runtime);
    combatBoard = createCombatBoardController(runtime, { renderLewdOverlay: renderLewdCombatModal });
    classWidget = createFloatingClassWidget(runtime);
    const companionDrawer = createCompanionDrawerController(runtime);
    hud = createHudController(runtime, {
        onOpenSettings: () => settingsModal.open(),
        onToggleCompanion: () => companionDrawer.toggle(),
    });
    presentBar = createPresentBarController(runtime, {
        onSelectNpc: (name) => hud.openNpcDossier(name),
    });
    replyPill = createReplyPillController(runtime);

    initMobileLayout();
    hud.mount();
    presentBar.mount();
    initRichTooltips();
    initModalKeys();
    classWidget.render();
    decorateAllCyoaMessages();
    replyPill.renderAll();

    window.__gameFramework = runtime;
    console.log('[GameFramework] v0.1.0 initialized.');
}

eventSource.on(event_types.APP_READY, initGameFramework);
if (document.readyState === 'complete') {
    setTimeout(initGameFramework, 50);
}
