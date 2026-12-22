import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const themeCss = readFileSync(resolve(import.meta.dirname ?? process.cwd(), 'src/styles/theme.css'), 'utf8');

function parseHex(hex) {
    const clean = hex.trim().replace(/^#/, '');
    const value = Number.parseInt(clean, 16);
    return [(value >> 16) & 0xff, (value >> 8) & 0xff, value & 0xff];
}

function relativeLuminance(hex) {
    const [r, g, b] = parseHex(hex).map((channel) => {
        const srgb = channel / 255;
        return srgb <= 0.03928 ? srgb / 12.92 : ((srgb + 0.055) / 1.055) ** 2.4;
    });
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function contrastRatio(fg, bg) {
    const l1 = relativeLuminance(fg);
    const l2 = relativeLuminance(bg);
    const lighter = Math.max(l1, l2);
    const darker = Math.min(l1, l2);
    return (lighter + 0.05) / (darker + 0.05);
}

function readToken(name) {
    const match = themeCss.match(new RegExp(`${name}:\\s*(#[0-9a-fA-F]{6})\\s*;`));
    expect(match, `Expected CSS token ${name} to be defined as a 6-digit hex color`).not.toBeNull();
    return match[1];
}

describe('theme.css WCAG 2.2 AA contrast tokens', () => {
    it('ensures --faint and --thread-muted achieve >= 4.5:1 on white, --paper, and --muted', () => {
        const faint = readToken('--faint');
        const threadMuted = readToken('--thread-muted');
        const background = readToken('--background');
        const paper = readToken('--paper');
        const muted = readToken('--muted');

        for (const fg of [faint, threadMuted]) {
            for (const bg of [background, paper, muted]) {
                expect(contrastRatio(fg, bg)).toBeGreaterThanOrEqual(4.5);
            }
        }
    });

    it('defines --ink-panel-muted with >= 4.5:1 contrast on --ink-panel and maps it in @theme inline', () => {
        const inkPanel = readToken('--ink-panel');
        const inkPanelMuted = readToken('--ink-panel-muted');

        expect(contrastRatio(inkPanelMuted, inkPanel)).toBeGreaterThanOrEqual(4.5);
        expect(themeCss).toMatch(/--color-ink-panel-muted:\s*var\(--ink-panel-muted\);/);
    });
});
