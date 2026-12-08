// Receives the error text a customer saw on the order page, so failed orders
// can be traced in the Vercel logs. It only ever stores the message shown on
// screen and the cart size. Card numbers live in Clover's iframe and never
// reach this page, let alone this endpoint.
export default async function handler(req, res) {
  if (req.method !== 'POST') return res.status(405).end();
  let body = req.body;
  if (typeof body === 'string') {
    try { body = JSON.parse(body); } catch { body = {}; }
  }
  const text = String(body?.text || '').slice(0, 300);
  const items = Number(body?.items) || 0;
  const ua = String(req.headers['user-agent'] || '').slice(0, 120);
  console.warn('[order page] customer saw:', text, { items, ua });
  return res.status(204).end();
}
