import { describe, expect, it } from 'vitest';
import {
  collectEngineLines,
  parseBestMove,
  parseInfoLine,
} from '../src/humanReview/uciParser';

describe('UCI info parsing', () => {
  it('parses MultiPV lines with cp, WDL, nodes, and PV', () => {
    const parsed = parseInfoLine(
      'info depth 12 seldepth 15 multipv 2 score cp -34 wdl 280 520 200 nodes 60000 nps 400000 hashfull 12 tbhits 0 time 140 pv d2d4 d7d5 c2c4 e7e6',
    );
    expect(parsed).not.toBeNull();
    expect(parsed?.depth).toBe(12);
    expect(parsed?.multipv).toBe(2);
    expect(parsed?.nodes).toBe(60000);
    expect(parsed?.score).toEqual({ type: 'cp', value: -34, wdl: [280, 520, 200] });
    expect(parsed?.pv).toEqual(['d2d4', 'd7d5', 'c2c4', 'e7e6']);
  });

  it('parses mate scores without treating them as centipawns', () => {
    const parsed = parseInfoLine(
      'info depth 9 multipv 1 score mate -3 wdl 0 0 1000 nodes 1500 pv h7h8q e8f7',
    );
    expect(parsed?.score).toEqual({ type: 'mate', value: -3, wdl: [0, 0, 1000] });
    expect(parsed?.pv).toEqual(['h7h8q', 'e8f7']);
  });

  it('defaults multipv to 1 and ignores non-score info lines', () => {
    const parsed = parseInfoLine('info depth 1 score cp 20 nodes 24 pv e2e4');
    expect(parsed?.multipv).toBe(1);
    expect(parsed?.score?.value).toBe(20);
    expect(parseInfoLine('info string NNUE evaluation using nn-abc')).toBeNull();
    expect(parseInfoLine('info depth 5 currmove e2e4 currmovenumber 1')).toBeNull();
  });

  it('parses bestmove and handles (none)', () => {
    expect(parseBestMove('bestmove e2e4 ponder e7e5')).toBe('e2e4');
    expect(parseBestMove('bestmove (none)')).toBeNull();
    expect(parseBestMove('info depth 1')).toBeNull();
  });

  it('keeps the deepest line per multipv slot and sorts by slot', () => {
    const infos = [
      parseInfoLine('info depth 4 multipv 2 score cp 12 pv d2d4 d7d5')!,
      parseInfoLine('info depth 8 multipv 2 score cp 24 pv d2d4 d7d5 c2c4')!,
      parseInfoLine('info depth 6 multipv 1 score cp 30 pv e2e4 e7e5')!,
      parseInfoLine('info depth 2 multipv 2 score cp 99 pv a2a3')!,
    ];
    const lines = collectEngineLines(infos);
    expect(lines.map((l) => l.multipv)).toEqual([1, 2]);
    expect(lines[1].depth).toBe(8);
    expect(lines[1].uci).toBe('d2d4');
    expect(lines[1].pvUci).toEqual(['d2d4', 'd7d5', 'c2c4']);
  });
});
