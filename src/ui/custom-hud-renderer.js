/**
 * Declarative Custom Card HUD Renderer + Optional Sandboxed <iframe> Escape Hatch.
 * Renders native themed tabs, meters, stats, badges, lists, blurred spoilers,
 * and clickable !command buttons. Sandboxed iframe uses `sandbox="allow-scripts"`
 * and one-way postMessage state snapshots (zero parent DOM/storage access).
 */

import { resolveHudLayout } from '../core/scripting/hud-layout.js';

function esc(s) {
    return String(s ?? '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;');
}

export function renderCustomCardHud({ script, stateData = {}, onCommand }) {
    const wrap = document.createElement('div');
    wrap.className = 'gf-custom-hud gf-card';

    let useIframe = false;
    let activeTabIdx = 0;

    function draw() {
        wrap.innerHTML = '';
        const resolved = resolveHudLayout(script.hudLayout, stateData);

        const head = document.createElement('div');
        head.className = 'gf-card-title';
        head.innerHTML = `
            <span>${esc(script.icon || '⚙')} ${esc(resolved?.title || script.name)}</span>
            ${script.customHtml ? `<button type="button" class="gf-btn-xs gf-toggle-iframe">${useIframe ? 'Native View' : 'Iframe View'}</button>` : ''}
        `;
        head.querySelector('.gf-toggle-iframe')?.addEventListener('click', () => {
            useIframe = !useIframe;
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

        if (resolved.tabs.length > 1) {
            const tabRow = document.createElement('div');
            tabRow.className = 'gf-chips';
            resolved.tabs.forEach((t, idx) => {
                const b = document.createElement('button');
                b.type = 'button';
                b.className = `gf-btn-xs ${idx === activeTabIdx ? 'gf-btn-primary' : ''}`;
                b.textContent = t.label;
                b.addEventListener('click', () => { activeTabIdx = idx; draw(); });
                tabRow.appendChild(b);
            });
            wrap.appendChild(tabRow);
        }

        const tab = resolved.tabs[activeTabIdx] || resolved.tabs[0];
        for (const w of tab.widgets) {
            if (w.type === 'divider') {
                const hr = document.createElement('hr');
                hr.className = 'gf-divider';
                wrap.appendChild(hr);
                continue;
            }
            if (w.type === 'meter') {
                const val = Number(w.value ?? 0);
                const pct = Math.min(100, Math.max(0, (val / Math.max(1, w.max)) * 100));
                const row = document.createElement('div');
                row.className = 'gf-meter-row';
                row.innerHTML = `
                    <div class="gf-meter-label"><span>${esc(w.label)}</span><span>${val}/${w.max}</span></div>
                    <div class="gf-meter-track"><div class="gf-meter-fill" style="width:${pct}%"></div></div>
                `;
                wrap.appendChild(row);
                continue;
            }
            if (w.type === 'button') {
                const btn = document.createElement('button');
                btn.type = 'button';
                btn.className = 'gf-btn-xs gf-btn-primary gf-hud-cmd-btn';
                btn.textContent = w.label;
                btn.addEventListener('click', () => onCommand?.(w.command || w.label));
                wrap.appendChild(btn);
                continue;
            }
            if (w.type === 'badge') {
                const row = document.createElement('div');
                row.className = 'gf-kv';
                row.innerHTML = `<span>${esc(w.label)}</span><span class="gf-badge ${w.spoiler ? 'gf-secret' : ''}">${esc(w.value)}</span>`;
                wrap.appendChild(row);
                continue;
            }
            if (w.type === 'list') {
                const arr = Array.isArray(w.value) ? w.value : [];
                const row = document.createElement('div');
                row.className = 'gf-kv';
                row.innerHTML = `<span>${esc(w.label)}</span><span>${esc(arr.join(', ') || '—')}</span>`;
                wrap.appendChild(row);
                continue;
            }
            // stat / text
            const row = document.createElement('div');
            row.className = 'gf-kv';
            row.innerHTML = `<span>${esc(w.label)}</span><strong class="${w.spoiler ? 'gf-secret' : ''}">${esc(w.value ?? '—')}</strong>`;
            wrap.appendChild(row);
        }
    }

    draw();
    return wrap;
}
