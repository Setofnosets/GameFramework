/**
 * HUD tab for Story Plans. Plans are spoilers, so every draft stays folded until the player opens it
 * and nothing outside the fold (or in a toast) says what is in one.
 */

import { PLAN_KINDS, PLAN_RATINGS, ratingTally } from '../modules/planning.js';

const esc = (s) => String(s ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');

/** Drafts the player has unfolded; survives re-renders. */
const open = new Set();

const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;
const castLabel = (c) => (c.name ? `${c.name}${c.role ? ` (${c.role})` : ''}` : `Someone new: ${c.role}`);
const row = (label, value) => (value ? `<div class="gf-plan-row"><span class="gf-muted-sm">${label}</span><div>${value}</div></div>` : '');
const list = (items) => (items?.length ? `<ul class="gf-list">${items.map(i => `<li>${esc(i)}</li>`).join('')}</ul>` : '');

function planHtml(plan, isPick) {
    const badge = isPick ? '<span class="gf-badge">Picked</span>'
        : plan.rejected ? `<span class="gf-badge gf-badge-warn">Rejected: ${esc(plan.rejected)}</span>` : '';
    const source = [plan.source?.id, plan.source?.who].filter(Boolean).join(', ');
    return `
        <div class="gf-card gf-plan" data-plan="${esc(plan.id)}">
            <div class="gf-card-title gf-plan-title"><span>${esc(PLAN_KINDS[plan.kind] || plan.kind || 'Plan')}</span>${badge}</div>
            <div>${esc(plan.purpose)}</div>
            ${row('Hidden fact', plan.fact ? `${esc(plan.fact)} <span class="gf-muted-sm">${plan.factFrom ? 'Already in your story.' : 'Invented by the planner.'}</span>` : '')}
            ${row('Grows from', plan.source?.quote ? `“${esc(plan.source.quote)}” <span class="gf-muted-sm">${esc(source)}</span>` : '')}
            ${row('Who', esc((plan.cast || []).map(castLabel).join('; ')))}
            ${row('Hints', list(plan.hints))}
            ${row('Ways in for you', list(plan.routes))}
            ${row('If you never look', esc(plan.firstMove))}
            ${row('Mood', esc([plan.mood, plan.size].filter(Boolean).join(', ')))}
            ${plan.rejected ? '' : `<div class="gf-chips">
                ${Object.entries(PLAN_RATINGS).map(([id, label]) => `<button type="button" class="gf-btn-xs gf-plan-rate ${plan.rating === id ? 'gf-btn-primary' : ''}" data-rating="${id}" aria-pressed="${plan.rating === id}">${label}</button>`).join('')}
            </div>`}
        </div>`;
}

export function renderPlansPanel(state, plans) {
    const drafts = [...(state?.drafts || [])].reverse();
    const tally = ratingTally(state);
    const busy = plans.isBusy();
    const root = document.createElement('div');
    root.innerHTML = `
        <div class="gf-card">
            <div class="gf-card-title">Story plans</div>
            <div class="gf-muted-sm">Experimental. Drafts three ideas for later in this story. They are not used in the story yet: read them and mark the ones you would want to play.</div>
            ${tally.rated ? `<div class="gf-kv"><span>You would play</span><strong>${tally.yes} of ${tally.rated} rated</strong></div>` : ''}
            <div class="gf-chips"><button type="button" class="gf-btn-xs gf-btn-primary gf-plan-draft" ${busy ? 'disabled' : ''}>${busy ? 'Drafting…' : 'Draft plans'}</button></div>
        </div>
        ${drafts.map(d => `
        <details class="gf-details gf-plan-batch" data-draft="${esc(d.id)}" ${open.has(d.id) ? 'open' : ''}>
            <summary>Message #${esc(d.at)}: ${plural(d.plans.length, 'plan')}, ${d.pick ? '1 picked' : 'none good enough'} (spoilers)</summary>
            ${d.plans.map(p => planHtml(p, p.id === d.pick)).join('')}
        </details>`).join('')}
    `;

    root.querySelector('.gf-plan-draft').addEventListener('click', async () => {
        const res = await plans.draft();
        if (res?.error) window.toastr?.warning?.(res.error, 'Story plans');
        else if (res?.cutOff) window.toastr?.info?.(`The answer was cut off, so this draft only has ${plural(res.plans, 'plan')}.`, 'Story plans');
    });
    root.querySelectorAll('.gf-plan-batch').forEach(el => {
        const id = el.dataset.draft;
        el.addEventListener('toggle', () => { if (el.open) open.add(id); else open.delete(id); });
        el.querySelectorAll('.gf-plan').forEach(card => {
            card.querySelectorAll('.gf-plan-rate').forEach(btn => btn.addEventListener('click', () => {
                const chosen = btn.getAttribute('aria-pressed') === 'true';
                plans.rate(id, card.dataset.plan, chosen ? '' : btn.dataset.rating);
            }));
        });
    });
    return root;
}
