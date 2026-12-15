import { expect, it } from 'vitest';
import { formatDateTime, formatDuration } from '../src/time-format.js';

it('names a duration in its largest unit, singular when it is one', () => {
  expect([0, 1, 1200, 3600, 10800, 86400, 129600, 2592000].map(formatDuration))
    .toEqual(['Flexible', '1 second', '20 minutes', '1 hour', '3 hours', '1 day', '1.5 days', '30 days']);
});

it('names a moment without seconds, and an impossible one as a dash', () => {
  expect(formatDateTime(1765800000)).toMatch(/^Dec 1[45], 2025, \d{1,2}:\d{2}\s[AP]M$/);
  expect(formatDateTime('never')).toBe('—');
});
