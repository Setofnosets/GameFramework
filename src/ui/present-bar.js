/**
 * Collapsible Present Characters Portrait Bar mounted above #send_form.
 * Shows PC + present/remote cast from World State with live outfit tooltip;
 * clicking an NPC opens their full NPC Registry dossier.
 */

import { name1, getContext } from '../host/st.js';
import { whoIs } from '../core/entities/names.js';
import { loadUiGeometry, saveUiGeometry } from '../host/storage.js';
import { attachScrollFade } from './scroll-fade.js';

function initialsOf(name) {
    return String(name || '?')
        .split(/\s+/)
        .filter(Boolean)
        .slice(0, 2)
        .map(w => w[0].toUpperCase())
        .join('') || '?';
}

export function createPresentBarController(runtime, { onSelectNpc } = {}) {
    let el = null;
    let collapsed = Boolean(loadUiGeometry('present_bar_collapsed', false));

    function mount() {
        if (el && document.body.contains(el)) return;
        const sendForm = document.getElementById('send_form');
        if (!sendForm || !sendForm.parentElement) return;

        el = document.createElement('div');
        el.id = 'gf-present-bar';
        el.className = 'gf-present-bar';
        sendForm.parentElement.insertBefore(el, sendForm);
        render();
    }

    function render() {
        if (!el || !document.body.contains(el)) mount();
        if (!el) return;

        const cfg = runtime.getConfig();
        if (!cfg.enabled || !cfg.modules?.world || cfg.ui?.showPresentBar === false) {
            el.style.display = 'none';
            return;
        }

        const world = runtime.store.getState('world');
        const npcs = runtime.store.getState('npcs')?.records || {};
        const present = Object.values(world?.cast || {}).filter(c => c.presence === 'present' || c.presence === 'remote');

        el.style.display = 'block';
        el.innerHTML = '';

        const header = document.createElement('div');
        header.className = 'gf-present-header';
        header.innerHTML = `
            <span class="gf-present-title">Scene Cast (${present.length + 1}) ${world?.location ? `· ${world.location}` : ''}</span>
            <button type="button" class="gf-icon-btn gf-present-toggle">${collapsed ? '▸' : '▾'}</button>
        `;
        header.querySelector('.gf-present-toggle').addEventListener('click', () => {
            collapsed = !collapsed;
            saveUiGeometry('present_bar_collapsed', collapsed);
            render();
        });
        el.appendChild(header);

        if (collapsed) return;

        const strip = document.createElement('div');
        strip.className = 'gf-present-strip';

        // PC chip
        const pcName = name1 || getContext()?.name1 || 'You';
        const pcChip = document.createElement('div');
        pcChip.className = 'gf-cast-chip gf-cast-pc';
        pcChip.title = world?.pc?.outfit ? `Outfit: ${world.pc.outfit}` : 'Player Character';
        pcChip.innerHTML = `
            <div class="gf-cast-avatar">${initialsOf(pcName)}</div>
            <div class="gf-cast-meta">
                <div class="gf-cast-name">${pcName} <span class="gf-badge">PC</span></div>
                <div class="gf-cast-sub">${world?.pc?.outfit || 'No outfit tracked'}</div>
            </div>
        `;
        strip.appendChild(pcChip);

        // Present/Remote NPCs
        for (const c of present) {
            const npcKey = whoIs(npcs, c.name, { nickname: true });
            const npcRec = npcKey ? npcs[npcKey] : null;
            const chip = document.createElement('button');
            chip.type = 'button';
            chip.className = `gf-cast-chip ${c.presence === 'remote' ? 'gf-cast-remote' : ''}`;
            chip.title = [
                c.outfit && `Outfit: ${c.outfit}`,
                c.mood && `Mood: ${c.mood}`,
                c.position && `Pos: ${c.position}`,
            ].filter(Boolean).join('\n') || c.name;

            const avatarHtml = npcRec?.portrait
                ? `<img src="${npcRec.portrait}" alt="${c.name}" class="gf-cast-avatar-img" />`
                : `<div class="gf-cast-avatar">${initialsOf(c.name)}</div>`;

            chip.innerHTML = `
                ${avatarHtml}
                <div class="gf-cast-meta">
                    <div class="gf-cast-name">${c.name}${c.presence === 'remote' ? ' <span class="gf-badge">Remote</span>' : ''}</div>
                    <div class="gf-cast-sub">${c.outfit || c.mood || 'Present'}</div>
                </div>
            `;
            chip.addEventListener('click', () => onSelectNpc?.(c.name));
            strip.appendChild(chip);
        }

        el.appendChild(strip);
        requestAnimationFrame(() => attachScrollFade(strip));
    }

    return { mount, render };
}
