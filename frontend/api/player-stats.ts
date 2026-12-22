// Vercel Serverless Function: CORS-safe proxy for Lichess user stats (puzzle rating + storm)
export default async function handler(
  req: { query?: { username?: string | string[] } },
  res: {
    setHeader: (k: string, v: string) => void;
    status: (code: number) => { json: (data: unknown) => void };
  }
) {
  const raw = Array.isArray(req.query?.username) ? req.query?.username[0] : req.query?.username;
  const username = (raw || '').trim();
  if (!/^[a-zA-Z0-9_-]{2,30}$/.test(username)) {
    return res.status(400).json({ error: 'Invalid Lichess username.' });
  }
  try {
    const r = await fetch(`https://lichess.org/api/user/${encodeURIComponent(username)}`, {
      headers: { Accept: 'application/json', 'User-Agent': 'ChessUltra/1.0' },
    });
    if (!r.ok) {
      return res.status(r.status).json({ error: `Lichess user HTTP ${r.status}` });
    }
    const data = await r.json();
    res.setHeader('Cache-Control', 'public, s-maxage=300, stale-while-revalidate=600');
    return res.status(200).json(data);
  } catch (err) {
    return res.status(502).json({ error: err instanceof Error ? err.message : 'Upstream error' });
  }
}
