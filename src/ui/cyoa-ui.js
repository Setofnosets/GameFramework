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

    // Hide raw <choices> tag visually if rendered in DOM
    const rawChoices = mesEl.querySelectorAll('.mes_text choices, .mes_text q');
    rawChoices.forEach(el => {
        if (el.tagName.toLowerCase() === 'choices') el.style.display = 'none';
    });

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
