/**
 * A small fixed number of image jobs may run at once. Each upload makes several resized copies, and every
 * copy holds a decoded picture in memory: many uploads at the same moment must wait their turn, not
 * use up the memory of a small server.
 */
export const IMAGE_SLOTS = 2;

let active = 0;
const waiting: Array<() => void> = [];

export async function withImageSlot<T>(job: () => Promise<T>): Promise<T> {
  if (active >= IMAGE_SLOTS) {
    await new Promise<void>((resolve) => waiting.push(resolve));
  } else {
    active++;
  }
  try {
    return await job();
  } finally {
    const next = waiting.shift();
    if (next) next(); // the slot passes straight to the next job
    else active--;
  }
}
