/**
 * Declarative Custom Card HUD Renderer + Optional Sandboxed <iframe> Escape Hatch.
 * Renders native themed tabs, meters, stats, badges, lists, blurred spoilers,
 * and clickable !command buttons. Sandboxed iframe uses `sandbox="allow-scripts"`
 * and one-way postMessage state snapshots (zero parent DOM/storage access).
 */

import { resolveHudLayout } from '../core/scripting/hud-layout.js';
import { getScriptTrackers } from '../core/scripting/script-schema.js';
import { parseMemoBlock } from '../core/scripting/memo-cards.js';
import { tipAttr } from './tooltip.js';

const METER_COLORS = {
    pink: 'linear-gradient(90deg, #e879f9, #ec4899)',
    red: 'linear-gradient(90deg, #ef4444, #f87171)',
    orange: 'linear-gradient(90deg, #f59e0b, #fbbf24)',
    green: 'linear-gradient(90deg, #10b981, #34d399)',
    purple: 'linear-gradient(90deg, #8b5cf6, #c084fc)',
    blue: 'linear-gradient(90deg, #3b82f6, #60a5fa)',
};

function esc(s) {
    return String(s ?? '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;');
}

function textEl(tag, className, text) {
    const el = document.createElement(tag);
    el.className = className;
    el.textContent = text;
    return el;
}

function pillRow(label, items) {
    const row = document.createElement('div');
    row.className = 'gf-chips gf-hud-pills';
    if (label) row.appendChild(textEl('span', 'gf-muted-sm', label));
    for (const item of items) row.appendChild(textEl('span', 'gf-badge', item));
    return row;
}

/** One HUD card per tracker block, for scripts that render memo text instead of a HUD layout. */
export function renderMemoCards({ script, memoBlocks = {}, portraitUrl = '' }) {
    const frag = document.createDocumentFragment();
    getScriptTrackers(script).forEach((tracker, idx) => {
        const rows = parseMemoBlock(memoBlocks[tracker.tag]);
        if (!rows.length) return;
        const card = document.createElement('div');
        card.className = 'gf-custom-hud gf-card';
        card.appendChild(textEl('div', 'gf-card-title', `${tracker.icon || '⚙'} ${tracker.label}`));
        if (idx === 0 && portraitUrl) {
            const img = document.createElement('img');
            img.src = portraitUrl;
            img.alt = tracker.label;
            img.className = 'gf-custom-hud-portrait';
            card.appendChild(img);
        }
        for (const segments of rows) {
            const line = document.createElement('div');
            line.className = segments.length > 1 ? 'gf-memo-row' : '';
            for (const seg of segments) line.appendChild(renderMemoSegment(seg));
            card.appendChild(line);
        }
        frag.appendChild(card);
    });
    return frag;
}

function renderMemoSegment(seg) {
    if (seg.type === 'heading') return textEl('div', 'gf-section-label', seg.text);
    if (seg.type === 'pills') return pillRow(seg.label, seg.items);
    if (seg.type === 'meter') return meterRow(seg);
    const el = document.createElement('div');
    el.className = `gf-memo-line${seg.tone ? ` gf-tone-${seg.tone}` : ''}`;
    if (seg.label) el.appendChild(textEl('span', 'gf-muted-sm', `${seg.label}: `));
    el.appendChild(textEl('span', '', seg.text));
    return el;
}

function meterRow(w) {
    const val = Number(w.value ?? 0);
    const pct = Math.min(100, Math.max(0, (val / Math.max(1, w.max)) * 100));
    const bg = METER_COLORS[w.color] || w.color || '';
    const row = document.createElement('div');
    row.className = 'gf-meter-row';
    row.innerHTML = `
        <div class="gf-meter-label"><span>${esc(w.label)}</span><span>${val}/${w.max}</span></div>
        <div class="gf-meter-track"><div class="gf-meter-fill" style="width:${pct}%;${bg ? `background:${esc(bg)};` : ''}"></div></div>
    `;
    return row;
}

const hudViewPrefs = new Map();

export function renderCustomCardHud({ script, stateData = {}, portraitUrl = '', onCommand, onDirectCommand }) {
    const wrap = document.createElement('div');
    wrap.className = 'gf-custom-hud gf-card';

    const prefKey = String(script?.id || script?.name || 'default');
    const savedPrefs = hudViewPrefs.get(prefKey) || {};
    let useIframe = Boolean(savedPrefs.useIframe);
    let activeTabIdx = Number.isInteger(savedPrefs.activeTabIdx) ? savedPrefs.activeTabIdx : 0;

    function savePrefs() {
        hudViewPrefs.set(prefKey, { activeTabIdx, useIframe });
    }

    function fireCmd(cmd, isDirect = false, e = null) {
        if (!cmd) return;
        if ((isDirect || e?.shiftKey) && typeof onDirectCommand === 'function') {
            onDirectCommand(cmd);
        } else {
            onCommand?.(cmd);
        }
    }

    function draw() {
        wrap.innerHTML = '';
        const mergedData = portraitUrl ? { ...stateData, portraitUrl } : stateData;
        const resolved = resolveHudLayout(script.hudLayout, mergedData);

        const head = document.createElement('div');
        head.className = 'gf-card-title';
        head.innerHTML = `
            <span>${esc(script.icon || '⚙')} ${esc(resolved?.title || script.name)}</span>
            ${script.customHtml ? `<button type="button" class="gf-btn-xs gf-toggle-iframe">${useIframe ? 'Native View' : 'Iframe View'}</button>` : ''}
        `;
        head.querySelector('.gf-toggle-iframe')?.addEventListener('click', () => {
            useIframe = !useIframe;
            savePrefs();
            draw();
        });
        wrap.appendChild(head);

        if (useIframe && script.customHtml) {
            const iframeWrap = document.createElement('div');
            iframeWrap.className = 'gf-iframe-wrap';
            const iframe = document.createElement('iframe');
            iframe.setAttribute('sandbox', 'allow-scripts');
            iframe.className = 'gf-sandbox-iframe';
            iframe.srcdoc = script.customHtml;
            iframe.addEventListener('load', () => {
                try {
                    iframe.contentWindow?.postMessage({ type: 'gf_state', data: stateData }, '*');
                } catch { /* ignore */ }
            });
            iframeWrap.appendChild(iframe);
            wrap.appendChild(iframeWrap);
            return;
        }

        if (!resolved || !resolved.tabs.length) {
            const pre = document.createElement('pre');
            pre.className = 'gf-pre';
            pre.textContent = JSON.stringify(stateData, null, 2);
            wrap.appendChild(pre);
            return;
        }

        if (resolved.portraitUrl) {
            const img = document.createElement('img');
            img.src = resolved.portraitUrl;
            img.alt = resolved.title;
            img.className = 'gf-custom-hud-portrait';
            wrap.appendChild(img);
        }

        if (activeTabIdx < 0 || activeTabIdx >= resolved.tabs.length) {
            activeTabIdx = 0;
        }

        if (resolved.tabs.length > 1) {
            const tabRow = document.createElement('div');
            tabRow.className = 'gf-chips';
            resolved.tabs.forEach((t, idx) => {
                const b = document.createElement('button');
                b.type = 'button';
                b.className = `gf-btn-xs ${idx === activeTabIdx ? 'gf-btn-primary' : ''}`;
                b.textContent = t.label;
                b.addEventListener('click', () => { activeTabIdx = idx; savePrefs(); draw(); });
                tabRow.appendChild(b);
            });
            wrap.appendChild(tabRow);
        }

        const tab = resolved.tabs[activeTabIdx] || resolved.tabs[0];
        renderWidgets(tab.widgets, wrap);
    }

    function renderWidgets(widgets, parent) {
        for (const w of widgets) {
            const tip = w.tooltip ? tipAttr({
                title: w.tooltip.title || w.label,
                badge: w.tooltip.badge || '',
                description: w.tooltip.description || '',
                effect: w.tooltip.effect || '',
            }) : '';

            if (w.type === 'repeat' && w.inline && (w.items.length || !w.empty)) {
                // Short items such as single buttons share wrapped rows instead of a card each.
                if (!w.items.length) continue;
                if (w.label) parent.appendChild(textEl('div', 'gf-section-label', w.label));
                const row = document.createElement('div');
                row.className = 'gf-chips gf-hud-inline';
                for (const item of w.items) renderWidgets(item.widgets, row);
                parent.appendChild(row);
                continue;
            }
            if (w.type === 'repeat') {
                if (w.label) parent.appendChild(textEl('div', 'gf-section-label', w.label));
                if (!w.items.length && w.empty) parent.appendChild(textEl('div', 'gf-muted-sm', w.empty));
                for (const item of w.items) {
                    const card = document.createElement('div');
                    card.className = 'gf-card gf-hud-item';
                    if (item.title) card.appendChild(textEl('div', 'gf-card-title', item.title));
                    if (item.subtitle) card.appendChild(textEl('div', 'gf-muted-sm', item.subtitle));
                    renderWidgets(item.widgets, card);
                    parent.appendChild(card);
                }
                continue;
            }
            if (w.type === 'pills') {
                const items = Array.isArray(w.value) ? w.value : [];
                if (items.length) parent.appendChild(pillRow(w.label, items));
                continue;
            }
            if (w.type === 'divider') {
                const hr = document.createElement('hr');
                hr.className = 'gf-divider';
                parent.appendChild(hr);
                continue;
            }
            if (w.type === 'section') {
                const sec = document.createElement('div');
                sec.className = 'gf-section-label';
                sec.textContent = w.label;
                parent.appendChild(sec);
                continue;
            }
            if (w.type === 'meter') {
                const row = meterRow(w);
                if (tip) row.classList.add('gf-has-tip');
                if (w.tooltip) row.setAttribute('data-gf-tip', JSON.stringify({ t: w.tooltip.title || w.label, b: w.tooltip.badge || '', d: w.tooltip.description || '', e: w.tooltip.effect || '' }));
                parent.appendChild(row);
                continue;
            }
            if (w.type === 'button') {
                const btn = document.createElement('button');
                btn.type = 'button';
                btn.className = 'gf-btn-xs gf-btn-primary gf-hud-cmd-btn';
                btn.textContent = w.label;
                btn.title = w.direct ? 'Runs immediately on state' : 'Click to insert into chat; Shift+Click to run immediately';
                if (w.tooltip) btn.setAttribute('data-gf-tip', JSON.stringify({ t: w.tooltip.title || w.label, b: w.tooltip.badge || '', d: w.tooltip.description || '', e: w.tooltip.effect || '' }));
                btn.addEventListener('click', (e) => fireCmd(w.command || w.label, w.direct, e));
                parent.appendChild(btn);
                continue;
            }
            if (w.type === 'buttons') {
                if (w.label) {
                    const lbl = document.createElement('div');
                    lbl.className = 'gf-muted-sm';
                    lbl.style.marginTop = '4px';
                    lbl.textContent = w.label;
                    parent.appendChild(lbl);
                }
                const row = document.createElement('div');
                row.className = 'gf-chips';
                row.style.margin = '3px 0 6px';
                for (const bDef of w.buttons || []) {
                    const btn = document.createElement('button');
                    btn.type = 'button';
                    btn.className = `gf-btn-xs ${bDef.primary ? 'gf-btn-primary' : ''}`;
                    btn.textContent = bDef.label || bDef.command;
                    if (bDef.tooltip) btn.setAttribute('data-gf-tip', JSON.stringify({ t: bDef.tooltip.title || bDef.label, b: bDef.tooltip.badge || '', d: bDef.tooltip.description || '', e: bDef.tooltip.effect || '' }));
                    btn.addEventListener('click', (e) => fireCmd(bDef.command, Boolean(bDef.direct ?? w.direct), e));
                    row.appendChild(btn);
                }
                parent.appendChild(row);
                continue;
            }
            if (w.type === 'input_action') {
                const row = document.createElement('div');
                row.className = 'gf-form-inline';
                row.style.margin = '4px 0';
                row.innerHTML = `
                    <input type="text" class="gf-input gf-hud-inp" placeholder="${esc(w.placeholder || w.label)}" style="flex:1;" />
                    <button type="button" class="gf-btn-xs gf-btn-primary gf-hud-inp-go">${esc(w.buttonLabel || 'Apply')}</button>
                `;
                row.querySelector('.gf-hud-inp-go').addEventListener('click', (e) => {
                    const val = row.querySelector('.gf-hud-inp').value.trim();
                    if (!val) return;
                    const cmd = w.command.includes('{value}') ? w.command.replace('{value}', val) : `${w.command} ${val}`;
                    fireCmd(cmd, w.direct, e);
                    row.querySelector('.gf-hud-inp').value = '';
                });
                parent.appendChild(row);
                continue;
            }
            if (w.type === 'spoiler_list') {
                const arr = Array.isArray(w.value) ? w.value : [];
                const box = document.createElement('div');
                box.className = 'gf-card';
                box.style.margin = '4px 0';
                box.innerHTML = `
                    <div class="gf-muted-sm"><strong>${esc(w.label)}</strong> (click to peek)</div>
                    <div class="gf-spoiler" style="margin-top:3px;">${arr.length ? arr.map(x => `<div>• ${esc(x)}</div>`).join('') : '<span class="gf-muted-sm">—</span>'}</div>
                `;
                box.querySelector('.gf-spoiler').addEventListener('click', (e) => e.currentTarget.classList.toggle('revealed'));
                parent.appendChild(box);
                continue;
            }
            if (w.type === 'badge') {
                const row = document.createElement('div');
                row.className = `gf-kv ${tip ? 'gf-has-tip' : ''}`;
                if (w.tooltip) row.setAttribute('data-gf-tip', JSON.stringify({ t: w.tooltip.title || w.label, b: w.tooltip.badge || '', d: w.tooltip.description || '', e: w.tooltip.effect || '' }));
                row.innerHTML = `<span>${esc(w.label)}</span><span class="gf-badge ${w.spoiler ? 'gf-spoiler' : ''}">${esc(w.value ?? '—')}</span>`;
                if (w.spoiler) row.querySelector('.gf-spoiler')?.addEventListener('click', (e) => e.currentTarget.classList.toggle('revealed'));
                parent.appendChild(row);
                continue;
            }
            if (w.type === 'list') {
                const arr = Array.isArray(w.value) ? w.value : [];
                const row = document.createElement('div');
                row.className = 'gf-kv';
                row.innerHTML = `<span>${esc(w.label)}</span><span>${esc(arr.join(', ') || '—')}</span>`;
                parent.appendChild(row);
                continue;
            }
            // stat / text
            const row = document.createElement('div');
            row.className = `gf-kv ${tip ? 'gf-has-tip' : ''}`;
            if (w.tooltip) row.setAttribute('data-gf-tip', JSON.stringify({ t: w.tooltip.title || w.label, b: w.tooltip.badge || '', d: w.tooltip.description || '', e: w.tooltip.effect || '' }));
            row.innerHTML = `<span>${esc(w.label)}</span><strong class="${w.spoiler ? 'gf-spoiler' : ''}">${esc(w.value ?? '—')}</strong>`;
            if (w.spoiler) row.querySelector('.gf-spoiler')?.addEventListener('click', (e) => e.currentTarget.classList.toggle('revealed'));
            parent.appendChild(row);
        }
    }

    draw();
    return wrap;
}
