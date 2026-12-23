import type { ItemKind, PlatformId } from '../core/types';
import { platformMetas } from '../platforms/meta';

const number = new Intl.NumberFormat();
const date = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' });

export const formatNumber = (n: number): string => number.format(n);

export function formatDate(iso: string): string {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? iso : date.format(d);
}

export const plural = (n: number, one: string, many = `${one}s`): string => `${formatNumber(n)} ${n === 1 ? one : many}`;

export const kindLabels: Record<ItemKind, { one: string; many: string }> = {
  post: { one: 'Post', many: 'Posts' },
  comment: { one: 'Comment', many: 'Comments' },
  reaction: { one: 'Reaction', many: 'Reactions' },
};

export const platformLabel = (id: PlatformId): string => platformMetas.find((m) => m.id === id)?.label ?? id;

export const errorText = (e: unknown): string => (e instanceof Error && e.message ? e.message : 'Unknown error.');
