// Recursive multi-chapter PGN parser & exporter for Listudy-style Opening Repertoires.
import { Chess } from 'chess.js';
import type { RepNode, Repertoire, RepertoireChapter } from './types';

const ARROW_COLOR_MAP: Record<string, 'green' | 'red' | 'yellow' | 'blue'> = {
  G: 'green',
  R: 'red',
  Y: 'yellow',
  B: 'blue',
};

function extractCommentAndArrows(raw: string): {
  text: string;
  arrows: Array<{ orig: string; dest: string; color: 'green' | 'red' | 'yellow' | 'blue' }>;
} {
  const arrows: Array<{ orig: string; dest: string; color: 'green' | 'red' | 'yellow' | 'blue' }> = [];
  const calRe = /\[%cal\s+([^\]]+)\]/gi;
  let m: RegExpExecArray | null;
  while ((m = calRe.exec(raw)) !== null) {
    for (const tok of m[1].split(',')) {
      const t = tok.trim();
      if (t.length === 5 && ARROW_COLOR_MAP[t[0].toUpperCase()]) {
        arrows.push({
          color: ARROW_COLOR_MAP[t[0].toUpperCase()],
          orig: t.slice(1, 3).toLowerCase(),
          dest: t.slice(3, 5).toLowerCase(),
        });
      }
    }
  }
  const text = raw
    .replace(/\[%[a-zA-Z]+\s+[^\]]*\]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  return { text, arrows };
}

function splitPgnGames(pgnText: string): string[] {
  const cleaned = pgnText.replace(/\r\n/g, '\n').trim();
  if (!cleaned) return [];
  const parts = cleaned.split(/\n{2,}(?=\[Event\s|\[Site\s|\[StudyName\s)/g);
  return parts.map((p) => p.trim()).filter((p) => p.length > 0);
}

function parseHeaders(block: string): { headers: Record<string, string>; body: string } {
  const headers: Record<string, string> = {};
  const lines = block.split('\n');
  let i = 0;
  for (; i < lines.length; i++) {
    const line = lines[i].trim();
    const hm = /^\[(\w+)\s+"(.*)"\]$/.exec(line);
    if (hm) headers[hm[1]] = hm[2];
    else if (line === '' && Object.keys(headers).length > 0) {
      i++;
      break;
    } else if (!line.startsWith('[')) {
      break;
    }
  }
  return { headers, body: lines.slice(i).join(' ') };
}

function tokenizeMovetext(body: string): string[] {
  const tokens: string[] = [];
  let i = 0;
  while (i < body.length) {
    const ch = body[i];
    if (/\s/.test(ch)) {
      i++;
      continue;
    }
    if (ch === '{') {
      const end = body.indexOf('}', i + 1);
      if (end === -1) break;
      tokens.push(body.slice(i, end + 1));
      i = end + 1;
      continue;
    }
    if (ch === ';') {
      const end = body.indexOf('\n', i + 1);
      i = end === -1 ? body.length : end + 1;
      continue;
    }
    if (ch === '(' || ch === ')') {
      tokens.push(ch);
      i++;
      continue;
    }
    let j = i;
    while (j < body.length && !/[\s{}();]/.test(body[j])) j++;
    tokens.push(body.slice(i, j));
    i = j;
  }
  return tokens;
}

const SKIP_TOKEN_RE = /^(?:\d+\.+|\$\d+|1-0|0-1|1\/2-1\/2|\*)$/;

export function parseSingleChapterTree(body: string, startFen?: string): RepNode {
  const rootFen = startFen || new Chess().fen();
  const root: RepNode = { san: '', uci: '', fen: rootFen, comment: '', children: [] };
  const tokens = tokenizeMovetext(body);

  let idx = 0;
  const parseBranch = (parentNode: RepNode, boardFen: string) => {
    let curr = parentNode;
    let prevNodeForVar: RepNode | null = null;
    let prevFenForVar = boardFen;
    let currentBoard = new Chess(boardFen);

    while (idx < tokens.length) {
      const tok = tokens[idx];
      if (tok === ')') {
        idx++;
        return;
      }
      if (tok === '(') {
        idx++;
        parseBranch(prevNodeForVar || curr, prevFenForVar);
        continue;
      }
      if (tok.startsWith('{') && tok.endsWith('}')) {
        const { text, arrows } = extractCommentAndArrows(tok.slice(1, -1));
        if (text) curr.comment = curr.comment ? `${curr.comment} ${text}` : text;
        if (arrows.length > 0) curr.arrows = [...(curr.arrows || []), ...arrows];
        idx++;
        continue;
      }
      idx++;
      if (SKIP_TOKEN_RE.test(tok)) continue;

      const cleanSan = tok.replace(/[!?]+$/g, '');
      const fenBefore = currentBoard.fen();
      try {
        const mv = currentBoard.move(cleanSan);
        if (!mv) continue;
        const uci = `${mv.from}${mv.to}${mv.promotion || ''}`;
        let child = curr.children.find((c) => c.uci === uci);
        if (!child) {
          child = {
            san: mv.san,
            uci,
            fen: currentBoard.fen(),
            comment: '',
            children: [],
          };
          curr.children.push(child);
        }
        prevNodeForVar = curr;
        prevFenForVar = fenBefore;
        curr = child;
      } catch {
        // skip unparseable annotation tokens safely
      }
    }
  };

  parseBranch(root, rootFen);
  return root;
}

export function parsePgnToRepertoire(
  pgnText: string,
  opts?: { title?: string; orientation?: 'white' | 'black'; source?: 'lichess' | 'listudy' | 'custom'; sourceUrl?: string }
): Repertoire {
  const games = splitPgnGames(pgnText);
  if (games.length === 0) throw new Error('No valid PGN chapters found.');

  const chapters: RepertoireChapter[] = [];
  let studyTitle = opts?.title?.trim() || '';
  let studyEco = '';
  let studyOrient: 'white' | 'black' = opts?.orientation || 'white';
  let annotator = '';

  games.forEach((g, gi) => {
    const { headers, body } = parseHeaders(g);
    if (!studyTitle && headers.StudyName) studyTitle = headers.StudyName;
    if (!studyTitle && headers.Event && headers.Event !== '?') studyTitle = headers.Event;
    if (!studyEco && headers.ECO && headers.ECO !== '?') studyEco = headers.ECO;
    if (!annotator && headers.Annotator) annotator = headers.Annotator;

    const orientRaw = (headers.Orientation || '').toLowerCase();
    const chOrient: 'white' | 'black' =
      orientRaw === 'black' || orientRaw === 'white'
        ? (orientRaw as 'white' | 'black')
        : opts?.orientation || 'white';
    if (gi === 0 && (orientRaw === 'black' || orientRaw === 'white') && !opts?.orientation) {
      studyOrient = chOrient;
    }

    const startFen = headers.SetUp === '1' && headers.FEN ? headers.FEN : undefined;
    const root = parseSingleChapterTree(body, startFen);
    chapters.push({
      id: `ch-${gi + 1}-${Date.now().toString(36)}`,
      title: headers.ChapterName || headers.Event || `Chapter ${gi + 1}`,
      orientation: chOrient,
      chapterUrl: headers.ChapterURL,
      root,
    });
  });

  return {
    id: `rep-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
    title: studyTitle || 'Custom Repertoire',
    eco: studyEco || 'Custom',
    orientation: studyOrient,
    tags: [opts?.source || 'custom', studyOrient],
    description: `Imported ${chapters.length} chapter${chapters.length === 1 ? '' : 's'} with full variations & comments.`,
    source: opts?.source || 'custom',
    sourceUrl: opts?.sourceUrl,
    annotator: annotator || undefined,
    chapters,
    createdAt: Date.now(),
  };
}

export function extractLichessStudyId(urlOrId: string): string | null {
  const s = urlOrId.trim();
  if (/^[a-zA-Z0-9]{8}$/.test(s)) return s;
  const m = /lichess\.org\/study\/([a-zA-Z0-9]{8})/.exec(s);
  return m ? m[1] : null;
}

export function exportChapterToPgn(rep: Repertoire, chapter: RepertoireChapter): string {
  const emit = (node: RepNode, isRoot: boolean, plyNum: number, forceNum: boolean): string => {
    if (node.children.length === 0) return '';
    const main = node.children[0];
    const parts: string[] = [];
    const isWhite = (plyNum % 2) === 0;
    const mvNum = Math.floor(plyNum / 2) + 1;

    if (isWhite) parts.push(`${mvNum}. ${main.san}`);
    else if (forceNum || isRoot) parts.push(`${mvNum}... ${main.san}`);
    else parts.push(main.san);

    if (main.comment) parts.push(`{${main.comment}}`);

    for (const alt of node.children.slice(1)) {
      const altHead = isWhite ? `${mvNum}. ${alt.san}` : `${mvNum}... ${alt.san}`;
      const altComment = alt.comment ? ` {${alt.comment}}` : '';
      const altTail = emit(alt, false, plyNum + 1, isWhite);
      parts.push(`(${altHead}${altComment}${altTail ? ' ' + altTail : ''})`);
    }

    const tail = emit(main, false, plyNum + 1, node.children.length > 1);
    if (tail) parts.push(tail);
    return parts.join(' ');
  };

  const turn = chapter.root.fen.split(' ')[1] === 'b' ? 1 : 0;
  const lines = [
    `[StudyName "${rep.title}"]`,
    `[ChapterName "${chapter.title}"]`,
    `[ECO "${rep.eco}"]`,
    `[Orientation "${chapter.orientation || rep.orientation}"]`,
    `[Result "*"]`,
  ];
  const standardStart = new Chess().fen();
  if (chapter.root.fen !== standardStart) {
    lines.push(`[SetUp "1"]`, `[FEN "${chapter.root.fen}"]`);
  }
  lines.push('', `${emit(chapter.root, true, turn, true)} *`.trim());
  return lines.join('\n');
}

export function countTreeMoves(root: RepNode): number {
  let count = 0;
  for (const c of root.children) {
    count += 1 + countTreeMoves(c);
  }
  return count;
}
