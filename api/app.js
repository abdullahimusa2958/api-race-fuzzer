import express from 'express';
import { purchase } from './purchase.js';
import { transfer } from './transfer.js';

const isPositiveInt = (value) => Number.isInteger(value) && value > 0 && value <= 1_000_000;

// POST /<strategy>/purchase and POST /<strategy>/transfer
// 201 = done, 409 = refused (sold out / not enough money), 400 = bad input.
export function createApp(pool) {
  const app = express();
  app.use(express.json());

  app.post('/:strategy/purchase', async (req, res) => {
    const run = Object.hasOwn(purchase, req.params.strategy) && purchase[req.params.strategy];
    if (!run) return res.status(404).json({ error: 'unknown strategy' });
    const { productId, quantity } = req.body ?? {};
    if (!isPositiveInt(productId) || !isPositiveInt(quantity)) {
      return res.status(400).json({ error: 'productId and quantity must be positive whole numbers' });
    }
    const result = await run(pool, productId, quantity);
    res.status(result.ok ? 201 : 409).json(result);
  });

  app.post('/:strategy/transfer', async (req, res) => {
    const run = Object.hasOwn(transfer, req.params.strategy) && transfer[req.params.strategy];
    if (!run) return res.status(404).json({ error: 'unknown strategy' });
    const { from, to, amount } = req.body ?? {};
    if (![from, to, amount].every(isPositiveInt)) {
      return res.status(400).json({ error: 'from, to and amount must be positive whole numbers' });
    }
    const result = await run(pool, from, to, amount);
    res.status(result.ok ? 201 : 409).json(result);
  });

  app.use((err, req, res, next) => {
    if (res.headersSent) return next(err);
    const status = err.status ?? 500;
    if (status >= 500) console.error(err.message);
    res.status(status).json({ error: status >= 500 ? 'internal error' : err.message });
  });
  return app;
}
