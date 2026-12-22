// Vercel Serverless Function: CORS-safe proxy for public Lichess Study PGNs
export default async function handler(
  req: { query?: { id?: string | string[] } },
  res: {
    setHeader: (k: string, v: string) => void;
    status: (code: number) => { json: (data: unknown) => void; send: (text: string) => void };
  }
) {
  const rawId = Array.isArray(req.query?.id) ? req.query?.id[0] : req.query?.id;
  const id = (rawId || '').trim();
  if (!/^[a-zA-Z0-9]{8}$/.test(id)) {
    return res.status(400).json({ error: 'Invalid Lichess study ID (expected 8 alphanumeric characters).' });
  }
  try {
    const r = await fetch(`https://lichess.org/api/study/${id}.pgn?comments=true&variations=true&clocks=false`, {
      headers: { Accept: 'application/x-chess-pgn', 'User-Agent': 'ChessUltra/1.0' },
    });
    if (!r.ok) {
      return res.status(r.status).json({ error: `Lichess study HTTP ${r.status} (study must be public)` });
    }
    const pgn = await r.text();
    res.setHeader('Content-Type', 'application/x-chess-pgn; charset=utf-8');
    res.setHeader('Cache-Control', 'public, s-maxage=3600, stale-while-revalidate=86400');
    return res.status(200).send(pgn);
  } catch (err) {
    return res.status(502).json({ error: err instanceof Error ? err.message : 'Upstream error' });
  }
}
