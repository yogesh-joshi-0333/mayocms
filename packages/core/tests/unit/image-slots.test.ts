import { describe, it, expect } from 'vitest';
import { withImageSlot, IMAGE_SLOTS } from '../../src/server/services/media/image-slots.js';

describe('image slots', () => {
  it('runs no more image jobs at once than the limit and finishes all of them', async () => {
    let running = 0;
    let peak = 0;
    const job = async (n: number) => {
      running++;
      peak = Math.max(peak, running);
      await new Promise((r) => setTimeout(r, 5));
      running--;
      return n;
    };
    const out = await Promise.all(Array.from({ length: 10 }, (_, i) => withImageSlot(() => job(i))));
    expect(out).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8, 9]);
    expect(peak).toBeLessThanOrEqual(IMAGE_SLOTS);
    expect(peak).toBeGreaterThan(0);
  });

  it('frees the slot when a job throws', async () => {
    await expect(withImageSlot(async () => { throw new Error('bad image'); })).rejects.toThrow('bad image');
    const results = await Promise.all(Array.from({ length: IMAGE_SLOTS + 2 }, () => withImageSlot(async () => 'ok')));
    expect(results.every((r) => r === 'ok')).toBe(true);
  });
});
