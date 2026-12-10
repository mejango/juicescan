import { copyPlainText, el, openDialog, txExplorerUrl } from './component-base.js';

export function openShareSheet({ heading, url, copyPost, project, name, detail, art }) {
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
  caption.append(projectLine, title, description);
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
    intent.searchParams.set('text', copyPost || value + ' from ' + project);
    intent.searchParams.set('url', url); post.href = intent.href;
    const composer = new URL('https://farcaster.xyz/~/compose');
    const text = intent.searchParams.get('text');
    composer.searchParams.set('text', text); composer.searchParams.set('embeds[]', url); cast.href = composer.href;
    email.href = 'mailto:?subject=' + encodeURIComponent(value) + '&body=' + encodeURIComponent(text + '\n' + url);
  }
  setName(name); actions.append(post);
  const more = action('More options', async () => {
    if (options.hidden && typeof navigator.share === 'function') {
      try { await navigator.share({ title: title.textContent, text: copyPost || title.textContent + ' from ' + project, url }); return; }
      catch (error) { if (error?.name === 'AbortError') return; }
    }
    options.hidden = !options.hidden;
    more.setAttribute('aria-expanded', String(!options.hidden));
  });
  more.setAttribute('aria-expanded', 'false');
  modal.panel.append(actions, options, result, link);
  return { setName };
}

export function receiptItemsView(items, renderMedia) {
  const fragment = document.createDocumentFragment();
  if (!items.length) return fragment;
  let list = el('ul', 'pay-receipt-items' + (items.length === 1 ? ' single' : ''));
  fragment.append(list);
  items.forEach((item, index) => {
    if (index === 4) {
      const more = el('details', 'pay-receipt-more');
      const summary = el('summary');
      summary.textContent = 'Show ' + (items.length - index) + ' more';
      list = el('ul', 'pay-receipt-items');
      more.append(summary, list);
      fragment.append(more);
    }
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
  return fragment;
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
