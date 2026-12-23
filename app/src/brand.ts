/**
 * The only place the product name, tagline and accent colour live.
 * The manifest, UI titles and export filenames all read from here.
 */
export const brand = {
  name: 'Postrow',
  /** Lowercase, filename-safe. Used for export filenames. */
  slug: 'postrow',
  tagline: 'Every post, one row.',
  description: 'Export posts, comments and media from the social pages you open to CSV, Excel or JSON.',
  /** Accent colours. Both must keep 4.5:1 contrast with their paired text colour. */
  accent: { light: '#8a5a00', lightText: '#ffffff', dark: '#f2b93b', darkText: '#2a1c00' },
} as const;
