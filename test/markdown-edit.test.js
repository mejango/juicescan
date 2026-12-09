import { describe, expect, it } from 'vitest';
import { applyMarkdown, markdownTools, renderMarkdownInto } from '../src/markdown-edit.js';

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

describe('markdown rendering', () => {
  const html = (source) => { const d = document.createElement('div'); renderMarkdownInto(d, source); return d.innerHTML; };
  it('keeps outer spaces outside the marks, and adds code inline or fenced', () => {
    expect(applyMarkdown('a word here', 1, 7, 'bold').value).toBe('a **word** here');
    expect(applyMarkdown('run npm test now', 4, 12, 'code').value).toBe('run `npm test` now');
    expect(applyMarkdown('a\nb', 0, 3, 'code').value).toBe('```\na\nb\n```');
  });
  it('renders headings, bold with a stray space, italic, code, lists and links', () => {
    expect(html('### Help\n\n**Bold text. **\n\nuse `try/catch` and _this_\n\n- one\n- two')).toBe(
      '<h5 class="detail-about-heading">Help</h5><p class="detail-about-para"><strong>Bold text.</strong></p>'
      + '<p class="detail-about-para">use <code>try/catch</code> and <em>this</em></p>'
      + '<ul class="detail-about-list"><li class="detail-about-li">one</li><li class="detail-about-li">two</li></ul>');
    expect(html('[site](https://a.xyz) [bad](javascript:alert(1))')).toContain('<a href="https://a.xyz" target="_blank" rel="noopener noreferrer">site</a> bad');
  });
  it('never turns project text into markup', () => {
    expect(html('<img src=x onerror=alert(1)> snake_case_name ![x](http://a/b.png)')).toBe(
      '<p class="detail-about-para">&lt;img src=x onerror=alert(1)&gt; snake_case_name </p>');
  });
  it('handles links with parentheses, bold italic, numbered starts, and fences whole lines', () => {
    expect(html('[page](https://en.wikipedia.org/wiki/Juicebox_(software))')).toContain('href="https://en.wikipedia.org/wiki/Juicebox_(software)"');
    expect(html('***both*** and _one_ in a_b_c')).toBe('<p class="detail-about-para"><strong><em>both</em></strong> and <em>one</em> in a_b_c</p>');
    expect(html('3. three\n4. four')).toContain('<ol class="detail-about-list" start="3">');
    expect(applyMarkdown('Before first\nsecond after', 7, 19, 'code').value).toBe('```\nBefore first\nsecond after\n```');
  });
  it('stays fast on hostile input', () => {
    const started = Date.now();
    html('['.repeat(50000)); html('*'.repeat(50000)); html('_a'.repeat(25000)); html('`'.repeat(50000));
    expect(Date.now() - started).toBeLessThan(1000);
  });
  it('nests an indented item inside the item above it', () => {
    expect(html('- Operations\n  - Hosting\n  - Audits\n- Grants\n\n1. a\n   - b')).toBe(
      '<ul class="detail-about-list"><li class="detail-about-li">Operations<ul class="detail-about-list"><li class="detail-about-li">Hosting</li><li class="detail-about-li">Audits</li></ul></li><li class="detail-about-li">Grants</li></ul>'
      + '<ol class="detail-about-list"><li class="detail-about-li">a<ul class="detail-about-list"><li class="detail-about-li">b</li></ul></li></ol>');
  });
  it('comes back in Preview when its view is rebuilt', async () => {
    const mount = () => { const box = document.createElement('div'), area = document.createElement('textarea'); area.value = '# T'; box.appendChild(markdownTools(area, 'k')); box.appendChild(area); return box; };
    const pick = (box, label) => [...box.querySelectorAll('button')].find((b) => b.textContent === label);
    pick(mount(), 'Preview').click();
    const again = mount(); await Promise.resolve();
    expect(again.querySelector('.markdown-preview h3').textContent).toBe('T');
    pick(again, 'Write').click();
    const third = mount(); await Promise.resolve();
    expect(third.querySelector('textarea').hidden).toBe(false);
  });
  it('previews in place of the textarea', () => {
    const box = document.createElement('div'), area = document.createElement('textarea');
    area.value = '## Title'; box.appendChild(markdownTools(area)); box.appendChild(area);
    [...box.querySelectorAll('button')].find((b) => b.textContent === 'Preview').click();
    expect(area.hidden).toBe(true);
    expect(box.querySelector('.markdown-preview h4').textContent).toBe('Title');
    expect([...box.querySelectorAll('button')].map((b) => b.textContent)).toContain('Code');
  });
});
