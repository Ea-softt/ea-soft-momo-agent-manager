import { createBillingServer } from './server.mjs';

// A process manager imports this module through its own wrapper. Start explicitly
// instead of relying on process.argv[1] identifying our application file.
export const server = createBillingServer({
  publicUrl: process.env.PUBLIC_URL,
  secret: process.env.PAYSTACK_SECRET_KEY,
  databasePath: process.env.DATABASE_PATH || './data/premium.sqlite',
  price: Number(process.env.MONTHLY_PRICE_PESEWAS || 550),
  origins: (process.env.ALLOWED_ORIGINS || 'https://localhost').split(',').map(value => value.trim())
});
server.listen(Number(process.env.PORT || 8787), process.env.HOST || '127.0.0.1', () => {
  console.log('Premium billing server is listening.');
});
