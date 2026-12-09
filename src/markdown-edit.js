import { ipfsHttpUrl } from './chain.js';

// Apply a formatting button to a textarea's value and selection. Returns the new value with the
// selection placed on the text the writer will type over next. Mirrors juicebox.money's markdown-edit.
var WRAPS = { bold: ['**', 'bold text'], italic: ['_', 'italic text'], code: ['`', 'code'] };
var PREFIXES = { heading: '## ', list: '- ' };

export function applyMarkdown(value, start, end, tool) {
  // A mark beside a space is not read as formatting, so the selection's outer whitespace stays outside it.
  if (WRAPS[tool] || tool === 'link') {
    var picked = value.slice(start, end);
    start += picked.length - picked.trimStart().length;
    end = Math.max(start, end - (picked.length - picked.trimEnd().length));
  }
  var selected = value.slice(start, end);
  if (tool === 'code' && selected.indexOf('\n') !== -1) {
    return { value: value.slice(0, start) + '```\n' + selected + '\n```' + value.slice(end), start: start + 4, end: start + 4 + selected.length };
  }
  if (WRAPS[tool]) {
    var mark = WRAPS[tool][0], text = selected || WRAPS[tool][1];
    return { value: value.slice(0, start) + mark + text + mark + value.slice(end), start: start + mark.length, end: start + mark.length + text.length };
  }
  if (tool === 'link') {
    var label = selected || 'link text', url = 'https://', urlStart = start + label.length + 3;
    return { value: value.slice(0, start) + '[' + label + '](' + url + ')' + value.slice(end), start: urlStart, end: urlStart + url.length };
  }
  // Line tools mark every line the selection touches, or unmark them when all are marked.
  var prefix = PREFIXES[tool];
  var lineStart = value.lastIndexOf('\n', start - 1) + 1;
  var nextBreak = value.indexOf('\n', end);
  var lineEnd = nextBreak === -1 ? value.length : nextBreak;
  var lines = value.slice(lineStart, lineEnd).split('\n');
  var marked = lines.every(function (line) { return line.startsWith(prefix); });
  var block = lines.map(function (line) { return marked ? line.slice(prefix.length) : prefix + line; }).join('\n');
  return { value: value.slice(0, lineStart) + block + value.slice(lineEnd), start: lineStart, end: lineStart + block.length };
}

// Markdown as DOM nodes: headings, bold, italic, code, links, images, lists and quotes. Project text is
// untrusted, so every node is built here and text only ever becomes a text node. Links open http(s) and
// mailto addresses; images load from https or IPFS only.
var INLINE = /(`[^`\n]+`)|(!?)\[([^\]\n]*)\]\(([^)\s]+)\)|\*\*([\s\S]+?)\*\*|__([\s\S]+?)__|\*([^*\n]+)\*|(?:^|(?<=\W))_([^_\n]+)_(?=\W|$)/g;
function inlineInto(parent, text, imageSrc) {
  var last = 0, m;
  var re = new RegExp(INLINE.source, 'g');
  function plain(to) { if (to > last) parent.appendChild(document.createTextNode(text.slice(last, to))); }
  function wrap(tag, inner) { var n = document.createElement(tag); inlineInto(n, inner.trim(), imageSrc); parent.appendChild(n); }
  while ((m = re.exec(text))) {
    plain(m.index);
    if (m[1]) { var c = document.createElement('code'); c.textContent = m[1].slice(1, -1); parent.appendChild(c); }
    else if (m[4] !== undefined) {
      if (m[2]) {
        var src = imageSrc ? imageSrc(m[4]) : '';
        if (src) { var img = document.createElement('img'); img.src = src; img.alt = m[3]; img.loading = 'lazy'; img.referrerPolicy = 'no-referrer'; parent.appendChild(img); }
      } else if (/^(https?:\/\/|mailto:)/i.test(m[4])) {
        var a = document.createElement('a'); a.href = m[4]; a.target = '_blank'; a.rel = 'noopener noreferrer';
        inlineInto(a, m[3], imageSrc); parent.appendChild(a);
      } else parent.appendChild(document.createTextNode(m[3]));
    }
    else if (m[5] !== undefined || m[6] !== undefined) wrap('strong', m[5] !== undefined ? m[5] : m[6]);
    else wrap('em', m[7] !== undefined ? m[7] : m[8]);
    last = m.index + m[0].length;
  }
  plain(text.length);
}

function markdownImageSrc(url) {
  if (/^https:\/\//i.test(url)) return url;
  return /^ipfs:\/\/[A-Za-z0-9]/.test(url) && url.indexOf('..') === -1 ? ipfsHttpUrl(url) : '';
}

export function renderMarkdownInto(container, source) {
  var imageSrc = markdownImageSrc;
  var lines = String(source || '').slice(0, 50000).replace(/\r\n?/g, '\n').split('\n');
  var para = [], list = null, quote = null;
  function flush() {
    if (para.length) {
      var p = document.createElement('p'); p.className = 'detail-about-para';
      para.forEach(function (line, i) { if (i) p.appendChild(document.createElement('br')); inlineInto(p, line, imageSrc); });
      (quote || container).appendChild(p); para = [];
    }
  }
  function close() { flush(); list = null; quote = null; }
  for (var i = 0; i < lines.length; i++) {
    var line = lines[i], m;
    if (/^\s*```/.test(line)) {
      close();
      var code = [];
      for (i++; i < lines.length && !/^\s*```/.test(lines[i]); i++) code.push(lines[i]);
      var pre = document.createElement('pre'), inner = document.createElement('code');
      inner.textContent = code.join('\n'); pre.appendChild(inner); container.appendChild(pre);
    } else if ((m = /^\s{0,3}(#{1,6})\s+(.*)$/.exec(line))) {
      close();
      var h = document.createElement('h' + Math.min(6, m[1].length + 2)); h.className = 'detail-about-heading';
      inlineInto(h, m[2].replace(/\s+#+\s*$/, ''), imageSrc); container.appendChild(h);
    } else if ((m = /^\s*(?:([-*+])|\d+[.)])\s+(.*)$/.exec(line))) {
      flush(); quote = null;
      var tag = m[1] ? 'ul' : 'ol';
      if (!list || list.tagName.toLowerCase() !== tag) { list = document.createElement(tag); list.className = 'detail-about-list'; container.appendChild(list); }
      var li = document.createElement('li'); li.className = 'detail-about-li'; inlineInto(li, m[2], imageSrc); list.appendChild(li);
    } else if ((m = /^\s*>\s?(.*)$/.exec(line))) {
      list = null;
      if (!quote) { flush(); quote = document.createElement('blockquote'); container.appendChild(quote); }
      if (m[1].trim()) para.push(m[1]); else flush();
    } else if (!line.trim()) close();
    else { if (quote && !para.length) quote = null; list = null; para.push(line); }
  }
  close();
}

// The formatting buttons for a description textarea, with a preview of what the project page will show.
// Each edit fires `input`, so the field's own listeners see it like typing. Append the returned node, then
// the textarea: the preview takes the textarea's place while it is on.
export function markdownTools(area) {
  var tools = document.createElement('div');
  tools.className = 'create-chip-row';
  var preview = document.createElement('div');
  preview.className = 'markdown-preview detail-about-desc'; preview.hidden = true;
  var modes = ['Write', 'Preview'].map(function (label) {
    var b = document.createElement('button');
    b.type = 'button'; b.className = 'create-chip'; b.textContent = label;
    b.addEventListener('click', function () { show(label === 'Preview'); });
    tools.appendChild(b);
    return b;
  });
  var buttons = [];
  function show(on) {
    modes[0].classList.toggle('active', !on); modes[1].classList.toggle('active', on);
    modes[0].setAttribute('aria-pressed', String(!on)); modes[1].setAttribute('aria-pressed', String(on));
    buttons.forEach(function (b) { b.hidden = on; });
    area.hidden = on; preview.hidden = !on;
    if (!on) return;
    preview.textContent = '';
    if (area.value.trim()) renderMarkdownInto(preview, area.value); else preview.textContent = 'Nothing to preview.';
    if (!preview.parentNode && area.parentNode) area.parentNode.insertBefore(preview, area.nextSibling);
  }
  [['bold', 'Bold'], ['italic', 'Italic'], ['code', 'Code'], ['heading', 'Heading'], ['link', 'Link'], ['list', 'List']].forEach(function (tool) {
    var b = document.createElement('button');
    b.type = 'button'; b.className = 'create-chip'; b.textContent = tool[1];
    b.addEventListener('click', function () {
      var edit = applyMarkdown(area.value, area.selectionStart, area.selectionEnd, tool[0]);
      area.value = edit.value;
      area.dispatchEvent(new Event('input', { bubbles: true }));
      area.focus(); area.setSelectionRange(edit.start, edit.end);
    });
    tools.appendChild(b); buttons.push(b);
  });
  show(false);
  return tools;
}
