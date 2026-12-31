import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  buildFactPacket,
  enhanceCoachText,
  serializeFactPacket,
  verbalizeFactPacket,
} from '../src/humanReview/factPacket';
import type { FactPacket } from '../src/humanReview/types';

function packet(overrides: Partial<FactPacket> = {}): FactPacket {
  return buildFactPacket({
    ply: 15,
    moveNumber: 8,
    playerElo: 1200,
    playerColor: 'w',
    phase: 'middlegame',
    playedMove: 'Qh5',
    humanBestMove: 'Nf3',
    engineBestMove: 'Bc4',
    deltaEP: 0.42,
    difficulty: 0.71,
    sharpness: 0.2,
    classification: 'blunder',
    motifs: ['hanging_piece'],
    refutationPV: ['g6', 'Qf3'],
    ...overrides,
  });
}

describe('Fact Packet', () => {
  it('is strict JSON with the required keys and finite numbers', () => {
    const p = buildFactPacket({
      ...packet(),
      deltaEP: 0.123456,
      difficulty: NaN,
      sharpness: Infinity,
      motifs: ['pin', 'pin', 'fork', 'fork'],
      refutationPV: ['a1', 'a2', 'a3', 'a4', 'a5', 'a6'],
    });
    const json = JSON.parse(serializeFactPacket(p)) as Record<string, unknown>;
    expect(json).toMatchObject({
      playerElo: 1200,
      playedMove: 'Qh5',
      humanBestMove: 'Nf3',
      engineBestMove: 'Bc4',
      deltaEP: 0.1235,
      difficulty: 0,
      sharpness: 0,
      motifs: ['pin', 'fork'],
    });
    expect(Array.isArray(json.refutationPV)).toBe(true);
    expect((json.refutationPV as string[]).length).toBe(5);
    expect(serializeFactPacket(p)).not.toContain('NaN');
    expect(serializeFactPacket(p)).not.toContain('Infinity');
  });

  it('verbalizes a blunder using only packet facts', () => {
    const text = verbalizeFactPacket(packet());
    expect(text).toContain('Qh5');
    expect(text).toContain('Nf3');
    expect(text).toContain('g6');
    expect(text).toContain('0.42');
    expect(text).toContain('left hanging');
    expect(text).not.toContain('NaN');
    // Moves that are not in the packet must never appear.
    expect(text).not.toMatch(/\be4\b|\bd4\b|\bQd8\b/);
  });

  it('verbalizes checkmate, missed mate, missed tactic, and positive moves', () => {
    const mate = verbalizeFactPacket(packet({ classification: 'good', playedMove: 'Nd5#', motifs: ['checkmate'], deltaEP: 0 }));
    expect(mate).toContain('Nd5#');
    expect(mate).toContain('checkmate');

    const missedMate = verbalizeFactPacket(
      packet({ classification: 'blunder', motifs: ['missed_mate'], playedMove: 'Qh4', engineBestMove: 'Qh7#', deltaEP: 0.05 }),
    );
    expect(missedMate).toContain('Missed forced mate');
    expect(missedMate).toContain('Qh7#');

    const missedTactic = verbalizeFactPacket(
      packet({ classification: 'missed_tactic', motifs: ['fork'], playedMove: 'Qd2', humanBestMove: 'Nc7', refutationPV: ['Nxc7'], deltaEP: 0.15 }),
    );
    expect(missedTactic).toContain('Missed tactic');
    expect(missedTactic).toContain('Nc7');
    expect(missedTactic).toContain('Nxc7');

    const brilliant = verbalizeFactPacket(
      packet({
        classification: 'brilliant',
        playedMove: 'Nxe5',
        humanBestMove: 'Nxe5',
        engineBestMove: 'Nxe5',
        deltaEP: 0.0,
        sharpness: 0.17,
        motifs: ['sacrifice', 'fork'],
        refutationPV: [],
      }),
    );
    expect(brilliant).toContain('brilliant');
    expect(brilliant).toContain('Nxe5');
    expect(brilliant).not.toContain('loses');
  });
});

describe('optional LLM enhancement hook', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('uses the LLM response when the endpoint succeeds', async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ text: 'The queen is loose after Qh5.', source: 'llm' }),
    });
    vi.stubGlobal('fetch', fetchMock);
    const p = packet();
    const result = await enhanceCoachText(p, { endpoint: '/api/coach' });
    expect(result).toEqual({ text: 'The queen is loose after Qh5.', source: 'llm' });
    const body = JSON.parse(String(fetchMock.mock.calls[0][1].body)) as { packet: FactPacket };
    expect(body.packet.playedMove).toBe('Qh5');
  });

  it('falls back to the deterministic template on network failure', async () => {
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('offline')));
    const p = packet();
    const result = await enhanceCoachText(p);
    expect(result.source).toBe('template');
    expect(result.text).toBe(verbalizeFactPacket(p));
  });
});
