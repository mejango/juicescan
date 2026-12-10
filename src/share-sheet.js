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
  if (art) preview.appendChild(art);
  preview.appendChild(caption);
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
  const cast = post.cloneNode(); cast.textContent = 'Farcaster';
  function setName(value) {
    title.textContent = value;
    const intent = new URL('https://twitter.com/intent/tweet');
    intent.searchParams.set('text', copyPost || value + ' from ' + project);
    intent.searchParams.set('url', url); post.href = intent.href;
    const composer = new URL('https://farcaster.xyz/~/compose');
    composer.searchParams.set('text', intent.searchParams.get('text')); composer.searchParams.set('embeds[]', url); cast.href = composer.href;
  }
  setName(name); actions.append(post, cast);
  if (typeof navigator.share === 'function') action('More options', () => navigator.share({ title: title.textContent, text: copyPost || title.textContent + ' from ' + project, url }));
  modal.panel.append(actions, result, link);
  return { setName };
}

export function paymentShareButton(chainId, hash, project, items = []) {
  const url = /^0x[0-9a-f]{64}$/i.test(hash) && txExplorerUrl(chainId, hash);
  if (!url) return null;
  const button = el('button', 'create-btn primary');
  button.type = 'button'; button.textContent = 'Share payment';
  button.addEventListener('click', () => {
    const bought = items.length ? ' and bought ' + items.join(', ') : '';
    const copyPost = project ? 'I supported ' + project + bought + '.' : 'My Juicebox payment was confirmed.';
    openShareSheet({ heading: 'Share payment', url, copyPost, project: 'Payment confirmed', name: project || 'Juicebox', detail: copyPost });
  });
  return button;
}
