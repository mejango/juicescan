// Copy text to the clipboard. Rejects when the browser refuses, so a caller never claims a copy that did not happen.
export function copyPlainText(text) {
  if (navigator.clipboard && navigator.clipboard.writeText) return navigator.clipboard.writeText(text);
  return new Promise(function (resolve, reject) {
    try {
      var area = document.createElement('textarea'); area.value = text; area.setAttribute('readonly', '');
      area.style.position = 'fixed'; area.style.opacity = '0'; document.body.appendChild(area); area.select();
      var copied = document.execCommand('copy'); area.remove(); copied ? resolve() : reject(new Error('copy failed'));
    } catch (error) { reject(error); }
  });
}
