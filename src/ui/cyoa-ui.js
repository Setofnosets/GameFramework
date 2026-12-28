/**
 * Non-destructive inline CYOA <choices> decorator.
 * Click inserts choice into #send_textarea; quick-send button sends immediately.
 */

import { getContext } from '../host/st.js';
import { parseCyoaChoices, normalizeChoiceText } from '../core/prompt/cyoa.js';
import { splitChoiceSkill } from '../core/rulesets/skill-check.js';

const HIDDEN_CLASS = 'gf-cyoa-raw-hidden';

// Set by the entrypoint: the player's skills with their live bonuses, empty when nothing can be rolled.
let getCheckSkills = () => [];

export function setCyoaSkillSource(fn) {
    getCheckSkills = typeof fn === 'function' ? fn : () => [];
}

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

/**
 * Hides the raw choice markup SillyTavern rendered into `.mes_text`: the <choices>
 * element itself and any native <button> whose text matches a parsed choice, plus
 * wrapper elements left empty by that. Only toggles classes, so it is idempotent and
 * safe to call from a MutationObserver.
 */
export function hideRawCyoaChoices(mesEl, choices) {
    const mesText = mesEl?.querySelector('.mes_text');
    if (!mesText || !choices?.length) return;

    const choiceSet = new Set(choices.map(normalizeChoiceText));

    mesText.querySelectorAll('choices').forEach(el => el.classList.add(HIDDEN_CLASS));

    const touchedParents = new Set();
    // <p>/<li> cover choices the sanitizer flattened to plain lines (numbered-list or stripped-tag output).
    mesText.querySelectorAll('button, choice, option, p, li').forEach(btn => {
        if (btn.closest('.gf-cyoa-wrap')) return;
        const isItemTag = /^(button|choice|option)$/i.test(btn.tagName);
        const insideChoices = isItemTag && !!btn.closest('choices');
        if (insideChoices || choiceSet.has(normalizeChoiceText(btn.textContent))) {
            btn.classList.add(HIDDEN_CLASS);
            if (btn.parentElement && btn.parentElement !== mesText) touchedParents.add(btn.parentElement);
        }
    });

    // Hide wrapper <p>/<div>/<ul>/<ol>/<li> (walking upward) once only hidden CYOA items / <br> remain in it.
    const isVisibleNode = (node) => {
        if (node.nodeType === Node.TEXT_NODE) return node.textContent.trim().length > 0;
        if (node.nodeType === Node.ELEMENT_NODE) {
            if (node.tagName.toLowerCase() === 'br') return false;
            return !node.classList.contains(HIDDEN_CLASS);
        }
        return false;
    };
    let level = touchedParents;
    while (level.size) {
        const next = new Set();
        for (const parent of level) {
            if (parent === mesText || parent.classList.contains(HIDDEN_CLASS)) continue;
            if (![...parent.childNodes].some(isVisibleNode)) {
                parent.classList.add(HIDDEN_CLASS);
                if (parent.parentElement && parent.parentElement !== mesText) next.add(parent.parentElement);
            }
        }
        level = next;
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

    hideRawCyoaChoices(mesEl, choices);
    ensureCyoaObserver();

    const wrap = document.createElement('div');
    wrap.className = 'gf-cyoa-wrap';

    const skills = getCheckSkills();
    choices.forEach((choiceText, idx) => {
        const { text, skill } = splitChoiceSkill(choiceText, skills);
        const row = document.createElement('div');
        row.className = 'gf-cyoa-row';

        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'gf-cyoa-btn';
        btn.textContent = `${idx + 1}. ${text}`;
        if (skill) {
            const tag = document.createElement('span');
            tag.className = 'gf-badge gf-cyoa-skill';
            tag.textContent = `${skill.name} ${skill.bonus >= 0 ? '+' : ''}${skill.bonus}`;
            btn.append(' ', tag);
        }
        btn.title = 'Click to fill input; Shift+Click to send immediately';
        btn.addEventListener('click', (e) => fillTextarea(choiceText, e.shiftKey));

        const send = document.createElement('button');
        send.type = 'button';
        send.className = 'gf-cyoa-send';
        send.innerHTML = '<i class="fa-solid fa-paper-plane" aria-hidden="true"></i>';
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

/**
 * SillyTavern re-renders `.mes_text` after some events we decorate on (a regenerated
 * swipe is rendered after MESSAGE_RECEIVED; an edit is rendered after MESSAGE_EDITED),
 * which wipes the hide classes while our button panel in `.mes_block` survives. This
 * observer re-applies hiding whenever a decorated message's text is re-rendered.
 */
let cyoaObserver = null;
const pendingMes = new Set();
let flushScheduled = false;

function flushPending() {
    flushScheduled = false;
    const chat = getContext()?.chat || [];
    for (const mesEl of pendingMes) {
        if (!mesEl.isConnected || !mesEl.querySelector('.gf-cyoa-wrap')) continue;
        const msg = chat[Number(mesEl.getAttribute('mesid'))];
        if (!msg || msg.is_user) continue;
        hideRawCyoaChoices(mesEl, parseCyoaChoices(msg.mes || ''));
    }
    pendingMes.clear();
}

function ensureCyoaObserver() {
    if (cyoaObserver || typeof MutationObserver === 'undefined') return;
    const chatEl = document.getElementById('chat');
    if (!chatEl) return;
    cyoaObserver = new MutationObserver((mutations) => {
        for (const m of mutations) {
            const target = m.target.nodeType === Node.ELEMENT_NODE ? m.target : m.target.parentElement;
            if (!target?.closest?.('.mes_text')) continue;
            const mesEl = target.closest('.mes[mesid]');
            if (mesEl) pendingMes.add(mesEl);
        }
        if (pendingMes.size && !flushScheduled) {
            flushScheduled = true;
            requestAnimationFrame(flushPending);
        }
    });
    cyoaObserver.observe(chatEl, { childList: true, subtree: true });
}
