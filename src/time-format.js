// src/time-format.js
// How long something lasts and when it happens, in words. Coarse forms ("3h ago", "in 2 days") are elsewhere.

// "3 days", "1 hour", "1.5 days". A ruleset that lasts 0 seconds can be changed at any time.
export function formatDuration(secs) {
  var s = Number(secs);
  if (s === 0) return 'Flexible';
  var unit = s >= 86400 ? ['day', 86400] : s >= 3600 ? ['hour', 3600] : s >= 60 ? ['minute', 60] : ['second', 1];
  var n = Math.round(s / unit[1] * 10) / 10;
  return n + ' ' + unit[0] + (n === 1 ? '' : 's');
}

// "Dec 15, 2026, 2:30 PM", from seconds.
export function formatDateTime(sec) {
  var date = new Date(Number(sec) * 1000);
  return isNaN(date) ? '—' : date.toLocaleString('en-US', { dateStyle: 'medium', timeStyle: 'short' });
}
