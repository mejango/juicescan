// On phones the Latest tab's feed loads its next page on reaching the end, like juicebox.money and
// revnet.money. `loadOnReach` loads when the end is in reach, and its `rearm` checks again after a page.
import { afterEach, expect, it, vi } from 'vitest';
import { loadOnReach } from '../src/discover.js';

afterEach(() => vi.unstubAllGlobals());

it('loads when the end comes into reach, and again after a page that still leaves it in reach', () => {
  let inReach = false;
  const disconnected = [];
  vi.stubGlobal('IntersectionObserver', function (report) {
    const observer = { observe: () => report([{ isIntersecting: inReach }]), disconnect: () => disconnected.push(observer) };
    return observer;
  });
  const load = vi.fn();
  const rearm = loadOnReach(document.createElement('div'), load);
  expect(load).not.toHaveBeenCalled();

  inReach = true;
  rearm();
  expect(load).toHaveBeenCalledTimes(1);
  rearm();
  expect(load).toHaveBeenCalledTimes(2);
  // Each check replaces the last observer.
  expect(disconnected).toHaveLength(2);
});
