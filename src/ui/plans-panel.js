/**
 * HUD tab for Story Plans. Plans are spoilers, so the running one and every draft stay folded until
 * the player opens them, and nothing outside a fold (or in a toast) says what is in one.
 */

import { PLAN_BOLDNESS, PLAN_FREQUENCY, PLAN_KINDS, PLAN_LIBRARY, PLAN_NEWCOMERS, PLAN_RATINGS, ratingTally, resolvePlanningConfig } from '../modules/planning.js';
import { asHint, emptyRunState, hintsNeeded, PLAN_ENDINGS, shownHints } from '../modules/plan-run.js';

const esc = (s) => String(s ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');

/** Drafts (and the settings) the player has unfolded; survives re-renders. */
const open = new Set();

const plural = (n, word, many = `${word}s`) => `${n} ${n === 1 ? word : many}`;
const castLabel = (c) => {
    if (!c.name) return `${c.as ? `“${c.as}”` : 'Someone new'}: ${c.role}`;
    return `${c.name}${c.status === 'new' ? ', new' : c.status === 'library' ? ', from your Library' : c.as ? `, “${c.as}” in your story` : ''}${c.role && c.role !== c.name ? ` (${c.role})` : ''}`;
};
const row = (label, value) => (value ? `<div class="gf-plan-row"><span class="gf-muted-sm">${label}</span><div>${value}</div></div>` : '');
const list = (items) => (items?.length ? `<ul class="gf-list">${items.map(i => `<li>${esc(i)}</li>`).join('')}</ul>` : '');

const HINT_STATE = { shown: 'shown', skipped: 'left out' };
const hintRow = (hints) => row('Hints', (hints || []).length
    ? `<ul class="gf-list">${hints.map(h => `<li>${esc(asHint(h).text)}${HINT_STATE[h.state] ? ` <span class="gf-muted-sm">(${HINT_STATE[h.state]})</span>` : ''}</li>`).join('')}</ul>` : '');

/** What a plan is about, for a draft and for the running plan alike. */
const planRows = (plan) => `
            <div>${esc(plan.purpose)}</div>
            ${row('Who wants what', esc(plan.want))}
            ${row('Hidden fact', plan.fact ? `${esc(plan.fact)} <span class="gf-muted-sm">${plan.hold || plan.factFrom ? 'Already in your story.' : 'Invented by the planner.'}</span>` : '')}
            ${row('Grows from', plan.source?.quote ? `“${esc(plan.source.quote)}” <span class="gf-muted-sm">${esc([plan.source.id, plan.source.who].filter(Boolean).join(', '))}</span>` : '')}
            ${row('Who', esc((plan.cast || []).map(castLabel).join('; ')))}
            ${hintRow(plan.hints)}
            ${row('Ways in for you', list(plan.routes))}
            ${row('If you never look', plan.firstMove ? `${esc(plan.firstMove)}${plan.moved ? ' <span class="gf-muted-sm">(happened)</span>' : ''}` : '')}
            ${row('Mood', esc([plan.mood, plan.size].filter(Boolean).join(', ')))}`;

/** What the plans are up to, without giving anything away. */
function statusText(state, { waiting, preparing }) {
    const inLine = state.run ? `${waiting} more waiting.` : `${plural(waiting, 'plan')} waiting.`;
    return [runText(state, waiting), waiting && !state.paused ? inLine : '', preparing ? 'The next one is being made ready.' : ''].filter(Boolean).join(' ');
}

function runText(state, waiting) {
    const { run, rest, paused } = state;
    if (paused) return 'Paused. Nothing from a plan reaches the story.';
    if (!run) return rest ? `No plan is running. The next one can start in ${plural(rest, 'reply', 'replies')}.` : waiting ? 'No plan is running. The next one starts by itself while you play.' : 'No plan is running. The next one is drafted by itself while you play.';
    if (run.phase === 'open') return '1 plan is open: it is part of the story now.';
    if (run.phase !== 'hinting') return `1 plan is running. ${plural(shownHints(run).length, 'hint')} shown, and it is up to you whether you follow.`;
    return `1 plan is running. ${shownHints(run).length} of ${plural(hintsNeeded(run), 'hint')} shown.`;
}

function runHtml(state, line) {
    const { run, paused, avoid } = state;
    return `
        <div class="gf-plan-status">${esc(statusText(state, line))}</div>
        <div class="gf-chips">
            <button type="button" class="gf-btn-xs gf-plan-pause">${paused ? 'Resume' : 'Pause'}</button>
            ${run ? `<button type="button" class="gf-btn-xs gf-plan-drop" title="Ends this plan without telling you what it was">Drop it</button>
            <button type="button" class="gf-btn-xs gf-plan-avoid" title="Ends this plan and keeps its kind out of this chat">Not this kind</button>` : ''}
        </div>
        ${avoid.length ? `<div class="gf-muted-sm">${plural(avoid.length, 'kind')} of plan left out in this chat. <button type="button" class="gf-btn-xs gf-plan-allow">Allow all again</button></div>` : ''}
        ${run ? `
        <details class="gf-details" data-fold="${esc(run.key)}" ${open.has(run.key) ? 'open' : ''}>
            <summary>Show the plan (spoilers)</summary>
            <div class="gf-card gf-plan">
                <div class="gf-card-title gf-plan-title"><span>${esc(PLAN_KINDS[run.kind] || 'Plan')}</span></div>
                ${planRows(run)}
            </div>
        </details>` : ''}`;
}

function planBadge(plan, { isPick, run, ended, waits }) {
    if (run) return '<span class="gf-badge">Running</span>';
    if (ended) return `<span class="gf-badge">${esc(PLAN_ENDINGS[ended.reason])}</span>`;
    if (plan.rejected) return `<span class="gf-badge gf-badge-warn">Rejected: ${esc(plan.rejected)}</span>`;
    if (plan.gone) return '<span class="gf-badge">No longer fits</span>';
    if (waits) return `<span class="gf-badge">${isPick ? 'Picked, waiting' : 'Waiting'}</span>`;
    return isPick ? '<span class="gf-badge">Picked</span>' : '';
}

function planHtml(plan, status) {
    return `
        <div class="gf-card gf-plan" data-plan="${esc(plan.id)}">
            <div class="gf-card-title gf-plan-title"><span>${esc(PLAN_KINDS[plan.kind] || plan.kind || 'Plan')}</span>${planBadge(plan, status)}</div>
            ${planRows(plan)}
            ${plan.rejected ? '' : `<div class="gf-chips">
                ${Object.entries(PLAN_RATINGS).map(([id, label]) => `<button type="button" class="gf-btn-xs gf-plan-rate ${plan.rating === id ? 'gf-btn-primary' : ''}" data-rating="${id}" aria-pressed="${plan.rating === id}">${label}</button>`).join('')}
                ${status.run ? '' : '<button type="button" class="gf-btn-xs gf-plan-use">Use this plan</button>'}
            </div>`}
        </div>`;
}

const select = (cls, attrs, options, value) => `<select class="gf-input ${cls}" ${attrs}>${Object.entries(options).map(([id, label]) => `<option value="${id}" ${id === value ? 'selected' : ''}>${label}</option>`).join('')}</select>`;

function settingsHtml(s, noneInLibrary) {
    return `
        <details class="gf-details gf-plan-settings" data-fold="settings" ${open.has('settings') ? 'open' : ''}>
            <summary>What kind of plans</summary>
            <label class="gf-form-row"><span>How bold</span>${select('', 'data-plan-set="boldness"', PLAN_BOLDNESS, s.boldness)}</label>
            <label class="gf-form-row"><span>New characters</span>${select('', 'data-plan-set="newcomers"', PLAN_NEWCOMERS, s.newcomers)}</label>
            <label class="gf-form-row"><span>Characters from your Library</span>${select('', 'data-plan-set="library"', PLAN_LIBRARY, s.library)}</label>
            <div class="gf-muted-sm">They are fitted into the story first, and only used when new characters may have a name.${noneInLibrary ? ' Your Library has nobody a plan could use yet.' : ''}</div>
            <label class="gf-form-row"><span>What you would like to see (optional)</span>
                <textarea class="gf-input" data-plan-set="wishes" rows="2" maxlength="600" placeholder="For example: a rival for the captain, less paperwork">${esc(s.wishes)}</textarea></label>
            <div class="gf-muted-sm">How often each kind comes up</div>
            <div class="gf-form-grid">
                ${Object.entries(PLAN_KINDS).map(([id, label]) => `<label class="gf-form-row"><span>${label}</span>${select('', `data-plan-kind="${id}"`, PLAN_FREQUENCY, s.kinds[id])}</label>`).join('')}
            </div>
        </details>`;
}

/** `config` is the effective config; `saveSettings(patch)` merges into its `planning` part. */
export function renderPlansPanel(saved, plans, { config, saveSettings }) {
    const state = { ...emptyRunState(), drafts: [], ...saved };
    const { run } = state;
    const drafts = [...state.drafts].reverse();
    const line = plans.waiting();
    const statusOf = (d, p) => ({
        waits: line.some(w => w.draft === d.id && w.plan.id === p.id),
        isPick: p.id === d.pick,
        run: run?.draft === d.id && run.plan === p.id,
        ended: state.closed.find(c => c.draft === d.id && c.plan === p.id),
    });
    const tally = ratingTally(state);
    const busy = plans.isBusy();
    const root = document.createElement('div');
    root.innerHTML = `
        <div class="gf-card">
            <div class="gf-card-title">Story plans</div>
            <div class="gf-muted-sm">Experimental. One plan at a time drops small hints into the story. Follow them or ignore them: a plan never decides what you do. If you never follow up, it may come to you once, and you can turn it away. It works without you reading anything here.</div>
            ${runHtml(state, { waiting: line.length, preparing: plans.isPreparing() })}
            ${settingsHtml(resolvePlanningConfig(config), !plans.castableCount())}
            ${tally.rated ? `<div class="gf-kv"><span>You would play</span><strong>${tally.yes} of ${tally.rated} rated</strong></div>` : ''}
            <div class="gf-chips"><button type="button" class="gf-btn-xs gf-btn-primary gf-plan-draft" ${busy ? 'disabled' : ''}>${busy ? 'Drafting…' : 'Draft plans'}</button></div>
        </div>
        ${drafts.map(d => `
        <details class="gf-details gf-plan-batch" data-fold="${esc(d.id)}" ${open.has(d.id) ? 'open' : ''}>
            <summary>Message #${esc(d.at)}: ${plural(d.plans.length, 'plan')}, ${d.pick ? '1 picked' : 'none good enough'} (spoilers)</summary>
            ${d.plans.map(p => planHtml(p, statusOf(d, p))).join('')}
        </details>`).join('')}
    `;

    root.querySelector('.gf-plan-draft').addEventListener('click', async () => {
        const res = await plans.draft();
        if (res?.error) window.toastr?.warning?.(res.error, 'Story plans');
        else if (res?.cutOff) window.toastr?.info?.(`The answer was cut off, so this draft only has ${plural(res.plans, 'plan')}.`, 'Story plans');
    });
    const on = (cls, fn) => root.querySelector(cls)?.addEventListener('click', fn);
    on('.gf-plan-pause', () => plans.setPaused(!state.paused));
    on('.gf-plan-drop', () => plans.drop());
    on('.gf-plan-avoid', () => plans.drop({ avoidKind: true }));
    on('.gf-plan-allow', () => plans.allowAllKinds());
    // Nothing here needs a redraw, so typing and open menus are left alone.
    root.querySelectorAll('[data-plan-set]').forEach(el => el.addEventListener(el.tagName === 'TEXTAREA' ? 'input' : 'change', () => saveSettings({ [el.dataset.planSet]: el.value })));
    root.querySelectorAll('[data-plan-kind]').forEach(el => el.addEventListener('change', () => saveSettings({
        kinds: Object.fromEntries([...root.querySelectorAll('[data-plan-kind]')].map(x => [x.dataset.planKind, x.value])),
    })));
    root.querySelectorAll('[data-fold]').forEach(el => {
        const id = el.dataset.fold;
        el.addEventListener('toggle', () => { if (el.open) open.add(id); else open.delete(id); });
        el.querySelectorAll('.gf-plan').forEach(card => {
            card.querySelector('.gf-plan-use')?.addEventListener('click', () => plans.use(id, card.dataset.plan));
            card.querySelectorAll('.gf-plan-rate').forEach(btn => btn.addEventListener('click', () => {
                const chosen = btn.getAttribute('aria-pressed') === 'true';
                plans.rate(id, card.dataset.plan, chosen ? '' : btn.dataset.rating);
            }));
        });
    });
    return root;
}
