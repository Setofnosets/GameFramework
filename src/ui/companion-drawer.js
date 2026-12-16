/**
 * Adventure Companion OOC Sidecar Chat Drawer (#gf-companion-drawer).
 * Lets the user ask OOC continuity/rules questions and apply proposed deterministic state edits in 1 click.
 */

function esc(s) {
    return String(s ?? '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;');
}

export function createCompanionDrawerController(runtime) {
    let drawerEl = null;
    let open = false;
    let busy = false;

    function toggle(force) {
        open = typeof force === 'boolean' ? force : !open;
        render();
    }

    function render() {
        if (!open) {
            if (drawerEl) drawerEl.style.display = 'none';
            return;
        }
        if (!drawerEl) {
            drawerEl = document.createElement('div');
            drawerEl.id = 'gf-companion-drawer';
            drawerEl.className = 'gf-companion-drawer';
            document.body.appendChild(drawerEl);
        }
        drawerEl.style.display = 'flex';
        const history = runtime.companion.getHistory();

        drawerEl.innerHTML = `
            <div class="gf-hud-header">
                <span class="gf-hud-title"><i class="fa-solid fa-comments" aria-hidden="true"></i> Adventure Companion (OOC)</span>
                <button type="button" class="gf-icon-btn gf-comp-close"><i class="fa-solid fa-xmark" aria-hidden="true"></i></button>
            </div>
            <div class="gf-comp-messages">
                ${history.length ? history.map((m, idx) => `
                    <div class="gf-comp-msg gf-comp-${m.role}">
                        <div>${esc(m.text)}</div>
                        ${(m.actions || []).length ? `<div class="gf-chips" style="margin-top:4px;">${m.actions.map((a, ai) => `<button type="button" class="gf-btn-xs gf-btn-primary gf-comp-act" data-mi="${idx}" data-ai="${ai}">✓ ${esc(a.label)}</button>`).join('')}</div>` : ''}
                    </div>
                `).join('') : '<div class="gf-empty">Ask OOC questions about continuity, NPCs, quests, or request a state edit (e.g. "Add 50 gold").</div>'}
            </div>
            <div class="gf-comp-input-row">
                <input id="gf-comp-input" class="gf-input" style="flex:1;" placeholder="Ask Companion..." ${busy ? 'disabled' : ''} />
                <button type="button" id="gf-comp-send" class="gf-btn-xs gf-btn-primary" ${busy ? 'disabled' : ''}>${busy ? '…' : 'Send'}</button>
            </div>
        `;

        drawerEl.querySelector('.gf-comp-close').addEventListener('click', () => toggle(false));
        drawerEl.querySelectorAll('.gf-comp-act').forEach(btn => {
            btn.addEventListener('click', () => {
                const msg = history[Number(btn.dataset.mi)];
                const act = msg?.actions?.[Number(btn.dataset.ai)];
                if (act) runtime.companion.applyAction(act);
            });
        });

        const send = async () => {
            const inp = drawerEl.querySelector('#gf-comp-input');
            const q = inp?.value?.trim();
            if (!q || busy) return;
            busy = true;
            render();
            try {
                await runtime.companion.ask(q);
            } catch (err) {
                history.push({ role: 'assistant', text: `Error: ${err.message}`, actions: [] });
            } finally {
                busy = false;
                render();
            }
        };

        drawerEl.querySelector('#gf-comp-send').addEventListener('click', send);
        drawerEl.querySelector('#gf-comp-input').addEventListener('keydown', (e) => {
            if (e.key === 'Enter') send();
        });
    }

    return { toggle, render };
}
