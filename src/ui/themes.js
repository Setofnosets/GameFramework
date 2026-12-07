/**
 * Curated CSS variable theme system for GameFramework UI.
 */

export const THEMES = {
    obsidian: {
        name: 'Obsidian Glass',
        vars: {
            '--gf-bg': 'rgba(18, 20, 28, 0.94)',
            '--gf-surface': 'rgba(28, 31, 44, 0.92)',
            '--gf-surface-2': 'rgba(38, 42, 58, 0.85)',
            '--gf-border': 'rgba(255, 255, 255, 0.11)',
            '--gf-text': '#e8ecf4',
            '--gf-muted': '#9aa4b8',
            '--gf-accent': '#7c8cff',
            '--gf-good': '#34d399',
            '--gf-warn': '#fbbf24',
            '--gf-danger': '#f87171',
        },
    },
    arcane: {
        name: 'Arcane Slate',
        vars: {
            '--gf-bg': 'rgba(15, 21, 32, 0.95)',
            '--gf-surface': 'rgba(24, 34, 52, 0.92)',
            '--gf-surface-2': 'rgba(34, 48, 72, 0.86)',
            '--gf-border': 'rgba(148, 184, 255, 0.18)',
            '--gf-text': '#e2ecff',
            '--gf-muted': '#8ea4c8',
            '--gf-accent': '#60a5fa',
            '--gf-good': '#2dd4bf',
            '--gf-warn': '#f59e0b',
            '--gf-danger': '#fb7185',
        },
    },
    parchment: {
        name: 'Warm Parchment',
        vars: {
            '--gf-bg': 'rgba(34, 27, 22, 0.95)',
            '--gf-surface': 'rgba(48, 39, 31, 0.93)',
            '--gf-surface-2': 'rgba(62, 50, 40, 0.88)',
            '--gf-border': 'rgba(235, 205, 165, 0.2)',
            '--gf-text': '#f3eadc',
            '--gf-muted': '#bfa98d',
            '--gf-accent': '#e2a354',
            '--gf-good': '#6ee7b7',
            '--gf-warn': '#fcd34d',
            '--gf-danger': '#f87171',
        },
    },
    neon: {
        name: 'Midnight Neon',
        vars: {
            '--gf-bg': 'rgba(11, 11, 20, 0.96)',
            '--gf-surface': 'rgba(20, 20, 36, 0.94)',
            '--gf-surface-2': 'rgba(32, 30, 56, 0.88)',
            '--gf-border': 'rgba(192, 132, 252, 0.22)',
            '--gf-text': '#f0ecff',
            '--gf-muted': '#a79ec4',
            '--gf-accent': '#c084fc',
            '--gf-good': '#4ade80',
            '--gf-warn': '#facc15',
            '--gf-danger': '#fb7185',
        },
    },
};

export function applyTheme(themeId = 'obsidian', accentOverride = '') {
    const t = THEMES[themeId] || THEMES.obsidian;
    const root = document.documentElement;
    if (!root) return;
    for (const [k, v] of Object.entries(t.vars)) {
        root.style.setProperty(k, v);
    }
    if (accentOverride && /^#[0-9a-f]{3,8}$/i.test(accentOverride)) {
        root.style.setProperty('--gf-accent', accentOverride);
    }
}
