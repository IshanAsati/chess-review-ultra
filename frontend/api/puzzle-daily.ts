// Vercel Serverless Function: CORS-safe proxy for Lichess Daily Puzzle
export default async function handler(_req: unknown, res: {
  setHeader: (k: string, v: string) => void;
  status: (code: number) => { json: (data: unknown) => void };
}) {
  try {
    const r = await fetch('https://lichess.org/api/puzzle/daily', {
      headers: { Accept: 'application/json', 'User-Agent': 'ChessUltra/1.0' },
    });
    if (!r.ok) {
      return res.status(r.status).json({ error: `Lichess daily puzzle HTTP ${r.status}` });
    }
    const data = await r.json();
    res.setHeader('Cache-Control', 'public, s-maxage=1800, stale-while-revalidate=3600');
    return res.status(200).json(data);
  } catch (err) {
    return res.status(502).json({ error: err instanceof Error ? err.message : 'Upstream error' });
  }
}
