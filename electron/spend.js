// Estimated API spend per connection and calendar month, for the monthly limit the user sets on an API connection.
// Cost = reported tokens × the models.dev price per million tokens. Cached input counts at the full input price, so the
// estimate errs high. A model without a known price adds nothing. Subscriptions (CLIs) and local models are not counted.
const month = (now = Date.now()) => { const d = new Date(now); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`; };

// USD for one turn ({ input, cached, output } tokens), or null when the price is unknown.
function cost(turn, price) {
  if (!turn || !price || !Number.isFinite(price.input) || !Number.isFinite(price.output)) return null;
  return (((turn.input || 0) + (turn.cached || 0)) * price.input + (turn.output || 0) * price.output) / 1e6;
}

// USD used this month by one connection.
function spent(data, id, now = Date.now()) {
  const entry = data.spend?.[id];
  return entry && entry.month === month(now) ? entry.usd : 0;
}

function record(data, id, usd, now = Date.now()) {
  if (!(usd > 0)) return;
  data.spend = data.spend || {};
  data.spend[id] = { month: month(now), usd: spent(data, id, now) + usd };
}

// The limit is a positive number of USD, or none.
const limitOf = connection => (Number(connection?.monthlyLimit) > 0 ? Number(connection.monthlyLimit) : null);
const over = (data, connection, now = Date.now()) => { const limit = limitOf(connection); return limit != null && spent(data, connection.id, now) >= limit; };

function check(data, connection, now = Date.now()) {
  if (!over(data, connection, now)) return;
  throw new Error(`${connection.name} reached its monthly spend limit ($${limitOf(connection).toFixed(2)}; about $${spent(data, connection.id, now).toFixed(2)} used this month). Raise or remove the limit in Settings → Models, or choose another model.`);
}

module.exports = { month, cost, spent, record, limitOf, over, check };
