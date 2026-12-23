import { brand } from '../brand';

/** Sets the page title and the accent variables that base.css reads. */
export function applyBrand(page?: string): void {
  document.title = page ? `${page} - ${brand.name}` : brand.name;
  const { style } = document.documentElement;
  style.setProperty('--brand-light', brand.accent.light);
  style.setProperty('--brand-light-text', brand.accent.lightText);
  style.setProperty('--brand-dark', brand.accent.dark);
  style.setProperty('--brand-dark-text', brand.accent.darkText);
}
