// A note may carry one picture: its ipfs:// link rides at the end of the memo, so any client or explorer still
// sees a plain link. The same rule as juicebox.money's and revnet.money's src/lib/memo-media.ts.
var MEDIA = /(?:^|\s)(ipfs:\/\/[A-Za-z0-9]+)\s*$/;

// The memo to send: the note, then the pinned picture's link.
export function memoWithMedia(text, mediaUri) {
  var note = String(text || '').trim();
  return mediaUri ? (note ? note + ' ' + mediaUri : mediaUri) : note;
}

// A memo read back: its note and the picture it links at its end, if any.
export function memoMedia(memo) {
  var text = String(memo || '');
  var match = text.match(MEDIA);
  if (!match) return { text: text, mediaUri: null };
  return { text: text.slice(0, match.index).trim(), mediaUri: match[1] };
}
