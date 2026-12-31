export interface SampleGame {
  id: string;
  title: string;
  blurb: string;
  pgn: string;
  defaultColor: 'w' | 'b';
}

export const SAMPLE_GAMES: SampleGame[] = [
  {
    id: 'legals-mate',
    title: "Legal's Mate — punish the greedy queen grab",
    blurb:
      "The famous trap: White's knight grab only works if Black gets greedy. Reviewing Black, find the refutation — then watch the mate land.",
    defaultColor: 'b',
    pgn: `[Event "Legal's Mate - Queen Sacrifice"]
[Site "Built-in sample"]
[White "White (attacker)"]
[Black "Black (greedy)"]
[Result "1-0"]

1. e4 e5 2. Nf3 Nc6 3. Bc4 d6 4. Nc3 Bg4 5. Nxe5 Bxd1 6. Bxf7+ Ke7 7. Nd5# 1-0`,
  },
  {
    id: 'blackburne-shilling',
    title: 'The greedy knight trap',
    blurb:
      'A short punishment of early greed: White chases material, the queen invades, and a smothered mate ends the game.',
    defaultColor: 'w',
    pgn: `[Event "The Greedy Knight Trap"]
[Site "Built-in sample"]
[White "White (beginner)"]
[Black "Black (trapper)"]
[Result "0-1"]

1. e4 e5 2. Nf3 Nc6 3. Bc4 Nd4 4. Nxe5 Qg5 5. Nxf7 Qxg2 6. Rf1 Qxe4+ 7. Be2 Nf3# 0-1`,
  },
];
