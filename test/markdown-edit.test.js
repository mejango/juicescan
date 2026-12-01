import { describe, expect, it } from 'vitest';
import { applyMarkdown } from '../src/markdown-edit.js';

describe('applyMarkdown', () => {
  it('wraps the selection, or inserts text to type over', () => {
    expect(applyMarkdown('a word here', 2, 6, 'bold')).toEqual({ value: 'a **word** here', start: 4, end: 8 });
    expect(applyMarkdown('', 0, 0, 'italic')).toEqual({ value: '_italic text_', start: 1, end: 12 });
  });
  it('selects the address of a new link', () => {
    const edit = applyMarkdown('see docs', 4, 8, 'link');
    expect(edit.value).toBe('see [docs](https://)');
    expect(edit.value.slice(edit.start, edit.end)).toBe('https://');
  });
  it('marks every line the selection touches, and unmarks them on a second press', () => {
    const listed = applyMarkdown('one\ntwo\nthree', 1, 6, 'list');
    expect(listed.value).toBe('- one\n- two\nthree');
    expect(applyMarkdown(listed.value, listed.start, listed.end, 'list').value).toBe('one\ntwo\nthree');
    expect(applyMarkdown('one\ntwo', 5, 5, 'heading').value).toBe('one\n## two');
  });
});
