export default async function handler(req, res) {
  if (req.method !== 'POST') {
    return res.status(405).json({ error: 'Method not allowed' });
  }

  // 1. Verifikasi token dari BorderPay
  const expectedToken = process.env.BORDERPAY_WEBHOOK_TOKEN;
  const incomingToken = req.headers['x-borderpay-token'];

  if (expectedToken && incomingToken !== expectedToken) {
    return res.status(401).json({ error: 'Invalid token' });
  }

  // 2. Teruskan payload ke Google Apps Script (otomatis ikuti redirect 302)
  const gasUrl = process.env.GAS_API_URL;
  try {
    const gasRes = await fetch(gasUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(req.body),
      redirect: 'follow'
    });

    const text = await gasRes.text();
    return res.status(200).json({ received: true, gas_response: text });
  } catch (err) {
    return res.status(500).json({ error: err.message });
  }
}
