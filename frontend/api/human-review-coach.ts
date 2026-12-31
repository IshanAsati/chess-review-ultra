// Vercel Serverless Function: human review coach narration.
// Uses a strict fact packet so the LLM can never invent moves, squares or evaluations.
// Falls back to a template response (source: 'template') when no LLM is configured
// or anything fails — the client's deterministic verbalizer fills in the template.

interface FactPacket {
  playedMove?: unknown;
  classification?: unknown;
  motifs?: unknown;
  refutationPV?: unknown;
  deltaEP?: unknown;
}

const SYSTEM_PROMPT =
  'You are a concise chess coach for beginners. Use ONLY facts in the provided JSON fact packet. ' +
  'Write exactly one short English sentence explaining the move. Never mention any move, square, piece, variation, or evaluation that is not present in the packet. ' +
  'If a field is null or an array is empty, do not invent it. Do not mention hidden reasoning or that you are an AI.';

export default async function handler(
  req: { method?: string; body?: unknown },
  res: {
    setHeader: (k: string, v: string) => void;
    status: (code: number) => { json: (data: unknown) => void };
  },
): Promise<void> {
  const templateResponse = (): { text: string; source: 'template' } => ({ text: '', source: 'template' });

  try {
    if (req.method !== 'POST') {
      res.setHeader('Allow', 'POST');
      return void res.status(405).json({ error: 'Method not allowed. Use POST.' });
    }

    let parsed: unknown = req.body;
    if (typeof parsed === 'string') {
      try {
        parsed = JSON.parse(parsed);
      } catch {
        return res.status(400).json({ error: 'Missing or invalid fact packet' });
      }
    }

    const packet =
      parsed && typeof parsed === 'object' && !Array.isArray(parsed)
        ? ((parsed as { packet?: unknown }).packet as FactPacket | undefined)
        : undefined;

    if (
      !packet ||
      typeof packet !== 'object' ||
      typeof packet.playedMove !== 'string' ||
      typeof packet.classification !== 'string' ||
      !Array.isArray(packet.motifs) ||
      !Array.isArray(packet.refutationPV) ||
      typeof packet.deltaEP !== 'number' ||
      !Number.isFinite(packet.deltaEP)
    ) {
      return res.status(400).json({ error: 'Missing or invalid fact packet' });
    }

    const endpoint = process.env.LLM_ENDPOINT;
    const apiKey = process.env.LLM_API_KEY;
    if (!endpoint || !apiKey) {
      return res.status(200).json(templateResponse());
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 4500);
    let llmText = '';
    try {
      const r = await fetch(endpoint, {
        method: 'POST',
        signal: controller.signal,
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${apiKey}`,
        },
        body: JSON.stringify({
          model: process.env.LLM_MODEL ?? 'gpt-4o-mini',
          temperature: 0.2,
          messages: [
            { role: 'system', content: SYSTEM_PROMPT },
            { role: 'user', content: JSON.stringify(packet) },
          ],
        }),
      });
      if (r.ok) {
        const data = (await r.json()) as Record<string, unknown>;
        const choice =
          Array.isArray(data.choices) && data.choices.length > 0
            ? (data.choices[0] as { message?: { content?: unknown } } | undefined)
            : undefined;
        const text =
          typeof data.text === 'string'
            ? data.text
            : typeof choice?.message?.content === 'string'
              ? (choice.message.content as string)
              : '';
        llmText = text.trim();
      }
    } catch {
      // ignore — fall through to template
    } finally {
      clearTimeout(timer);
    }

    if (llmText) {
      return res.status(200).json({ text: llmText, source: 'llm' });
    }
    return res.status(200).json(templateResponse());
  } catch {
    return res.status(200).json(templateResponse());
  }
}
