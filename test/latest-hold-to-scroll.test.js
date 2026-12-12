// On phones the Latest feed is a box: a swipe scrolls the page until a short hold arms the box for the
// next swipes. It disarms on a touch outside it or when left untouched. Same as juicebox.money and revnet.money.
import { afterEach, expect, it, vi } from 'vitest';
import { dwellToScroll } from '../src/discover.js';

function touch(target, type, x = 10, y = 10) {
  const event = new Event(type, { bubbles: true });
  event.touches = [{ clientX: x, clientY: y }];
  target.dispatchEvent(event);
}

afterEach(() => vi.useRealTimers());

it('arms on a short hold, stays armed for the next swipe, and disarms on an outside touch or when idle', () => {
  vi.useFakeTimers();
  const feed = document.createElement('div');
  const outside = document.createElement('p');
  document.body.append(feed, outside);
  dwellToScroll(feed);

  touch(feed, 'touchstart'); touch(feed, 'touchmove', 10, 40); vi.advanceTimersByTime(300); touch(feed, 'touchend');
  expect('armed' in feed.dataset).toBe(false);

  touch(feed, 'touchstart'); vi.advanceTimersByTime(250); touch(feed, 'touchend');
  expect('armed' in feed.dataset).toBe(true);
  touch(feed, 'touchstart'); touch(feed, 'touchmove', 10, 80); touch(feed, 'touchend');
  expect('armed' in feed.dataset).toBe(true);

  touch(outside, 'touchstart');
  expect('armed' in feed.dataset).toBe(false);

  touch(feed, 'touchstart'); vi.advanceTimersByTime(250); touch(feed, 'touchend');
  expect('armed' in feed.dataset).toBe(true);
  vi.advanceTimersByTime(4000);
  expect('armed' in feed.dataset).toBe(false);
});
