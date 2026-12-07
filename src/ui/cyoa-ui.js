/**
 * Non-destructive inline CYOA <choices> decorator.
 * Click inserts choice into #send_textarea; quick-send button sends immediately.
 */

import { getContext } from '../host/st.js';
import { parseCyoaChoices } from '../core/prompt/cyoa.js';

function fillTextarea(text, autoSend = false) {
    const ta = document.getElementById('send_textarea');
    if (!ta) return;
    ta.value = text;
    ta.dispatchEvent(new Event('input', { bubbles: true }));
    ta.focus();
    if (autoSend) {
        const sendBtn = document.getElementById('send_but');
        if (sendBtn) sendBtn.click();
    }
}

export function decorateCyoaMessage(msgIndex) {
    const chat = getContext()?.chat || [];
    const msg = chat[msgIndex];
    if (!msg || msg.is_user) return;

    const choices = parseCyoaChoices(msg.mes || '');
    const mesEl = document.querySelector(`.mes[mesid="${msgIndex}"]`);
    if (!mesEl) return;

    const existing = mesEl.querySelector('.gf-cyoa-wrap');
    if (existing) existing.remove();
    if (!choices.length) return;

    // Hide raw <choices> tags AND native <button> elements left behind when ST's sanitizer strips <choices>
    const norm = (s) => String(s || '').replace(/\s+/g, ' ').trim().toLowerCase();
    const choiceSet = new Set(choices.map(norm));
    const mesText = mesEl.querySelector('.mes_text');
    if (mesText) {
        mesText.querySelectorAll('choices').forEach(el => {
            el.classList.add('gf-cyoa-raw-hidden');
        });

        const touchedParents = new Set();
        mesText.querySelectorAll('button').forEach(btn => {
            const text = norm(btn.textContent);
            if (choiceSet.has(text)) {
                btn.classList.add('gf-cyoa-raw-hidden');
                if (btn.parentElement && btn.parentElement !== mesText) {
                    touchedParents.add(btn.parentElement);
                }
            }
        });

        // Hide wrapper <p>/<div>/<ul>/<ol> if all its visible content was just the hidden CYOA buttons/<br>
        for (const parent of touchedParents) {
            const hasVisibleText = [...parent.childNodes].some(node => {
                if (node.nodeType === Node.TEXT_NODE) return node.textContent.trim().length > 0;
                if (node.nodeType === Node.ELEMENT_NODE) {
                    const tag = node.tagName.toLowerCase();
                    if (tag === 'br') return false;
                    return !node.classList.contains('gf-cyoa-raw-hidden');
                }
                return false;
            });
            if (!hasVisibleText) {
                parent.classList.add('gf-cyoa-raw-hidden');
            }
        }
    }

    const wrap = document.createElement('div');
    wrap.className = 'gf-cyoa-wrap';

    choices.forEach((choiceText, idx) => {
        const row = document.createElement('div');
        row.className = 'gf-cyoa-row';

        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'gf-cyoa-btn';
        btn.textContent = `${idx + 1}. ${choiceText}`;
        btn.title = 'Click to fill input; Shift+Click to send immediately';
        btn.addEventListener('click', (e) => fillTextarea(choiceText, e.shiftKey));

        const send = document.createElement('button');
        send.type = 'button';
        send.className = 'gf-cyoa-send';
        send.innerHTML = '➤';
        send.title = 'Send immediately';
        send.addEventListener('click', () => fillTextarea(choiceText, true));

        row.appendChild(btn);
        row.appendChild(send);
        wrap.appendChild(row);
    });

    const target = mesEl.querySelector('.mes_block') || mesEl;
    target.appendChild(wrap);
}

export function decorateAllCyoaMessages() {
    const chat = getContext()?.chat || [];
    for (let i = Math.max(0, chat.length - 6); i < chat.length; i++) {
        decorateCyoaMessage(i);
    }
}
