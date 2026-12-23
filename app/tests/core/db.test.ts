import { expect, it } from 'vitest';
import { mergeBatch, type StoredItem } from '../../src/core/db';
import { post } from './helpers';

it('numbers new items, merges known ones in place and counts uniques', () => {
  const old: StoredItem = { sessionId: 's', id: 'x:post:1', seq: 0, item: post('1', { url: 'https://x.com/1' }) };
  const likes = { likes: 3, comments: null, shares: null, views: null };
  const { puts, count } = mergeBatch('s', 1, new Map([[old.id, old]]), [post('2'), post('1', { metrics: likes }), post('2'), post('3')]);
  expect(count).toBe(3);
  expect(puts.map((p) => [p.id, p.seq])).toEqual([['x:post:2', 1], ['x:post:1', 0], ['x:post:3', 2]]);
  expect(puts[1]?.item).toMatchObject({ url: 'https://x.com/1', metrics: likes });
});
