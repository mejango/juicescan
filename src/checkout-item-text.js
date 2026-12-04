// One checkout label for ordinary and native NFT carts. Only the collection's verified tier and pricing context can add a unit price.
export function checkoutItemText(name, quantity, tier, pricing, formatUnitPrice) {
  const text = document.createElement('span');
  text.className = 'paybox-nft-text';
  const label = document.createElement('span');
  label.className = 'paybox-nft-label';
  label.textContent = name;
  text.appendChild(label);

  if (typeof tier?.price !== 'bigint' || !Number.isSafeInteger(pricing?.currency)
      || pricing.currency < 0 || pricing.currency > 0xffffffff
      || !Number.isInteger(pricing.decimals) || pricing.decimals < 0 || pricing.decimals > 77) return text;
  const price = document.createElement('span');
  price.className = 'paybox-nft-unit';
  price.textContent = formatUnitPrice(tier) + (quantity > 1 ? ' each' : '');
  text.appendChild(price);
  return text;
}
