import { act } from 'preact/test-utils';
import { makeItem } from '../../src/platforms/util';
import type { ItemInput } from '../../src/platforms/util';

// Preact runs effects after a frame, so waits must be longer than one.
const FRAME_MS = 25;

export const flush = () => act(async () => { await new Promise((r) => setTimeout(r, FRAME_MS)); });

export function button(name: string | RegExp): HTMLButtonElement {
  const found = [...document.querySelectorAll('button')].find((b) =>
    typeof name === 'string' ? b.textContent === name : name.test(b.textContent ?? ''));
  if (!found) throw new Error(`No button ${name}. Have: ${[...document.querySelectorAll('button')].map((b) => b.textContent).join(' | ')}`);
  return found;
}

export const click = (el: HTMLElement) => act(async () => { el.click(); await new Promise((r) => setTimeout(r, FRAME_MS)); });

export async function input(el: HTMLInputElement | HTMLSelectElement, value: string) {
  await act(async () => {
    el.value = value;
    el.dispatchEvent(new Event(el instanceof HTMLSelectElement ? 'change' : 'input', { bubbles: true }));
  });
}

export const item = (n: number, more: Partial<ItemInput> = {}) =>
  makeItem({ platform: 'instagram', kind: 'post', nativeId: String(n), text: `Item number ${n}`, author: { handle: `user${n}` }, ...more });
