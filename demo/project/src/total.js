'use strict';

// Amounts are handled in cents so they stay exact.
function totalCents(items) {
  return items.reduce(
    (sum, { quantity, unit_price }) =>
      sum + Math.round(unit_price * 100) * quantity,
    0,
  );
}

function formatEuros(cents) {
  return '€' + (cents / 100).toFixed(2);
}

module.exports = { totalCents, formatEuros };
