/**
 * NPC Bank: Off-screen Life section (NPC roadmap step 4).
 */

import { normalizeLife, unseenLog } from '../core/entities/npc-life.js';

function esc(str) {
    return String(str ?? '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;');
}

export function npcLifePanelHtml(rec, { globalEnabled = false } = {}) {
    const life = normalizeLife(rec?.life);
    const unseen = new Set(unseenLog({ life }).map(e => `${e.seq}|${e.text}`));
    const log = life.log.slice().reverse().map(e => `
        <div class="gf-life-log ${e.major ? 'is-major' : ''}">
            <span class="gf-muted-sm">${e.time ? esc(e.time) : `turn ${e.seq}`}</span>
            ${e.major ? '<span class="gf-badge" title="Major event"><i class="fa-solid fa-flag" aria-hidden="true"></i></span>' : ''}
            ${unseen.has(`${e.seq}|${e.text}`) ? '<span class="gf-badge" title="Not yet seen on screen; the storyteller may reveal it">unseen</span>' : ''}
            <span>${esc(e.text)}</span>
        </div>`).join('');
    return `
        <div class="gf-life">
            <h5>Off-screen Life</h5>
            <label class="gf-toggle-row"><input type="checkbox" class="gf-life-on" ${life.enabled ? 'checked' : ''}> <span>Lives off-screen — goes about their day and advances their agenda while away</span></label>
            ${life.enabled && !globalEnabled ? '<div class="gf-muted-sm">Automatic ticks are off in Settings → NPC Registry; use "Advance now" or turn them on there.</div>' : ''}
            ${life.enabled ? `
            <div class="gf-life-grid">
                <label>Location<input class="gf-input gf-life-f" data-f="location" value="${esc(life.location)}" placeholder="unknown"></label>
                <label>Mood<input class="gf-input gf-life-f" data-f="mood" value="${esc(life.mood)}"></label>
                <label style="grid-column:span 2;">Doing now<input class="gf-input gf-life-f" data-f="activity" value="${esc(life.activity)}"></label>
                <label style="grid-column:span 2;">Agenda progress<input class="gf-input gf-life-f" data-f="agendaProgress" value="${esc(life.agendaProgress)}"></label>
            </div>
            <div style="display:flex;gap:6px;justify-content:flex-end;margin-top:4px;">
                <button type="button" class="gf-btn gf-btn-xs gf-life-save">Save status</button>
                <button type="button" class="gf-btn gf-btn-xs gf-life-run" title="Run one off-screen tick now for everyone with off-screen life who isn't on screen"><i class="fa-solid fa-forward" aria-hidden="true"></i> Advance now</button>
            </div>
            <span class="gf-muted-sm gf-life-status"></span>
            ${log ? `<div class="gf-life-logs">${log}</div>` : '<div class="gf-muted-sm">No off-screen activity yet.</div>'}` : ''}
        </div>`;
}

export function bindNpcLifePanel(root, runtime, key, rec, reopen, recordEdit) {
    const panel = root.querySelector('.gf-life');
    if (!panel || !key) return;
    panel.querySelector('.gf-life-on')?.addEventListener('change', (e) => {
        recordEdit({ setLife: [{ key, enabled: e.target.checked }] }, `${rec.name}: off-screen life ${e.target.checked ? 'on' : 'off'}`);
        reopen(key);
    });
    panel.querySelector('.gf-life-save')?.addEventListener('click', () => {
        const u = { key, enabled: true };
        panel.querySelectorAll('.gf-life-f').forEach(el => { u[el.dataset.f] = el.value.trim(); });
        recordEdit({ setLife: [u] }, `${rec.name}: off-screen status edited`);
        reopen(key);
    });
    panel.querySelector('.gf-life-run')?.addEventListener('click', async (e) => {
        const status = panel.querySelector('.gf-life-status');
        e.target.disabled = true;
        e.target.innerHTML = '<i class="fa-solid fa-spinner fa-spin" aria-hidden="true"></i> Advancing…';
        try {
            const res = await runtime.offscreenLife?.maybeRun({ force: true });
            if (res?.ok) {
                reopen(key);
                return;
            }
            if (status) status.textContent = res?.error || res?.skipped || 'Off-screen life unavailable.';
        } catch (err) {
            if (status) status.textContent = String(err?.message || err);
        }
        e.target.disabled = false;
        e.target.innerHTML = '<i class="fa-solid fa-forward" aria-hidden="true"></i> Advance now';
    });
}
