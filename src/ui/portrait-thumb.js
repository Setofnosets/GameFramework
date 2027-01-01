/** Small character portraits for picker lists (Character Creator, narrative card Generate panel). */

function esc(s) {
    return String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

/** SillyTavern's own small thumbnail for a card ('avatar') or a persona ('persona'). */
export function thumbUrl(file, type = 'avatar') {
    return file && file !== 'none' ? `/thumbnail?type=${type}&file=${encodeURIComponent(file)}` : '';
}

/** Portrait box; shows a person icon when there is no image or it does not load. */
export function portraitHtml(src) {
    return `<span class="gf-cc-thumb" aria-hidden="true">${src ? `<img loading="lazy" src="${esc(src)}" alt="" onerror="this.remove()">` : ''}<i class="fa-solid fa-user"></i></span>`;
}

/** "Use the portrait" checkbox shared by the importers and creators. */
export function portraitToggleHtml({ id = '', cls = '', checked = false, disabled = false } = {}) {
    return `<label class="gf-toggle-row" title="Sends the character's picture to the AI and blends what it shows into the written appearance. Written facts win where they differ. Needs a model that can read images: choose one under Portrait Reader in the worker settings."><input type="checkbox" ${id ? `id="${esc(id)}"` : ''} class="${esc(cls)}" ${checked ? 'checked' : ''} ${disabled ? 'disabled' : ''} /><span>Also use the portrait for appearance (one extra AI call)</span></label>`;
}
