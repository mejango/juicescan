import { describe, expect, it } from 'vitest';
import { memoMedia, memoWithMedia } from '../src/memo-media.js';

var uri = 'ipfs://bafkreiabc123';
describe('memo media', function () {
  it('round-trips a note with a picture, a picture alone, and a note alone', function () {
    expect(memoMedia(memoWithMedia(' gm ', uri))).toEqual({ text: 'gm', mediaUri: uri });
    expect(memoMedia(memoWithMedia('', uri))).toEqual({ text: '', mediaUri: uri });
    expect(memoMedia(memoWithMedia('gm', null))).toEqual({ text: 'gm', mediaUri: null });
  });
  it('only reads a link at the end, never one mid-note', function () {
    expect(memoMedia('see ' + uri + ' here').mediaUri).toBeNull();
    expect(memoMedia('x' + uri).mediaUri).toBeNull();
  });
});
