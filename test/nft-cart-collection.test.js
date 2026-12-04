import { expect, it } from 'vitest';
import { makeNftCart } from '../src/discover.js';

it('keeps the selected collection when another storefront displays, removes, or adds the same tier ID', () => {
  const cart = makeNftCart();
  const original = { chainId: 1, hook: '0x1111111111111111111111111111111111111111' };
  cart.set(3, 2, original);
  cart.setName(3, 'Original', original);
  for (const other of [{ ...original, chainId: 10 }, { ...original, hook: '0x2222222222222222222222222222222222222222' }]) {
    expect(cart.get(3, other)).toBe(0);
    cart.setName(3, 'Other', other);
    for (const quantity of [0, 1, 2, 3]) cart.set(3, quantity, other);
    expect(cart.get(3, original)).toBe(2);
    expect(cart.matches(original)).toBe(true);
    expect(cart.name(3)).toBe('Original');
  }
  cart.clear();
  expect(cart.entries()).toEqual({});
});

it('distinguishes unresolved and absent suggestion artwork before a cart is selected', () => {
  const cart = makeNftCart();
  const shop = { chainId: 1, hook: '0x1111111111111111111111111111111111111111' };
  cart.setName(3, 'Item', shop);
  cart.setImage(3, undefined, shop);
  expect(cart.image(3, shop)).toBeUndefined();
  cart.setImage(3, '', shop);
  expect(cart.image(3, shop)).toBe('');
  cart.setImage(3, '/art.png', shop);
  cart.setImage(3, '', shop);
  expect(cart.image(3, shop)).toBe('/art.png');
  expect(cart.image(3, { ...shop, chainId: 10 })).toBeUndefined();
});
