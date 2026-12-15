import { copyPlainText } from './copy-text.js';
import { el, openDialog, txExplorerUrl } from './component-base.js';

// Heroicons' solid link, the sign for every Share control.
const LINK_PATH = 'M19.9016 4.09835C18.4372 2.63388 16.0628 2.63388 14.5984 4.09835L10.0983 8.59835C8.63388 10.0628 8.63388 12.4372 10.0983 13.9017C10.4092 14.2125 10.7598 14.4565 11.133 14.6348C11.5068 14.8134 11.665 15.2611 11.4865 15.6349C11.3079 16.0086 10.8602 16.1669 10.4865 15.9883C9.96169 15.7376 9.47063 15.3953 9.03769 14.9623C6.98744 12.9121 6.98744 9.58794 9.03769 7.53769L13.5377 3.03769C15.5879 0.987437 18.9121 0.987437 20.9623 3.03769C23.0126 5.08794 23.0126 8.41206 20.9623 10.4623L19.2053 12.2193C18.9124 12.5122 18.4376 12.5122 18.1447 12.2193C17.8518 11.9264 17.8518 11.4515 18.1447 11.1586L19.9016 9.40165C21.3661 7.93718 21.3661 5.56282 19.9016 4.09835ZM12.5135 8.36513C12.6921 7.99138 13.1398 7.83313 13.5135 8.01167C14.0383 8.26236 14.5294 8.60475 14.9623 9.03769C17.0126 11.0879 17.0126 14.4121 14.9623 16.4623L10.4623 20.9623C8.41206 23.0126 5.08794 23.0126 3.03769 20.9623C0.987437 18.9121 0.987437 15.5879 3.03769 13.5377L4.79466 11.7807C5.08755 11.4878 5.56243 11.4878 5.85532 11.7807C6.14821 12.0736 6.14821 12.5485 5.85532 12.8414L4.09835 14.5984C2.63388 16.0628 2.63388 18.4372 4.09835 19.9016C5.56282 21.3661 7.93718 21.3661 9.40165 19.9016L13.9017 15.4016C15.3661 13.9372 15.3661 11.5628 13.9017 10.0983C13.5908 9.78748 13.2402 9.54347 12.867 9.36517C12.4932 9.18662 12.335 8.73889 12.5135 8.36513Z';
export function linkIcon(size = 16) {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('width', String(size)); svg.setAttribute('height', String(size));
  svg.setAttribute('viewBox', '0 0 24 24'); svg.setAttribute('fill', 'currentColor'); svg.setAttribute('aria-hidden', 'true');
  const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
  path.setAttribute('fill-rule', 'evenodd'); path.setAttribute('clip-rule', 'evenodd'); path.setAttribute('d', LINK_PATH);
  svg.appendChild(path);
  return svg;
}

// A link-icon button named by `label` that opens a share sheet.
export function shareIconButton(label, open, size = 16) {
  const button = el('button', 'share-icon-btn');
  button.type = 'button'; button.title = 'Share'; button.setAttribute('aria-label', label);
  button.appendChild(linkIcon(size));
  button.addEventListener('click', open);
  return button;
}

export function openShareSheet({ heading, url, copyPost, project, lead, name, detail, art, postText }) {
  const modal = openDialog(heading);
  modal.dialog.classList.add('share-sheet');
  const preview = el('div', 'share-preview');
  const caption = el('div', 'share-caption');
  const projectLine = el('div', 'pay-receipt-label');
  projectLine.textContent = project;
  const title = el('div', 'pay-receipt-title');
  title.textContent = name;
  const description = el('div', 'pay-receipt-sub');
  description.textContent = detail;
  caption.appendChild(projectLine);
  if (lead) { const leadLine = el('div', 'pay-receipt-label share-lead'); leadLine.textContent = lead; caption.appendChild(leadLine); }
  caption.append(title, description);
  preview.appendChild(caption);
  if (copyPost) preview.classList.add('payment-preview');
  if (art) {
    if (copyPost) preview.append(art);
    else preview.prepend(art);
  }
  modal.panel.appendChild(preview);
  const actions = el('div', 'share-actions');
  const link = el('a', 'share-link'); link.href = url; link.textContent = url; link.hidden = true;
  function action(label, run) {
    const button = el('button', 'create-btn ghost');
    button.type = 'button';
    button.textContent = label;
    button.addEventListener('click', async () => {
      try { await run(); }
      catch (error) {
        if (error?.name !== 'AbortError') { link.hidden = false; result.textContent = 'Select the link below to copy it.'; }
      }
    });
    actions.appendChild(button);
    return button;
  }
  const result = el('div', 'pay-receipt-sub'); result.setAttribute('role', 'status');
  action(copyPost ? 'Copy post' : 'Copy link', async () => {
    await copyPlainText(copyPost ? copyPost + '\n' + url : url);
    link.hidden = true; result.textContent = copyPost ? 'Post copied.' : 'Link copied.';
  }).className = 'create-btn primary';
  const post = el('a', 'create-btn ghost');
  post.textContent = 'Post on X'; post.target = '_blank'; post.rel = 'noopener noreferrer';
  const options = el('div', 'share-actions'); options.hidden = true;
  const cast = post.cloneNode(); cast.textContent = 'Farcaster';
  const email = el('a', 'create-btn ghost'); email.textContent = 'Email';
  options.append(cast, email);
  function setName(value) {
    title.textContent = value;
    const intent = new URL('https://twitter.com/intent/tweet');
    intent.searchParams.set('text', copyPost || (postText ? postText(value) : value + ' from ' + project));
    intent.searchParams.set('url', url); post.href = intent.href;
    const composer = new URL('https://farcaster.xyz/~/compose');
    const text = intent.searchParams.get('text');
    composer.searchParams.set('text', text); composer.searchParams.set('embeds[]', url); cast.href = composer.href;
    email.href = 'mailto:?subject=' + encodeURIComponent(value) + '&body=' + encodeURIComponent(text + '\n' + url);
  }
  setName(name); actions.append(post);
  const more = action('More options', async () => {
    if (options.hidden && typeof navigator.share === 'function') {
      try { await navigator.share({ title: title.textContent, text: new URL(post.href).searchParams.get('text'), url }); return; }
      catch (error) { if (error?.name === 'AbortError') return; }
    }
    options.hidden = !options.hidden;
    more.setAttribute('aria-expanded', String(!options.hidden));
  });
  more.setAttribute('aria-expanded', 'false');
  modal.panel.append(actions, options, result, link);
  return { setName, setDetail: value => { description.textContent = value; } };
}

export function receiptItemsView(items, renderMedia) {
  if (!items.length) return document.createDocumentFragment();
  const list = el('ul', 'pay-receipt-items' + (items.length === 1 ? ' single' : ''));
  list.setAttribute('aria-label', 'Purchased items');
  if (items.length > 1) list.tabIndex = 0;
  items.forEach(item => {
    const row = el('li', 'pay-receipt-item');
    if (item.image && renderMedia) {
      const art = el('span', 'pay-receipt-art');
      renderMedia(art, { image: item.image, mediaType: 'image' }, '', 'thumb');
      row.append(art);
    }
    const caption = el('div', 'pay-receipt-name');
    caption.textContent = item.quantity > 1 ? item.name + ' × ' + item.quantity : item.name;
    row.append(caption);
    list.append(row);
  });
  return list;
}

function shareItemName({ name, quantity }) {
  name = name.replace(/^Item #(?=\d)/, 'item #');
  if (quantity > 1) return quantity + ' × ' + name;
  if (/^(?:an?|the)\s|^item #/i.test(name)) return name;
  return (/^[aeiou]/i.test(name) ? 'an ' : 'a ') + name;
}

export function paymentShareButton(chainId, hash, project, { items = [], paid = '', gift = false, renderMedia } = {}) {
  const url = /^0x[0-9a-f]{64}$/i.test(hash) && txExplorerUrl(chainId, hash);
  if (!url) return null;
  const button = el('button', 'create-btn primary');
  button.type = 'button'; button.textContent = 'Share payment';
  button.addEventListener('click', () => {
    const names = new Intl.ListFormat('en', { type: 'conjunction' }).format(items.map(shareItemName));
    const purchase = names ? (gift ? ' and sent ' + names + ' to another wallet' : ' and got ' + names) : '';
    const copyPost = project ? 'Just paid ' + project + (paid ? ' ' + paid : '') + purchase + '.' : 'My Juicebox payment was confirmed.';
    openShareSheet({ heading: 'Share payment', url, copyPost, project: 'Payment confirmed', name: project || 'Juicebox', detail: copyPost, art: receiptItemsView(items, renderMedia) });
  });
  return button;
}
