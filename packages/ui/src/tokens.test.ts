// @vitest-environment node
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { colors, radii, space, TOUCH_TARGET, type } from './tokens';

const css = readFileSync(new URL('./styles.css', import.meta.url), 'utf8');

function contrast(a: string, b: string) {
  const luminance = (hex: string) => {
    const [r, g, bl] = [1, 3, 5].map((i) => {
      const c = parseInt(hex.slice(i, i + 2), 16) / 255;
      return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
    }) as [number, number, number];
    return 0.2126 * r + 0.7152 * g + 0.0722 * bl;
  };
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x) as [number, number];
  return (hi + 0.05) / (lo + 0.05);
}

describe('tokens', () => {
  it('match the CSS custom properties', () => {
    const groups = { '': colors, 'space-': space, 'radius-': radii, 'type-': type };
    for (const [prefix, group] of Object.entries(groups)) {
      for (const [name, value] of Object.entries(group)) {
        expect(css).toContain(`--spark-${prefix}${name}: ${String(value)};`);
      }
    }
    expect(css).toContain(`--spark-touch: ${TOUCH_TARGET};`);
  });

  it('give buttons and navigation at least a 48px target', () => {
    expect(TOUCH_TARGET).toBe('3rem');
    expect(css).toMatch(/\.spark-btn \{[^}]*min-height: var\(--spark-touch\)/);
    expect(css).toMatch(/\.spark-nav__item \{[^}]*min-height: 3\.5rem/);
  });

  it.each([
    [colors.ivory, colors.bg],
    [colors.muted, colors.surface],
    [colors.ink, colors.orange],
    [colors.ink, colors.mint],
  ])('keeps %s on %s readable', (fg, bg) => {
    expect(contrast(fg, bg)).toBeGreaterThanOrEqual(4.5);
  });
});
