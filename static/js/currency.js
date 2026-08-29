/**
 * Platform currency & formatting helpers.
 * Currency: Tanzanian Shillings (TZS)
 */

export const CURRENCY_SYMBOL = 'TZS';

export function formatMoney(amount) {
  const value = Math.round(Number(amount) || 0);
  return `${CURRENCY_SYMBOL} ${value.toLocaleString('en-US')}`;
}
