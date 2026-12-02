// Apply a formatting button to a textarea's value and selection. Returns the new value with the
// selection placed on the text the writer will type over next. Mirrors juicebox.money's markdown-edit.
var WRAPS = { bold: ['**', 'bold text'], italic: ['_', 'italic text'] };
var PREFIXES = { heading: '## ', list: '- ' };

export function applyMarkdown(value, start, end, tool) {
  var selected = value.slice(start, end);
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

// The formatting buttons for a description textarea. Each edit fires `input`, so the field's own
// listeners see it like typing.
export function markdownTools(area) {
  var tools = document.createElement('div');
  tools.className = 'create-chip-row';
  [['bold', 'Bold'], ['italic', 'Italic'], ['heading', 'Heading'], ['link', 'Link'], ['list', 'List']].forEach(function (tool) {
    var b = document.createElement('button');
    b.type = 'button'; b.className = 'create-chip'; b.textContent = tool[1];
    b.addEventListener('click', function () {
      var edit = applyMarkdown(area.value, area.selectionStart, area.selectionEnd, tool[0]);
      area.value = edit.value;
      area.dispatchEvent(new Event('input', { bubbles: true }));
      area.focus(); area.setSelectionRange(edit.start, edit.end);
    });
    tools.appendChild(b);
  });
  return tools;
}
