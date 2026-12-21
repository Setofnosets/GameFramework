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
