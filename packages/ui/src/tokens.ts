/** Mirrors the custom properties in styles.css; a test keeps the two in step. */
export const colors = {
  bg: '#06081f',
  surface: '#11153a',
  'surface-raised': '#1b2052',
  border: '#454b8a',
  ivory: '#fff6e0',
  muted: '#bfbde6',
  orange: '#ff7a1a',
  mint: '#6ff2b4',
  ink: '#0b0d28',
} as const;

export const space = { 1: '0.25rem', 2: '0.5rem', 3: '0.75rem', 4: '1rem', 5: '1.5rem', 6: '2rem' } as const;

export const radii = { sm: '0.625rem', md: '1rem', lg: '1.375rem', pill: '999px' } as const;

export const type = {
  caption: '0.8125rem',
  body: '1rem',
  lead: '1.125rem',
  title: '1.5rem',
  display: '2.5rem',
  numeral: '4.5rem',
} as const;

/** Minimum touch target, in CSS pixels at the default text size. */
export const TOUCH_TARGET = '3rem';

export const cssVar = {
  color: (name: keyof typeof colors) => `var(--spark-${name})`,
  space: (step: keyof typeof space) => `var(--spark-space-${step})`,
  radius: (name: keyof typeof radii) => `var(--spark-radius-${name})`,
  type: (name: keyof typeof type) => `var(--spark-type-${name})`,
  touch: 'var(--spark-touch)',
};
