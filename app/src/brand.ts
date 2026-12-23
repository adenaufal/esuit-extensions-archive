/**
 * The only place the product name, tagline and accent colour live.
 * The manifest, UI titles and export filenames all read from here.
 */
export const brand = {
  name: 'Social Exporter',
  /** Lowercase, filename-safe. Used for export filenames. */
  slug: 'social-exporter',
  tagline: 'Save what you can already see.',
  description: 'Export posts, comments and media from the social pages you open to CSV, Excel or JSON.',
  /** Accent colours. Both must keep 4.5:1 contrast with their paired text colour. */
  accent: { light: '#0b6b5d', lightText: '#ffffff', dark: '#6fd6c3', darkText: '#06231e' },
} as const;
