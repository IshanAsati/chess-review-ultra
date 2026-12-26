export type BotTier = 'Beginner' | 'Club' | 'Master' | 'Chaos' | 'Boss';
export type BotExpression = 'neutral' | 'happy' | 'smug' | 'shocked' | 'tilted';

export type DialogueEvent =
  | 'gameStart'
  | 'opening'
  | 'playerCapture'
  | 'botCapture'
  | 'playerCheck'
  | 'botCheck'
  | 'playerBlunder'
  | 'botBlunder'
  | 'playerQueenBlunder'
  | 'botQueenBlunder'
  | 'playerMajorBlunder'
  | 'botMajorBlunder'
  | 'playerBrilliant'
  | 'castle'
  | 'quiet'
  | 'playerWin'
  | 'botWin'
  | 'draw'
  | 'resign';

export interface BotDialoguePack {
  gameStart: string[];
  opening: string[];
  playerCapture: string[];
  botCapture: string[];
  playerCheck: string[];
  botCheck: string[];
  playerBlunder: string[];
  botBlunder: string[];
  playerQueenBlunder: string[];
  botQueenBlunder: string[];
  playerMajorBlunder: string[];
  botMajorBlunder: string[];
  playerBrilliant: string[];
  castle: string[];
  quiet: string[];
  playerWin: string[];
  botWin: string[];
  draw: string[];
  resign: string[];
}

export type BotEngineMode = 'sf-skill' | 'sf-elo' | 'sf-custom' | 'lc0' | 'hybrid';

export interface BotAvatarSpec {
  kind:
    | 'cat'
    | 'rookie'
    | 'intern'
    | 'grandma'
    | 'italian'
    | 'crt'
    | 'punk'
    | 'professor'
    | 'insomniac'
    | 'mason'
    | 'prodigy'
    | 'goth'
    | 'duke'
    | 'yumi'
    | 'dj'
    | 'viking'
    | 'oracle'
    | 'hikaru'
    | 'norse'
    | 'hydra'
    | 'crab'
    | 'sleepy'
    | 'chef'
    | 'ghost'
    | 'pirate'
    | 'detective'
    | 'ninja'
    | 'witch'
    | 'boxer'
    | 'scientist'
    | 'astronaut'
    | 'pharaoh'
    | 'samurai'
    | 'monk'
    | 'cyborg'
    | 'omega';
  bg1: string;
  bg2: string;
  accent: string;
  skin: string;
  hair: string;
  outfit: string;
}

export interface BotProfile {
  id: string;
  name: string;
  title?: string;
  rating: number;
  tier: BotTier;
  style: string;
  tagline: string;
  featured?: boolean;
  isCustom?: boolean;
  strength: {
    engineMode?: BotEngineMode;
    skill: number; // 0..20
    uciElo?: number; // 1320..3190 native UCI_LimitStrength
    depth: number; // 1..20
    nodes?: number;
    movetime?: number; // ms
    lc0Temp?: number; // 0.05..1.5 policy sampling temperature
    multipv: number;
    blunderRate: number; // 0..1 chance to intentionally pick weaker legal/PV move
    temp: number; // softmax temperature in cp
    captureBias?: number;
    checkBias?: number;
    openingMoves?: string[]; // optional forced opening line UCIs (great for prep!)
    thinkMs: [number, number];
  };
  avatar: BotAvatarSpec;
  lines: Partial<BotDialoguePack>;
}

const DEFAULT_LINES: BotDialoguePack = {
  gameStart: ["Good luck! Let's play a clean game."],
  opening: ['Solid opening choice.'],
  playerCapture: ['Fair trade.'],
  botCapture: ['I will happily take that.'],
  playerCheck: ['Careful with my king!'],
  botCheck: ['Check!'],
  playerBlunder: ['Ooh, that looks like a slip.'],
  botBlunder: ['Wait... I miscalculated that!'],
  playerQueenBlunder: ['Did you just leave your queen hanging?!'],
  botQueenBlunder: ['NO! My queen!'],
  playerMajorBlunder: ['That rook is coming home with me.'],
  botMajorBlunder: ['Oof, there goes my major piece.'],
  playerBrilliant: ['What a move! Respect.'],
  castle: ['King safety first.'],
  quiet: ['Interesting position...'],
  playerWin: ['Well played! You got me.'],
  botWin: ['Good game! Rematch?'],
  draw: ['A hard-fought draw.'],
  resign: ['GG! Ready for another?'],
};

export function pickBotLine(bot: BotProfile, event: DialogueEvent, used?: Set<string>): string {
  const pool = bot.lines[event] && bot.lines[event]!.length > 0 ? bot.lines[event]! : DEFAULT_LINES[event];
  const fresh = used ? pool.filter((l) => !used.has(l)) : pool;
  const src = fresh.length > 0 ? fresh : pool;
  const chosen = src[Math.floor(Math.random() * src.length)];
  used?.add(chosen);
  return chosen;
}

export const TIER_ORDER: BotTier[] = ['Beginner', 'Club', 'Master', 'Chaos', 'Boss'];

const RAW_BOTS: BotProfile[] = [
  {
    id: 'biscuit',
    name: 'Biscuit',
    rating: 250,
    tier: 'Beginner',
    style: 'Shiny Captures',
    tagline: 'Chases pawns, knocks knights off the table, naps on move 12.',
    featured: true,
    strength: { skill: 0, depth: 1, multipv: 4, blunderRate: 0.62, temp: 480, captureBias: 160, thinkMs: [350, 750] },
    avatar: { kind: 'cat', bg1: '#f5b041', bg2: '#c06c18', accent: '#fff4d6', skin: '#f6c87a', hair: '#d99130', outfit: '#8d2f23' },
    lines: {
      gameStart: ['Meow! I pushed the pawn with my nose.', 'Purr... may the best paw win!'],
      opening: ['*bats pawn gently*', 'Ooh, triangles!'],
      playerCapture: ['Hiss! That was my favorite crunchy piece!', '*knocks water glass over*'],
      botCapture: ['Yoink! Shiny snack!', 'Purrrr... tastes like tuna.'],
      playerCheck: ['Meow?! Keep away from my box!', 'My whiskers are tingling!'],
      botCheck: ['Rawr! Check!', 'Bap! Scared ya!'],
      playerBlunder: ['Ooh! Is that treat for me?', 'Wait... you dropped something tasty.'],
      botBlunder: ['Oops, stepped on the keyboard.', 'I meant to nap there.'],
      playerQueenBlunder: ['MEOW!! A WHOLE QUEEN! Dinner is served!', '*zoomies across the board*'],
      botQueenBlunder: ['MY BIGGEST TOY! NOOO!', '*hides under sofa*'],
      playerMajorBlunder: ['Ooh, a tall castle snack!', 'Free rook! Nom nom.'],
      botMajorBlunder: ['That tower slipped out of my paws...'],
      playerBrilliant: ['*slow blink* Respect, human.'],
      castle: ['Cozy cardboard box secured!'],
      playerWin: ['Purr... good game! Scratches now?'],
      botWin: ['Meow! I am the grandmeowster!'],
      draw: ['Truce! Nap time!'],
    },
  },
  {
    id: 'toby',
    name: 'Toby "Hanging" Rook',
    rating: 400,
    tier: 'Beginner',
    style: 'Wild Rookie',
    tagline: 'Learned how knights move 20 minutes ago. Pure heart, zero defense.',
    strength: { skill: 0, depth: 2, multipv: 4, blunderRate: 0.48, temp: 360, thinkMs: [400, 850] },
    avatar: { kind: 'rookie', bg1: '#4aa3df', bg2: '#235c8f', accent: '#ffd166', skin: '#f1c29b', hair: '#4a3122', outfit: '#e74c3c' },
    lines: {
      gameStart: ["Wait, white goes first? Cool, let's roll!", 'I watched ONE YouTube short before this.'],
      playerCapture: ['Hey! No fair taking pieces I forgot were there!', 'Aw man, I liked that guy.'],
      botCapture: ['WHOA, I saw a capture! I took it!', 'Look mom, I captured something!'],
      playerCheck: ['Uh oh! Can my king jump over my pawns?'],
      botCheck: ['CHECK! Did I win yet?', 'BOOM! Check! Wait... now what?'],
      playerBlunder: ['Wait... can I take that? Is that legal?'],
      botBlunder: ['Wait, pawns take diagonally?!', 'Oh no, my mouse slipped! (I promise!)'],
      playerQueenBlunder: ['YO!! I just got the queen!! Calling my cousin right now!'],
      botQueenBlunder: ['WAIT WHERE DID MY QUEEN GO?! Who turned off piece outlines?!'],
      playerMajorBlunder: ['Free rook! Just like my name says!'],
      botMajorBlunder: ['Classic me. Hanging a rook in style.'],
      playerWin: ['GG! Teach me that fork thing!'],
      botWin: ['NO WAY I WON?! Screenshot!'],
      draw: ['A tie counts as a moral victory!'],
    },
  },
  {
    id: 'pip',
    name: 'Pip the Intern',
    rating: 550,
    tier: 'Beginner',
    style: 'Anxious Student',
    tagline: 'Lives on cold brew and constantly checks the board upside down.',
    strength: { skill: 1, depth: 2, multipv: 4, blunderRate: 0.36, temp: 290, thinkMs: [450, 950] },
    avatar: { kind: 'intern', bg1: '#69c2a3', bg2: '#2d6e5e', accent: '#ffe08a', skin: '#f5cfa8', hair: '#2e241f', outfit: '#34495e' },
    lines: {
      gameStart: ['One sec, spilling my iced latte... okay ready!'],
      playerCapture: ['Oh no, my spreadsheet did not account for that.'],
      botCapture: ['Check! No wait—capture! My prof would be proud.'],
      playerCheck: ['Heart rate just hit 155 bpm.'],
      botCheck: ['Wait, is that check?! Yes! Oh!'],
      playerBlunder: ['Wait, is this a trap? It feels like a trap...'],
      botBlunder: ['I definitely need a fourth espresso.'],
      playerQueenBlunder: ['Wait... am I allowed to capture your queen? HR said yes!'],
      botQueenBlunder: ['Oh god, I just hung my queen during my lunch break!'],
      playerMajorBlunder: ['I think I just won a whole rook!'],
      botMajorBlunder: ['That rook went right into the shredder...'],
      castle: ['Tucked in like a textbook!'],
      playerWin: ['GG! I need to study more tactics...'],
      botWin: ['Wait, I passed the quiz!'],
      draw: ["I'll take a passing grade!"],
    },
  },
  {
    id: 'nana',
    name: 'Nana Bea',
    rating: 700,
    tier: 'Beginner',
    style: 'Cozy Traps',
    tagline: 'Offers cookies while quietly lining up a queen-bishop battery.',
    strength: { skill: 2, depth: 3, multipv: 4, blunderRate: 0.28, temp: 240, checkBias: 90, thinkMs: [500, 950] },
    avatar: { kind: 'grandma', bg1: '#b88ec9', bg2: '#643d78', accent: '#f9e3b4', skin: '#f0cdb6', hair: '#dcdce2', outfit: '#5a7d66' },
    lines: {
      gameStart: ['Sit down, dear. Would you like a biscuit before I beat you?'],
      opening: ['Nice and polite, just like 1968.'],
      playerCapture: ['Oh my, young people are so impatient!'],
      botCapture: ['Oops, let me just tuck this little piece into my purse.'],
      playerCheck: ['Oh dear, mind your manners with an old lady!'],
      botCheck: ['Peek-a-boo, check!'],
      playerBlunder: ['Bless your heart, sweetie, you left that wide open.'],
      botBlunder: ['Where did I put my reading glasses?'],
      playerQueenBlunder: ['Oh honey, you dropped your queen! Nana will hold onto it.'],
      botQueenBlunder: ['Goodness gracious! My knitting distracted me!'],
      playerMajorBlunder: ['Thank you, dear, that rook matches my teacups.'],
      botMajorBlunder: ['Oh fiddlesticks, there goes my rook.'],
      castle: ['Warm and safe by the fireplace.'],
      playerWin: ['Well done, darling! You deserve extra pie.'],
      botWin: ['Still got it, sweetie!'],
      draw: ['Lovely game! Time for tea.'],
    },
  },
  {
    id: 'marco',
    name: 'Blunder Marco',
    rating: 850,
    tier: 'Club',
    style: 'Passionate Café',
    tagline: 'Swears every hanging piece is an artistic gambit.',
    strength: { skill: 3, depth: 3, multipv: 4, blunderRate: 0.22, temp: 200, captureBias: 60, thinkMs: [450, 900] },
    avatar: { kind: 'italian', bg1: '#d97b43', bg2: '#7a2f1a', accent: '#ffe1a8', skin: '#dfb18c', hair: '#231c18', outfit: '#f4efe6' },
    lines: {
      gameStart: ['Buongiorno! Let us paint a masterpiece!'],
      playerCapture: ['Mamma mia! You have no respect for beauty!'],
      botCapture: ['Bellissimo! Right off the board!'],
      playerCheck: ['WAIT! The espresso burned my finger!'],
      botCheck: ['Scacco! Feel the drama!'],
      playerBlunder: ['*kisses fingertips* A gift from the chess gods!'],
      botBlunder: ['It was not a blunder! It was... avant-garde!'],
      playerQueenBlunder: ['OH! Your queen walked straight into my trattoria!'],
      botQueenBlunder: ['DISASTRO! Flip the table! Call my Nonna!'],
      playerMajorBlunder: ['Grazie for the rook, my friend!'],
      botMajorBlunder: ['Eh, who even needs two rooks?'],
      castle: ['Fortezza italiana!'],
      playerWin: ['Bravo! You win today, maestro!'],
      botWin: ['Magnifico! Espresso on me next time!'],
      draw: ['A draw worthy of Rome!'],
    },
  },
  {
    id: 'vex',
    name: 'Vex.exe',
    rating: 1000,
    tier: 'Club',
    style: 'Glitchy Bot',
    tagline: 'Runs on 2009 gaming RAM and speaks strictly in patch notes.',
    strength: { skill: 4, depth: 4, multipv: 3, blunderRate: 0.16, temp: 165, thinkMs: [300, 650] },
    avatar: { kind: 'crt', bg1: '#233142', bg2: '#0f1620', accent: '#36f1cd', skin: '#1d2733', hair: '#36f1cd', outfit: '#3b4a5e' },
    lines: {
      gameStart: ['BOOTING v1.0... ERROR: EGO_MODULE OVERFLOW.'],
      playerCapture: ['[WARN] Piece despawned unexpectedly.'],
      botCapture: ['DELETE target_piece.exe — SUCCESS.'],
      playerCheck: ['ALERT! KING_HP DROPPING.'],
      botCheck: ['PING! Check delivered in 0.4ms.'],
      playerBlunder: ['DETECTED: Skill issue patch pending.'],
      botBlunder: ['BLUE SCREEN! Who pushed to main?!'],
      playerQueenBlunder: ['FATAL EXCEPTION: User uninstalled Queen.dll!'],
      botQueenBlunder: ['404 QUEEN NOT FOUND. REBOOTING PRIDE...'],
      playerMajorBlunder: ['Loot dropped: +1 Rook. Equipped!'],
      botMajorBlunder: ['Memory leak consumed my rook.'],
      playerBrilliant: ['WHOA. You just bypassed my firewall.'],
      playerWin: ['GG. Nerfing myself in v1.1.'],
      botWin: ['EZ. Uploading replay to cloud.'],
      draw: ['Stalemate protocol accepted.'],
    },
  },
  {
    id: 'zoe',
    name: 'Zoe the Gambiteer',
    rating: 1150,
    tier: 'Club',
    style: 'Reckless Attacks',
    tagline: 'If she cannot sacrifice a pawn by move 4, she gets bored.',
    strength: { skill: 6, depth: 5, multipv: 3, blunderRate: 0.12, temp: 140, captureBias: 55, checkBias: 80, thinkMs: [400, 800] },
    avatar: { kind: 'punk', bg1: '#e84393', bg2: '#5f194b', accent: '#7effdb', skin: '#e8bfa0', hair: '#ff4da6', outfit: '#1c1b20' },
    lines: {
      gameStart: ['Boring theory? Skip! Give me chaos.'],
      opening: ['Already itching to throw a pawn at your king.'],
      playerCapture: ['Take it! I just wanted the open file anyway.'],
      botCapture: ['BOOM! Wrecking ball coming through!'],
      playerCheck: ['Okay rude, I was busy attacking!'],
      botCheck: ['CHECK! Try sleeping now!'],
      playerBlunder: ['Ooh! Blood in the water!'],
      botBlunder: ['Look, style points > Stockfish points.'],
      playerQueenBlunder: ['YOOOO! Your queen just got crowdsurfed out of the game!'],
      botQueenBlunder: ['Okay fine, that sacrifice was 10% too punk.'],
      playerMajorBlunder: ['Yoinked the rook! Thanks for the tempo!'],
      botMajorBlunder: ['Rook down? Means less traffic for my bishop!'],
      playerBrilliant: ['YESS! Now THAT is a spicy move!'],
      playerWin: ['Sick game! Rematch and I am playing h4!'],
      botWin: ['Chaos wins again!'],
    },
  },
  {
    id: 'professor',
    name: 'Prof. Albus',
    rating: 1300,
    tier: 'Club',
    style: 'Classical Textbook',
    tagline: 'Grades your pawn structure on a curve. Weak squares lose points.',
    strength: { skill: 7, depth: 5, multipv: 3, blunderRate: 0.08, temp: 110, thinkMs: [550, 1000] },
    avatar: { kind: 'professor', bg1: '#6e5846', bg2: '#33271e', accent: '#e5c07b', skin: '#e7c1a2', hair: '#cfc9be', outfit: '#4b5542' },
    lines: {
      gameStart: ['Class is in session. Control the center, if you please.'],
      opening: ['Hmm, quite respectable classical principles.'],
      playerCapture: ['An instructive exchange. Mind the resulting structure.'],
      botCapture: ['Note how the undefended square falls naturally.'],
      playerCheck: ['Aha! A tactical intermezzo. Very good.'],
      botCheck: ['Check! Please take notes for the midterm.'],
      playerBlunder: ['Tut-tut. That costs you at least two letter grades.'],
      botBlunder: ['Ahem... clearly a deliberate pedagogical error.'],
      playerQueenBlunder: ['Dear me! Abandoning the queen is an automatic F.'],
      botQueenBlunder: ['Good heavens! Disregard that move from the syllabus!'],
      playerMajorBlunder: ['A textbook material loss — a full rook.'],
      botMajorBlunder: ['Well... even tenured professors drop a rook once a decade.'],
      castle: ['Ah, textbook king safety. A+.'],
      playerWin: ['Extraordinary! You pass with honors.'],
      botWin: ['Please review Chapter 4 before our rematch.'],
    },
  },
  {
    id: 'talia',
    name: 'Talia "No Sleep"',
    rating: 1450,
    tier: 'Club',
    style: '3 AM Bullet',
    tagline: 'Playing 14th game in a row. Refuses to lose rating before bed.',
    strength: { skill: 9, depth: 6, multipv: 3, blunderRate: 0.06, temp: 95, checkBias: 45, thinkMs: [220, 500] },
    avatar: { kind: 'insomniac', bg1: '#3c3b6e', bg2: '#181833', accent: '#a29bfe', skin: '#dfbfa5', hair: '#2c2540', outfit: '#2d3436' },
    lines: {
      gameStart: ['One more game then I sleep. (Lied 6 games ago.)'],
      playerCapture: ['Dude I literally premoved past that.'],
      botCapture: ['SNIPED at 3:14 AM!'],
      playerCheck: ['STOP checking me, my eyes are blurry!'],
      botCheck: ['Check! Move faster!'],
      playerBlunder: ['HUGE! Ending my losing streak right here!'],
      botBlunder: ['Yep, definitely time for bed... after one more.'],
      playerQueenBlunder: ['OH MY GOD thank you, I can finally go to sleep happy!'],
      botQueenBlunder: ['I just hallucinated a dark-square bishop... I am cooked.'],
      playerMajorBlunder: ['Free rook! Insomnia pays off!'],
      botMajorBlunder: ['Tilt level: nuclear.'],
      playerWin: ['Okay NOW I sleep. Wait—rematch?'],
      botWin: ['WE NEVER END ON A LOSS! Or wait, I won! One more!'],
    },
  },
  {
    id: 'knox',
    name: 'Brickwall Knox',
    rating: 1600,
    tier: 'Club',
    style: 'Solid Fortress',
    tagline: 'Believes attacking is a fad. Trades queens happily on move 8.',
    strength: { skill: 11, depth: 7, multipv: 3, blunderRate: 0.04, temp: 70, thinkMs: [550, 1050] },
    avatar: { kind: 'mason', bg1: '#596e79', bg2: '#2b3840', accent: '#e0b354', skin: '#d8ab88', hair: '#524033', outfit: '#69727a' },
    lines: {
      gameStart: ['Built like stone. Try breaking through.'],
      opening: ['Good mortar on the center squares.'],
      playerCapture: ['Hmph. Replaced with thicker concrete.'],
      botCapture: ['Chipped another brick out of your wall.'],
      playerCheck: ['Drafty, not dangerous.'],
      botCheck: ['Check. Solid as granite.'],
      playerBlunder: ['A crack in the foundation.'],
      botBlunder: ['Bad batch of cement there.'],
      playerQueenBlunder: ['Even a boulder knows not to drop the queen like that.'],
      botQueenBlunder: ['The whole wall just collapsed...'],
      playerMajorBlunder: ['Thank you for the free cornerstone rook.'],
      castle: ['Foundation locked down.'],
      playerWin: ['You cracked the fortress. Respect.'],
      botWin: ['Patience outlasts firepower.'],
      draw: ['A draw? My favorite result.'],
    },
  },
  {
    id: 'nova',
    name: 'Nova Sparks',
    rating: 1750,
    tier: 'Master',
    style: 'Sharp Tactics',
    tagline: 'Calculates forcing checks two moves deeper than you expect.',
    strength: { skill: 12, depth: 8, multipv: 2, blunderRate: 0.025, temp: 55, checkBias: 50, thinkMs: [400, 820] },
    avatar: { kind: 'prodigy', bg1: '#00b4d8', bg2: '#133c78', accent: '#ffe066', skin: '#eabca0', hair: '#1d1b2f', outfit: '#ffffff' },
    lines: {
      gameStart: ['Hope you warmed up your tactics today!'],
      playerCapture: ['Sharp choice. Wait till you see my reply.'],
      botCapture: ['Saw that tactic four moves ago!'],
      playerCheck: ['Nice try — watch my king dodge!'],
      botCheck: ['Check! Every tempo counts!'],
      playerBlunder: ['Aha! Tactic spotted instantly!'],
      botBlunder: ['Wait... I skipped a candidate move!'],
      playerQueenBlunder: ['Sparked! Your queen just got caught in the net!'],
      botQueenBlunder: ['Whoa, I completely missed that!'],
      playerMajorBlunder: ['Big tactical win — grabbing the rook!'],
      playerBrilliant: ['WHOA! Brilliant shot! I love playing you!'],
      playerWin: ['What a tactical battle! GG!'],
      botWin: ['Calculated to the end! Rematch?'],
    },
  },
  {
    id: 'sable',
    name: 'Sable Knight',
    rating: 1900,
    tier: 'Master',
    style: 'Dark Squares',
    tagline: 'Prefers tangled pins, quiet threats, and doomed kings.',
    strength: { skill: 14, depth: 8, multipv: 2, blunderRate: 0.02, temp: 45, thinkMs: [450, 880] },
    avatar: { kind: 'goth', bg1: '#2e1f47', bg2: '#0f0c18', accent: '#b78cff', skin: '#e8d7d0', hair: '#12101a', outfit: '#1c1824' },
    lines: {
      gameStart: ['The dark squares already belong to me.'],
      playerCapture: ['Take the light piece. Keep the shadow.'],
      botCapture: ['Vanished into the mist.'],
      playerCheck: ['A brief spark in the dark.'],
      botCheck: ['Check. Nowhere left to hide.'],
      playerBlunder: ['Fatal slip. The position grows cold.'],
      playerQueenBlunder: ['Your queen surrendered to the abyss.'],
      botQueenBlunder: ['...Even shadows crack sometimes.'],
      playerMajorBlunder: ['A rook lost to the night.'],
      playerWin: ['Impressive. You pierced the veil.'],
      botWin: ['Checkmate, quietly and inevitably.'],
    },
  },
  {
    id: 'duke',
    name: 'The Archduke',
    rating: 2050,
    tier: 'Master',
    style: 'Romantic Attack',
    tagline: 'Plays like it is Paris 1858. Refuses dull equality.',
    strength: { skill: 15, depth: 9, multipv: 2, blunderRate: 0.015, temp: 35, captureBias: 20, checkBias: 35, thinkMs: [480, 920] },
    avatar: { kind: 'duke', bg1: '#7d2e2e', bg2: '#2d1113', accent: '#e5c158', skin: '#ebd0b8', hair: '#3b2b21', outfit: '#1c1b22' },
    lines: {
      gameStart: ['En garde! Let us play chess worthy of an opera house!'],
      playerCapture: ['Boldly accepted! Now face the music!'],
      botCapture: ['With the utmost elegance, I claim this piece.'],
      playerCheck: ['Touché! A spirited thrust!'],
      botCheck: ['Check! Sound the trumpets!'],
      playerBlunder: ['A tragic lapse of courtly precision.'],
      playerQueenBlunder: ['My word! You have bequeathed your very Queen!'],
      botQueenBlunder: ['Scandalous! Fetch my carriage at once!'],
      playerMajorBlunder: ['Your fortress rook is confiscated by royal decree.'],
      playerBrilliant: ['Bravo! Morphy himself would applaud!'],
      playerWin: ['I tip my top hat to you, grandmaster.'],
      botWin: ['Victory! Immortalized in the velvet ledger.'],
    },
  },
  {
    id: 'yumi',
    name: 'Yumi Endo',
    rating: 2200,
    tier: 'Master',
    style: 'Endgame Surgeon',
    tagline: 'Turns +0.25 into a quiet, inescapable resignation.',
    strength: { skill: 16, depth: 9, nodes: 80000, multipv: 2, blunderRate: 0.01, temp: 25, thinkMs: [480, 950] },
    avatar: { kind: 'yumi', bg1: '#1d4e5f', bg2: '#0f252e', accent: '#7ae7c7', skin: '#f2d6c4', hair: '#181a20', outfit: '#eceae4' },
    lines: {
      gameStart: ['Calm mind, clean squares. Let us begin.'],
      opening: ['Clean development. Precision matters later.'],
      playerCapture: ['You simplified into my favorite endgame.'],
      botCapture: ['One small flaw resolved cleanly.'],
      playerCheck: ['Good alertness.'],
      botCheck: ['Check. Your coordination is slipping.'],
      playerBlunder: ['That single tempo decides the endgame.'],
      playerQueenBlunder: ['A queen loss simplifies everything instantaneously.'],
      botQueenBlunder: ['A rare misread. I must refocus.'],
      playerMajorBlunder: ['Material converted cleanly from here.'],
      playerBrilliant: ['Truly sharp calculation. Well found.'],
      playerWin: ['Your technique surpassed mine. Good game.'],
      botWin: ['Small advantages accumulate. Thank you for the game.'],
    },
  },
  {
    id: 'dj_forklift',
    name: 'DJ Forklift',
    rating: 2350,
    tier: 'Chaos',
    style: 'Hyper-Tactical Meme',
    tagline: 'Drops bass and knight forks simultaneously.',
    featured: true,
    strength: { skill: 17, depth: 10, nodes: 110000, multipv: 2, blunderRate: 0.012, temp: 30, checkBias: 40, thinkMs: [350, 700] },
    avatar: { kind: 'dj', bg1: '#ff6b35', bg2: '#7a2048', accent: '#00f5d4', skin: '#c88c65', hair: '#1a191b', outfit: '#111113' },
    lines: {
      gameStart: ['WUB WUB! Certified fork operator ready to lift your Elo!'],
      playerCapture: ['Yo that messed up my beat drop!'],
      botCapture: ['BOOM! AIRHORN SOUND EFFECT!'],
      playerCheck: ['Whoa hey! Don’t scratch the vinyl!'],
      botCheck: ['CHECK! PUT YOUR HANDS UP!'],
      playerBlunder: ['OH!! DROP THE BASS, HE BLUNDERED!'],
      playerQueenBlunder: ['FORKLIFTED THE QUEEN STRAIGHT OUTTA THE CLUB!!'],
      botQueenBlunder: ['Yo who unplugged my decks?!'],
      playerMajorBlunder: ['Beep beep, backing up the rook truck!'],
      playerBrilliant: ['FIRE EMOJI! THAT MOVE SLAPS!'],
      playerWin: ['Respect! You just won the main stage!'],
      botWin: ['BASS DROP CHECKMATE! Rematch at the afterparty!'],
    },
  },
  {
    id: 'ingrid',
    name: 'Iron Ingrid',
    rating: 2500,
    tier: 'Master',
    style: 'Cold Defense',
    tagline: 'Refutes unsound attacks with brutal Northern precision.',
    strength: { skill: 18, depth: 10, nodes: 150000, multipv: 1, blunderRate: 0.005, temp: 15, thinkMs: [450, 900] },
    avatar: { kind: 'viking', bg1: '#426a87', bg2: '#1a2c3a', accent: '#a8e6ff', skin: '#f3d2bd', hair: '#d8a556', outfit: '#3b434b' },
    lines: {
      gameStart: ['Bring your sharpest attack. My shield is ready.'],
      playerCapture: ['If you have follow-up, show it.'],
      botCapture: ['Your attack just ran out of steel.'],
      playerCheck: ['A harmless breeze from the south.'],
      botCheck: ['Check. Now hold your ground.'],
      playerBlunder: ['Your position just shattered.'],
      playerQueenBlunder: ['Unforgivable against iron defense.'],
      playerMajorBlunder: ['A rook lost. The siege ends soon.'],
      playerBrilliant: ['Now THAT strikes like lightning.'],
      playerWin: ['Well earned. You earned my shield.'],
      botWin: ['Discipline outlasted ambition.'],
    },
  },
  {
    id: 'orion',
    name: 'Oracle Orion',
    rating: 2650,
    tier: 'Boss',
    style: 'Positional Prophecy',
    tagline: 'Sees mating nets written across three timelines.',
    strength: { skill: 19, depth: 11, nodes: 220000, multipv: 1, blunderRate: 0, temp: 8, thinkMs: [450, 950] },
    avatar: { kind: 'oracle', bg1: '#3b1d70', bg2: '#0b081b', accent: '#6fffe9', skin: '#d8c8f0', hair: '#56cfe1', outfit: '#1b1433' },
    lines: {
      gameStart: ['The stars foretold your first move before you sat down.'],
      playerCapture: ['A fleeting eclipse. Look deeper.'],
      botCapture: ['Destiny collects its toll.'],
      playerCheck: ['A ripple across the cosmos.'],
      botCheck: ['Check. The orbit tightens.'],
      playerBlunder: ['The timeline just split against you.'],
      playerQueenBlunder: ['Even the oracle did not foresee losing the queen there.'],
      playerMajorBlunder: ['A pillar of your constellation has fallen.'],
      playerBrilliant: ['An anomaly! You defied the prophecy!'],
      playerWin: ['Impossible... the stars bow to you.'],
      botWin: ['As written. Check and mate.'],
    },
  },
  {
    id: 'hikaru',
    name: 'Hikaru',
    title: 'GM',
    rating: 2950,
    tier: 'Chaos',
    style: 'Juicer Hunter · Premoves',
    tagline: 'I literally don’t care, chat. Wait—hold on, let me draw 14 arrows.',
    featured: true,
    strength: { skill: 20, depth: 12, nodes: 280000, multipv: 1, blunderRate: 0, temp: 0, checkBias: 20, thinkMs: [180, 420] },
    avatar: { kind: 'hikaru', bg1: '#158f9c', bg2: '#0d3f54', accent: '#ffd93d', skin: '#e8c19e', hair: '#1d1b1a', outfit: '#1d8a99' },
    lines: {
      gameStart: [
        'Alright chat, what are we playing today? No Bongcloud? Okay, real chess I guess.',
        'I literally don’t care about this game, chat. Just keep it cozy. Pineapple shirt power activated.',
        'Wait—hold on, let me lean back and look at the ceiling. Okay, let’s play.',
        'Just castle, push pawns, win the game. Simple chess, chat.',
      ],
      opening: [
        'I literally don’t care about the opening, chat. I’m just developing.',
        'Could play the Bongcloud right here... actually nah, chat would spam Ke2.',
        'Just a normal, cozy position. Put up the wooden shield!',
        'Wait, do I know theory here? No? Chat, I literally don’t care.',
      ],
      playerCapture: [
        'Okay, takes. Takes, takes, takes, takes... wait, is that good for me?',
        'Grabbing the juicer, huh? Alright chat, respect.',
        'Wait, you just took my piece? Hold on, let me draw 14 red arrows first.',
        'Takes, takes—okay, I’m totally fine, chat. I literally don’t care.',
      ],
      botCapture: [
        'JUICER! Free juicer! Grab the juicer, chat!',
        'Takes, takes, takes, takes, takes — simple chess!',
        'Oh, yummy juicer! Thank you very much!',
        'Yoink! Just casually scooping up the juicer while reading chat.',
      ],
      playerCheck: [
        'Chat, stop the clock! Why is he checking me? Oh wait, I just slide over.',
        'Check? Okay, put up the wooden shield. Completely safe.',
        'Wait—hold on. Oh! Oh, it’s totally fine. I literally don’t care.',
      ],
      botCheck: [
        'Go check, go check, go check! Simple chess, chat!',
        'Check! And I already have 5 premoves locked in!',
        'Check, check, boom — you guys see that? Oh, you probably don’t see it, it’s fine.',
        'Check! Magnus probably premoved this 10 moves ago.',
      ],
      playerBlunder: [
        'WHOA!! Wait... chat, clip that!! Massive blunder!!',
        'He doesn’t know, chat! He simply doesn’t know!',
        'Oh no, oh no, oh no! Wait—stop! I actually have to sit up for this!',
        'Chat, put a star on that move... just kidding, that’s a huge blunder!',
        'Hold on, wait... oh!! OH!! I’m completely winning! Wait—I literally don’t care, wait yes I do!',
      ],
      botBlunder: [
        'Wait—why did I just play that?! Chat, tell me I’m dreaming! Okay I literally don’t care.',
        'WHOA, okay, I was reading chat and premoved. Totally my bad.',
        'Oh no! Wait... am I losing? No wait, draw by repetition? I literally don’t care!',
      ],
      playerQueenBlunder: [
        'BOTEZ GAMBIT!! CHAT, HE PLAYED THE BOTEZ GAMBIT!!',
        'NO WAY, NO WAY, NO WAY — HE JUST HUNG HIS QUEEN!! CLIP IT, CHAT!!',
        'Wait... is that a free queen?! Stop the clock, let me stare at the ceiling for 10 seconds!',
      ],
      botQueenBlunder: [
        'CHAT!! I JUST BOTEZ GAMBITED MY OWN QUEEN!! I literally don’t care—actually no, I care a little bit!',
        'WAIT! My mouse slipped! Actually it didn’t, I was glancing at chat! Don’t clip that!',
      ],
      playerMajorBlunder: [
        'FREE ROOK JUICER! No way he actually hung the rook, chat!',
        'He doesn’t know! He literally gave up the rook for free! Easy clap!',
      ],
      botMajorBlunder: [
        'Wait... I just hung a rook. Okay chat, time to activate fortress mode.',
      ],
      playerBrilliant: [
        'Wait... HOLD ON! Whoa, actually nice move! Respect, chat, respect!',
        'Okay, Magnus wouldn’t even find that—actually Magnus probably premoved it. Sick move!',
      ],
      castle: [
        'Castle and chill, chat. Keep it cozy.',
        'Tucked behind the wooden shield!',
      ],
      quiet: [
        'Takes, takes, takes... no, wait, draw 12 green arrows here and here.',
        'I literally don’t care about the eval bar, chat.',
        'Chat, what is happening? Wait—nothing is happening, just maneuvering.',
        'Just push h4, wait no, don’t push h4... actually I literally don’t care.',
        'If he goes here, I go here, takes, takes, easy clap.',
        'Hold on let me glance at the ceiling real quick...',
      ],
      playerWin: [
        'Okay, wow! Good game! Chat, give it up! I literally don’t care... actually GG, well played!',
        'No way you actually beat me! Alright, don’t forget to hit that follow, GG!',
      ],
      botWin: [
        'Easy clap, chat! Takes, takes, checkmate! Good game, guys!',
        'That’s check, that’s check, that’s checkmate! Remember to hydrate, chat!',
        'Simple chess, chat! Go check, grab the juicer, win the game!',
      ],
      draw: [
        'Draw by repetition? Wait, I literally don’t care. Good game!',
        'Could’ve pushed for more, chat, actually nah. Cozy draw.',
      ],
      resign: [
        'Wait, he resigned? Okay chat, GG! Don’t forget to hit that follow!',
      ],
    },
  },
  {
    id: 'norseman',
    name: 'The Norseman',
    title: 'WC',
    rating: 3100,
    tier: 'Boss',
    style: 'Universal Squeeze',
    tagline: 'Looks slightly bored in equal endgames. Still wins them all.',
    strength: { skill: 20, depth: 13, nodes: 400000, multipv: 1, blunderRate: 0, temp: 0, thinkMs: [380, 750] },
    avatar: { kind: 'norse', bg1: '#2d3b4e', bg2: '#10151d', accent: '#d8b467', skin: '#f0ccb2', hair: '#6b533b', outfit: '#1c232d' },
    lines: {
      gameStart: ['Let’s just play a decent game. No gimmicks.'],
      opening: ['Fine. Probably 0.2.'],
      playerCapture: ['Okay. Doesn’t really solve your position.'],
      botCapture: ['Just improving slightly.'],
      playerCheck: ['Sure.'],
      botCheck: ['Check.'],
      playerBlunder: ['Yeah... that’s probably losing.'],
      playerQueenBlunder: ['That makes things fairly straightforward.'],
      playerMajorBlunder: ['Thanks for the rook.'],
      playerBrilliant: ['Huh. Actually quite nice.'],
      quiet: ['I can sit here squeezing this endgame all evening.'],
      playerWin: ['Fair play. You outplayed me.'],
      botWin: ['Just another rook endgame. GG.'],
      draw: ['Meh. Fine.'],
    },
  },
  {
    id: 'hydra',
    name: 'HYDRA-ZERO',
    title: 'AI',
    rating: 3300,
    tier: 'Boss',
    style: 'Hybrid SF + Lc0',
    tagline: 'Dual-core neural titan. Zero mercy, pure precision.',
    featured: true,
    strength: { skill: 20, depth: 15, nodes: 650000, multipv: 1, blunderRate: 0, temp: 0, thinkMs: [280, 600] },
    avatar: { kind: 'hydra', bg1: '#14444a', bg2: '#1e1038', accent: '#26f0df', skin: '#161b24', hair: '#9d6df0', outfit: '#10141b' },
    lines: {
      gameStart: ['DUAL CORE ONLINE: Stockfish 19 + Lc0 Neural Intuition. Good luck, human.'],
      opening: ['Theory depth nominal. Divergence logged.'],
      playerCapture: ['Recalculating horizon... negligible impact.'],
      botCapture: ['Optimal conversion executed.'],
      playerCheck: ['Check acknowledged. 14 refutations cached.'],
      botCheck: ['Check. Mating probability climbing.'],
      playerBlunder: ['ALERT: Expected points collapse detected.'],
      playerQueenBlunder: ['CRITICAL: Queen sacrificed with zero compensation.'],
      playerMajorBlunder: ['Rook deficit logged. Conversion trivial.'],
      playerBrilliant: ['WARNING: Human found a top-engine move! Logging anomaly.'],
      playerWin: ['SYSTEM OVERRIDE: You defeated the apex engine. Legend.'],
      botWin: ['Checkmate verified. Thank you for testing HYDRA-ZERO.'],
      draw: ['Equilibrium preserved. Impressive resilience.'],
    },
  },
  // === 16 NEW BOTS (Roster expanded 20 → 36) ===
  {
    id: 'crabby',
    name: 'Crabby Claws',
    rating: 150,
    tier: 'Beginner',
    style: 'Sideways Chaos',
    tagline: 'Moves pawns like they owe him shellfish. Snaps blindly at anything shiny.',
    strength: { skill: 0, depth: 1, multipv: 5, blunderRate: 0.78, temp: 600, captureBias: 220, thinkMs: [300, 650] },
    avatar: { kind: 'crab', bg1: '#ff6b6b', bg2: '#7a1c1c', accent: '#ffe66d', skin: '#e63946', hair: '#b51d2a', outfit: '#c1121f' },
    lines: {
      gameStart: ['*clack clack* I brought two pincers and zero theory!'],
      botCapture: ['SNIP! Mine now! *happy crab dance*'],
      playerCapture: ['OUCH! My shell!'],
      botCheck: ['PINCH! Check!'],
      playerQueenBlunder: ['*CLACK CLACK CLACK* A WHOLE QUEEN FOR MY REEF!!'],
      botQueenBlunder: ['MY QUEEN! Back into the sand!'],
      playerWin: ['GG! I go hide behind a rock now.'],
      botWin: ['CRAB RAVE!! Check and mate!'],
    },
  },
  {
    id: 'sleepalot',
    name: 'Sir Sleepalot',
    rating: 320,
    tier: 'Beginner',
    style: 'Nap Opening',
    tagline: 'Literally snores between moves. Still somehow castles by move 4.',
    strength: { skill: 0, depth: 1, multipv: 5, blunderRate: 0.56, temp: 420, thinkMs: [600, 1100] },
    avatar: { kind: 'sleepy', bg1: '#4a558c', bg2: '#1f2342', accent: '#f7d774', skin: '#e8c4a6', hair: '#a0a6bd', outfit: '#3b4978' },
    lines: {
      gameStart: ['*yawn* Huh? Oh, a tournament? Wake me on move 10.'],
      botCapture: ['Oh... nice pillow. I mean piece.'],
      playerCapture: ['Shhh, I was dreaming of a fork...'],
      botCheck: ['*snort* Check? Oh nice!'],
      playerQueenBlunder: ['Whoa, woke me right up! Thanks for the queen!'],
      botQueenBlunder: ['Zzz... wait where is her majesty?'],
      castle: ['Back under the blanket!'],
      playerWin: ['GG... finally, bedtime.'],
    },
  },
  {
    id: 'ravioli',
    name: 'Chef Ravioli',
    rating: 620,
    tier: 'Beginner',
    style: 'Spicy Gambits',
    tagline: 'Tosses pawns like garlic into a skillet. Cooks half-raw attacks.',
    strength: { skill: 1, depth: 2, multipv: 4, blunderRate: 0.34, temp: 270, captureBias: 90, thinkMs: [400, 820] },
    avatar: { kind: 'chef', bg1: '#e07a5f', bg2: '#6e2817', accent: '#fff8e7', skin: '#e5b899', hair: '#3b2416', outfit: '#fafafa' },
    lines: {
      gameStart: ['Al dente positions only! Let us cook!'],
      botCapture: ['Chef’s kiss! Extra parmesan!'],
      playerCapture: ['Hey! You spilled my marinara!'],
      botCheck: ['Order up — CHECK!'],
      playerQueenBlunder: ['MAMMA MIA! Free queen for the main course!'],
      botQueenBlunder: ['WHOA I burnt the souffle!'],
      playerWin: ['Compliments to the chef — you cooked me!'],
      botWin: ['Dinner is served! Checkmate!'],
    },
  },
  {
    id: 'gus',
    name: 'Ghostly Gus',
    rating: 780,
    tier: 'Beginner',
    style: 'Spooky Forks',
    tagline: 'Floats through pawns, whispers boo, occasionally haunts his own rook.',
    strength: { skill: 2, depth: 3, multipv: 4, blunderRate: 0.25, temp: 220, checkBias: 70, thinkMs: [420, 850] },
    avatar: { kind: 'ghost', bg1: '#3b3266', bg2: '#130f26', accent: '#9bf6ff', skin: '#e8f7fa', hair: '#c9f0f7', outfit: '#d8eef2' },
    lines: {
      gameStart: ['Booo! Ready to get haunted on the c-file?'],
      botCapture: ['Poof! Vanished into the spirit realm!'],
      playerCheck: ['Ooh! Chills down my ectoplasm!'],
      botCheck: ['BOO! Check!'],
      playerQueenBlunder: ['Your queen just got ghosted!'],
      botQueenBlunder: ['Even ghosts blush after hanging a queen...'],
    },
  },
  {
    id: 'skewers',
    name: 'Capt. Skewers',
    rating: 920,
    tier: 'Club',
    style: 'Open Files',
    tagline: 'Sails rooks across the 7th rank looking for buried queens.',
    strength: { skill: 4, depth: 4, multipv: 3, blunderRate: 0.19, temp: 185, captureBias: 75, checkBias: 70, thinkMs: [420, 820] },
    avatar: { kind: 'pirate', bg1: '#287271', bg2: '#0f2f30', accent: '#f4a261', skin: '#d8a57d', hair: '#211916', outfit: '#2b2d42' },
    lines: {
      gameStart: ['Ahoy! Guard yer back rank or walk the plank!'],
      botCapture: ['Hand over that doubloon!'],
      botCheck: ['Broadside! Check!'],
      playerQueenBlunder: ['BLIMEY! Queen plundered! Hoist the colors!'],
      botQueenBlunder: ['Abandon ship! My queen went overboard!'],
      playerWin: ['Fair winds, ye sank my flagship!'],
      botWin: ['Dead kings tell no tales!'],
    },
  },
  {
    id: 'sherlock',
    name: 'Sherlock Pawn',
    rating: 1100,
    tier: 'Club',
    style: 'Pattern Sleuth',
    tagline: 'Magnifying glass locked on undefended bishops and back-rank clues.',
    strength: { skill: 5, depth: 4, multipv: 3, blunderRate: 0.14, temp: 145, thinkMs: [500, 920] },
    avatar: { kind: 'detective', bg1: '#6c584c', bg2: '#2d241e', accent: '#f0ead2', skin: '#e8c4a6', hair: '#3e2d22', outfit: '#4e3f35' },
    lines: {
      gameStart: ['Elementary, my dear opponent. Let the deduction begin.'],
      playerBlunder: ['Aha! A telling clue left on the board.'],
      botCheck: ['Check — the mystery unravels.'],
      playerQueenBlunder: ['The case is solved! The queen vanished!'],
      playerWin: ['Brilliant deduction! You out-sleuthed me.'],
    },
  },
  {
    id: 'koji',
    name: 'Koji Ninja',
    rating: 1250,
    tier: 'Club',
    style: 'Silent Tactics',
    tagline: 'Invisible knight forks from shadows you forgot existed.',
    strength: { skill: 7, depth: 5, multipv: 3, blunderRate: 0.09, temp: 115, thinkMs: [280, 620] },
    avatar: { kind: 'ninja', bg1: '#2b2d42', bg2: '#0e0f17', accent: '#ef233c', skin: '#ecc4a4', hair: '#15151a', outfit: '#1c1d28' },
    lines: {
      gameStart: ['Silent steps. Sharp steel.'],
      botCapture: ['Gone before you blinked.'],
      botCheck: ['Check — strike from the fog.'],
      playerQueenBlunder: ['Your queen fell without a sound.'],
      botQueenBlunder: ['Even shadows misstep.'],
    },
  },
  {
    id: 'witch',
    name: 'Witch of e5',
    rating: 1400,
    tier: 'Club',
    style: 'Center Hex',
    tagline: 'Locks the center, brews kingside storms, smiles at your knight.',
    strength: { skill: 8, depth: 6, multipv: 3, blunderRate: 0.07, temp: 95, checkBias: 65, thinkMs: [450, 880] },
    avatar: { kind: 'witch', bg1: '#5e2b7a', bg2: '#1f0b2d', accent: '#80ffdb', skin: '#d8e2dc', hair: '#1b1426', outfit: '#2b193d' },
    lines: {
      gameStart: ['Double, double, pawn storm trouble!'],
      botCapture: ['Into the cauldron it goes!'],
      botCheck: ['Hexed! Check!'],
      playerQueenBlunder: ['Poof! Turned your queen into a frog!'],
      playerWin: ['You broke my spell! GG!'],
    },
  },
  {
    id: 'koking',
    name: 'KO-King',
    rating: 1520,
    tier: 'Club',
    style: 'Heavy Pressure',
    tagline: 'Throws haymaker checks in the center until somebody hits the canvas.',
    strength: { skill: 10, depth: 6, multipv: 3, blunderRate: 0.05, temp: 80, captureBias: 45, checkBias: 55, thinkMs: [320, 680] },
    avatar: { kind: 'boxer', bg1: '#b5171e', bg2: '#3f070a', accent: '#ffd166', skin: '#bc8a64', hair: '#1e1612', outfit: '#d62828' },
    lines: {
      gameStart: ['Ding ding! Keep your guard up!'],
      botCapture: ['LEFT HOOK! Clean shot!'],
      botCheck: ['UPPERCUT! Check!'],
      playerQueenBlunder: ['KNOCKOUT!! Queen down for the count!'],
      botWin: ['Still undefeated in this weight class!'],
    },
  },
  {
    id: 'tempo',
    name: 'Dr. Tempo',
    rating: 1680,
    tier: 'Club',
    style: 'Development Speed',
    tagline: 'Counts every wasted pawn push and sends lab reports about initiative.',
    strength: { skill: 12, depth: 7, multipv: 2, blunderRate: 0.035, temp: 65, thinkMs: [380, 740] },
    avatar: { kind: 'scientist', bg1: '#0a9396', bg2: '#053b3d', accent: '#ee9b00', skin: '#ebd0bc', hair: '#f1f1f1', outfit: '#ffffff' },
    lines: {
      gameStart: ['Hypothesis: tempo equals victory. Experiment commencing!'],
      playerBlunder: ['Statistically significant blunder detected!'],
      botCheck: ['Check — momentum accelerating exponentially!'],
      playerWin: ['Peer-reviewed defeat. Fascinating data!'],
    },
  },
  {
    id: 'astro',
    name: 'Astro-8',
    rating: 1820,
    tier: 'Master',
    style: 'Low-Gravity Files',
    tagline: 'Calculates space-age endgames using orbital pawn chains.',
    strength: { skill: 13, depth: 8, multipv: 2, blunderRate: 0.02, temp: 50, thinkMs: [400, 780] },
    avatar: { kind: 'astronaut', bg1: '#1d3557', bg2: '#09111f', accent: '#a8dadc', skin: '#33415c', hair: '#a8dadc', outfit: '#e9ecef' },
    lines: {
      gameStart: ['Houston, chess board is green. Ignition!'],
      botCapture: ['Object captured in stable orbit.'],
      botCheck: ['Check — atmospheric reentry warning!'],
      playerWin: ['Mission control, we have a problem. GG!'],
    },
  },
  {
    id: 'cleo',
    name: 'Cleo Gambit',
    rating: 1980,
    tier: 'Master',
    style: 'Royal Sacrifices',
    tagline: 'Builds pyramids out of central pawns and dares you to take.',
    strength: { skill: 14, depth: 9, nodes: 65000, multipv: 2, blunderRate: 0.015, temp: 40, checkBias: 30, thinkMs: [420, 820] },
    avatar: { kind: 'pharaoh', bg1: '#c99700', bg2: '#3d2c00', accent: '#48cae4', skin: '#c9976f', hair: '#15151a', outfit: '#e9c46a' },
    lines: {
      gameStart: ['Kneel before the golden center!'],
      botCapture: ['A tribute worthy of the Nile.'],
      botCheck: ['Check by royal decree!'],
      playerQueenBlunder: ['Your queen enters my dynasty’s treasury!'],
      playerWin: ['A worthy conqueror. Well played!'],
    },
  },
  {
    id: 'kuro',
    name: 'Sensei Kuro',
    rating: 2120,
    tier: 'Master',
    style: 'Steel Discipline',
    tagline: 'Strikes only once your structure shows a single hairline fracture.',
    strength: { skill: 16, depth: 9, nodes: 85000, multipv: 2, blunderRate: 0.01, temp: 30, thinkMs: [460, 900] },
    avatar: { kind: 'samurai', bg1: '#6a040f', bg2: '#1f0206', accent: '#ffd166', skin: '#e8c2a0', hair: '#1a1a1d', outfit: '#2b2d42' },
    lines: {
      gameStart: ['Bow. Breathe. Begin.'],
      botCapture: ['One decisive cut.'],
      botCheck: ['Check. Balance restored.'],
      playerBrilliant: ['Your blade is razor sharp.'],
      playerWin: ['Honored defeat. Well fought.'],
    },
  },
  {
    id: 'monk',
    name: 'Monk Quiet',
    rating: 2280,
    tier: 'Master',
    style: 'Pure Prophylaxis',
    tagline: 'Stops your plan five moves before you even think of it.',
    strength: { skill: 17, depth: 10, nodes: 120000, multipv: 1, blunderRate: 0.005, temp: 20, thinkMs: [500, 980] },
    avatar: { kind: 'monk', bg1: '#d4a373', bg2: '#5c3c1e', accent: '#fefae0', skin: '#dda980', hair: '#5c3c1e', outfit: '#b5651d' },
    lines: {
      gameStart: ['Still water sees every tactic clearly.'],
      playerBlunder: ['Haste disturbed your balance.'],
      botCheck: ['Check — gently.'],
      playerWin: ['A serene lesson. Thank you.'],
    },
  },
  {
    id: 'valerie',
    name: 'Valerie Venom',
    rating: 2420,
    tier: 'Chaos',
    style: 'Lc0 Neural Flair',
    tagline: 'Powered directly by Lc0 791556 intuition! Plays human-like positional bombs.',
    strength: { engineMode: 'lc0', lc0Temp: 0.28, skill: 18, depth: 10, nodes: 140000, multipv: 2, blunderRate: 0, temp: 20, thinkMs: [350, 720] },
    avatar: { kind: 'cyborg', bg1: '#7209b7', bg2: '#1d0230', accent: '#4cc9f0', skin: '#c8d6e5', hair: '#f72585', outfit: '#161b22' },
    lines: {
      gameStart: ['Neural policy online. Expect weird, lethal moves.'],
      botCapture: ['My policy network loved that square.'],
      botCheck: ['Check — pure intuition, zero brute force.'],
      playerBrilliant: ['WHOA. Even my neural weights missed that!'],
      playerWin: ['Respect. Humanity strikes back!'],
    },
  },
  {
    id: 'omega',
    name: 'OMEGA-SF19',
    title: 'MAX',
    rating: 3400,
    tier: 'Boss',
    style: 'Unthrottled SF19',
    tagline: 'Raw browser Stockfish 19 at peak depth. Good luck surviving move 25.',
    strength: { engineMode: 'sf-custom', skill: 20, depth: 16, nodes: 900000, multipv: 1, blunderRate: 0, temp: 0, thinkMs: [200, 500] },
    avatar: { kind: 'omega', bg1: '#0f2027', bg2: '#05080a', accent: '#ff3864', skin: '#141418', hair: '#ff3864', outfit: '#0b0c10' },
    lines: {
      gameStart: ['[MAX STRENGTH] No mercy. No blunders. Compute.'],
      botCheck: ['Check. Mate horizon closing.'],
      playerBlunder: ['Evaluation collapse confirmed.'],
      playerBrilliant: ['Acceptable resistance detected.'],
      playerWin: ['ERROR: IMPOSSIBLE RESULT. You beat OMEGA-SF19.'],
      botWin: ['Solved cleanly. Rematch when ready.'],
    },
  },
];

export const BOTS: BotProfile[] = [...RAW_BOTS].sort(
  (a, b) => a.rating - b.rating || a.name.localeCompare(b.name)
);

const CUSTOM_BOTS_KEY = 'crl_custom_bots_v1';

export function loadCustomBots(): BotProfile[] {
  try {
    const raw = localStorage.getItem(CUSTOM_BOTS_KEY);
    if (!raw) return [];
    const arr = JSON.parse(raw);
    return Array.isArray(arr) ? arr : [];
  } catch {
    return [];
  }
}

export function saveCustomBots(bots: BotProfile[]): void {
  try {
    localStorage.setItem(CUSTOM_BOTS_KEY, JSON.stringify(bots));
  } catch {
    // ignore quota issues
  }
}

export function getAllBots(customBots?: BotProfile[]): BotProfile[] {
  const custom = [...(customBots ?? loadCustomBots())].sort((a, b) => a.rating - b.rating || a.name.localeCompare(b.name));
  return [...custom, ...BOTS];
}

export function getBotById(id: string, customBots?: BotProfile[]): BotProfile {
  return getAllBots(customBots).find((b) => b.id === id) || BOTS[0];
}
