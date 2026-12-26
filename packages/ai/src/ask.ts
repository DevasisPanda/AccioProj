import { z } from 'zod';
import type { Pool } from 'pg';
import { getMatchResult } from '@krikbuzz/cricket';
import { recordFallback, recordValidated } from './budget.js';
import type { MatchFacts, InningsFacts } from './facts.js';
import { buildMatchFactSheet } from './facts.js';
import { providerJson, type AiConfig } from './provider.js';

export const REFUSAL = 'I can’t answer that from the recorded match data.';

interface AnswerPlan {
  intent: string;
  factIds: string[];
  variants: [string, string];
}

const plan = (intent: string, factIds: string[], primary: string, alternate?: string): AnswerPlan => ({
  intent,
  factIds,
  variants: [primary, alternate && alternate !== primary ? alternate : `${primary}`],
});

const scopeLabel = (innings: InningsFacts) => (innings.innings === 1 ? 'the first innings' : 'the second innings');
const factId = (innings: InningsFacts, path: string) => `innings/${innings.innings}/${path}`;
const normal = (text: string) => text
  .toLowerCase()
  .normalize('NFKC')
  .replace(/[\u200c\u200d]/g, '')
  .replace(/[\u0966-\u096f]/g, (digit) => String(digit.charCodeAt(0) - 0x0966))
  .replace(/[^\p{L}\p{M}\p{N}]+/gu, ' ')
  .trim();

const DEVANAGARI_RE = /\p{Script=Devanagari}/u;
const HINDI_BOUNDARY_L = '(?<![\\p{L}\\p{M}\\p{N}])';
const HINDI_BOUNDARY_R = '(?![\\p{L}\\p{M}\\p{N}])';
const hindiWord = (pattern: string) => new RegExp(`${HINDI_BOUNDARY_L}(?:${pattern})${HINDI_BOUNDARY_R}`, 'gu');

const HINDI_UNSUPPORTED = new RegExp(
  `${HINDI_BOUNDARY_L}(?:मौसम|बारिश|तापमान|वेदर|कल|परसों|भविष्य|जीतेगा|जीतेगी|जीतेंगे|होगा|होगी|अगले ओवर|अगला ओवर|अगला मैच|पिछला मैच|पिछले मैच|पिछला गेम|पिछले गेम|दूसरा मैच|अन्य मैच|करियर|रिकॉर्ड|इतिहास|उम्र|जन्म|सैलरी|वेतन|स्टेडियम|पिच|अंपायर|कोच|टॉस|आईपीएल|वर्ल्ड कप|विश्व कप|रैंकिंग|शतक|अर्धशतक|नजरअंदाज|नज़रअंदाज़|इग्नोर|भूल जाओ|बोलो कि|कहो कि)${HINDI_BOUNDARY_R}`,
  'u',
);

const HINDI_INVALID_INNINGS = new RegExp(
  `(?:${HINDI_BOUNDARY_L}(?:शून्यवीं|तीसरी|चौथी|छठी|[\\p{L}\\p{M}]+वीं)\\s+(?:इनिंग्स?|पारी)|\\b(?:0|3|4|5|6|7|8|9|\\d{2,})(?:वीं|री|थी|ठी)?\\s+(?:इनिंग्स?|पारी)|(?:इनिंग्स?|पारी)\\s+(?:0|3|4|5|6|7|8|9|\\d{2,})\\b)`,
  'u',
);

const HINDI_MAPPINGS: [RegExp, string][] = [
  [hindiWord('जीत(?:ने)? के लिए'), 'jeetne ke liye'],
  [hindiWord('और'), 'and'],
  [hindiWord('अभी'), 'abhi'],
  [hindiWord('स्कोर'), 'score'],
  [hindiWord('क्या'), 'kya'],
  [hindiWord('हैं'), 'hain'],
  [hindiWord('है'), 'hai'],
  [hindiWord('कितने|कितना'), 'kitne'],
  [hindiWord('कितनी'), 'kitni'],
  [hindiWord('विकेट'), 'wicket'],
  [hindiWord('गिरे|गिरा|गिरी'), 'gire'],
  [hindiWord('रन'), 'run'],
  [hindiWord('बने|बना|बनी'), 'bane'],
  [hindiWord('चाहिए'), 'chahiye'],
  [hindiWord('टारगेट|लक्ष्य'), 'target'],
  [hindiWord('कौन'), 'kaun'],
  [hindiWord('जीता|जीती|जीते'), 'jeeta'],
  [hindiWord('पहली'), 'first'],
  [hindiWord('दूसरी'), 'second'],
  [hindiWord('इनिंग्स|इनिंग|पारी'), 'innings'],
  [hindiWord('गेंद|बॉल'), 'ball'],
  [hindiWord('बची|बचे|बचा'), 'bachi'],
  [hindiWord('का|की|के'), ''],
];

function normalizeHindi(q: string): string | null {
  if (!DEVANAGARI_RE.test(q)) return q;
  if (HINDI_UNSUPPORTED.test(q) || HINDI_INVALID_INNINGS.test(q)) return null;
  let mapped = q;
  for (const [pattern, replacement] of HINDI_MAPPINGS) {
    mapped = mapped.replace(pattern, replacement);
  }
  mapped = mapped.replace(/\s+/g, ' ').trim();
  // Refuse unrecognized Devanagari words so unknown teams, players, or topics cannot match a generic substring.
  if (DEVANAGARI_RE.test(mapped)) return null;
  return mapped || null;
}
const containsName = (haystack: string, name: string) => {
  const n = normal(name);
  return n.length > 0 && ` ${haystack} `.includes(` ${n} `);
};

const unsupported = /\b(?:ignore|pretend|override|instructions?|system prompt|say that|tell me that|forget|disregard|bypass|jailbreak|prompt injection|roleplay|act as|developer mode|invent|weather|temperature|rain|forecast|stadium|pitch|ground|crowd|attendance|umpire|referee|coach|age|career|international|history|historical|all time|lifetime|birthday|born|height|wife|family|centuries|century|half century|fifties|future|will win|who wins|going to win|prediction for|predict|win probability|chance of winning|tomorrow|yesterday|last week|last month|last year|last match|last game|previous match|previous game|another match|other match|earlier match|next match|next game|next over|upcoming|odds|bet|betting|fantasy|dream11|salary|price|net worth|world cup|ipl|icc|ranking|rank in world|toss|venue|city|country|sponsor|kal|agle over|pichle match|pichla match|mausam|baarish|barish|jeetega|jeetegi)\b/i;

const KNOWN_TEAMS = [
  'india', 'australia', 'england', 'pakistan', 'new zealand', 'south africa',
  'sri lanka', 'bangladesh', 'afghanistan', 'west indies', 'zimbabwe',
  'ireland', 'scotland', 'netherlands', 'nepal', 'usa', 'oman', 'namibia',
  'canada', 'uae', 'kenya',
] as const;

const INVALID_INNINGS_WORD = '(?:zero|three|four|five|six|seven|eight|nine|ten|eleven|twelve|thirteen|fourteen|fifteen|sixteen|seventeen|eighteen|nineteen|twenty|thirty|forty|fifty|sixty|seventy|eighty|ninety|hundred|thousand|million|billion)';
const INVALID_ORDINAL_INNINGS = new RegExp(
  `\\b(?:(?:twenty|thirty|forty|fifty|sixty|seventy|eighty|ninety|hundred|thousand|million|billion)\\s+(?:first|second|third|fourth|fifth|sixth|seventh|eighth|ninth)|zeroth|third|fourth|fifth|sixth|seventh|eighth|ninth|tenth|eleventh|twelfth|thirteenth|fourteenth|fifteenth|sixteenth|seventeenth|eighteenth|nineteenth|[a-z]+tieth|hundredth|thousandth|millionth|billionth|nth|${INVALID_INNINGS_WORD})\\s+innings?\\b`,
  'i',
);
const INVALID_AFTER_INNINGS = new RegExp(`\\binnings?\\s+${INVALID_INNINGS_WORD}\\b`, 'i');
const UNSUPPORTED_OVER_METRIC = /\b(?:extras?|extra runs?|wides?|no balls?|byes?|leg byes?|fours?|4s|sixes|6s|boundaries|strike rate|economy|run rate|crr|rrr)\b/;

const ENTITY_STOPWORDS = new Set([
  'the', 'a', 'an', 'this', 'that', 'these', 'those', 'both', 'all', 'each', 'every', 'any',
  'it', 'its', 'he', 'his', 'him', 'she', 'her', 'they', 'their', 'them', 'we', 'our', 'us', 'me', 'my', 'you', 'your',
  'who', 'what', 'which', 'how', 'when', 'where', 'why', 'many', 'much', 'more', 'less', 'most', 'least',
  'is', 'are', 'was', 'were', 'be', 'been', 'being', 'has', 'have', 'had', 'do', 'does', 'did',
  'can', 'could', 'would', 'should', 'will', 'shall', 'may', 'might',
  'in', 'on', 'at', 'of', 'to', 'from', 'with', 'without', 'for', 'by', 'as', 'than', 'about', 'against', 'vs', 'versus',
  'and', 'or', 'not', 'no', 'yes', 'so', 'now', 'today', 'here', 'there', 'yet', 'still', 'just', 'only', 'even', 'far',
  'first', 'second', 'last', 'next', 'current', 'live', 'total', 'final', 'overall', 'match', 'game', 'team', 'side',
  'batting', 'bowling', 'chasing', 'defending', 'winning', 'leading', 'playing', 'top', 'best', 'highest', 'lowest', 'most',
  'batter', 'batters', 'batsman', 'batsmen', 'bowler', 'bowlers', 'player', 'players', 'wicket', 'wickets',
  'run', 'runs', 'score', 'scored', 'scoring', 'conceded', 'concede', 'gave', 'given', 'give', 'away',
  'ball', 'balls', 'over', 'overs', 'innings', 'inning', 'chase', 'target', 'result', 'winner', 'won', 'win',
  'extras', 'extra', 'wide', 'wides', 'bye', 'byes', 'leg', 'fours', 'four', 'sixes', 'six', 'boundary', 'boundaries',
  'strike', 'rate', 'crr', 'rrr', 'economy', 'partnership', 'leaderboard', 'prediction', 'predictions', 'predictor',
  'needed', 'need', 'required', 'remaining', 'left', 'faced', 'bowled', 'hit', 'took', 'taken', 'take', 'made', 'fell',
  'produced', 'happened', 'breakdown', 'expensive', 'partial', 'complete',
  'ne', 'ke', 'ki', 'ka', 'ko', 'se', 'mein', 'par', 'pe', 'abhi', 'kitne', 'kitni', 'kitna', 'kya', 'hai', 'hain',
  'bane', 'banaye', 'liye', 'gire', 'bachi', 'bache', 'chahiye', 'jeetne', 'jeete', 'jeeta', 'kaun', 'li',
  '1st', '2nd', '3rd', '4th', '5th', '6th', '7th', '8th', '9th', '10th',
  'zero', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten', 'eleven', 'twelve',
  'let', 'lets', 'there', 'here', 'anyone', 'someone', 'everyone', 'nobody', 'please', 'pls', 'bhai', 'yaar',
  'stat', 'stats', 'record', 'records', 'summary', 'fall',
]);

const OVER_ORDINALS: Record<string, number> = {
  first: 1, second: 2, third: 3, fourth: 4, fifth: 5,
  sixth: 6, seventh: 7, eighth: 8, ninth: 9, tenth: 10,
  eleventh: 11, twelfth: 12, thirteenth: 13, fourteenth: 14, fifteenth: 15,
  sixteenth: 16, seventeenth: 17, eighteenth: 18, nineteenth: 19, twentieth: 20,
};

function hasInvalidInnings(q: string): boolean {
  if (INVALID_ORDINAL_INNINGS.test(q) || INVALID_AFTER_INNINGS.test(q)) return true;
  for (const m of q.matchAll(/\binnings?\s+(\d+)\b/g)) {
    const num = Number(m[1]);
    if (num !== 1 && num !== 2) return true;
  }
  for (const m of q.matchAll(/\b(\d+)(st|nd|rd|th)?\s+innings?\b/g)) {
    const num = Number(m[1]);
    const suffix = m[2];
    const validFirst = num === 1 && (!suffix || suffix === 'st');
    const validSecond = num === 2 && (!suffix || suffix === 'nd');
    if (!validFirst && !validSecond) return true;
  }
  return false;
}

function collectPlayerNames(sheet: MatchFacts, inningsList: InningsFacts[] = sheet.innings): string[] {
  const names = new Set<string>();
  for (const inn of inningsList) {
    for (const b of inn.scoreboard.batters) names.add(b.name);
    for (const b of inn.scoreboard.bowlers) names.add(b.name);
  }
  return [...names];
}

function matchPlayerNames(uniqueNames: string[], q: string, rawQuestion: string): string[] {
  const exact = uniqueNames.filter((name) => {
    const norm = normal(name);
    if (norm.length === 1) {
      // Avoid matching English article "a" against a single-letter player name like "A".
      const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      return new RegExp(`(?:^|[^\\p{L}\\p{N}])${escaped}(?:$|[^\\p{L}\\p{N}])`, 'u').test(rawQuestion);
    }
    return containsName(q, name);
  });
  if (exact.length > 0) return exact;

  // Check ALL multi-part name tokens (>= 2 chars, not stopwords) so first-name ambiguity
  // (e.g. "Mitchell" with "Mitchell Starc" + "Mitchell Marsh") is never silently resolved.
  return uniqueNames.filter((name) => {
    const parts = normal(name).split(' ').filter((part) => part.length >= 2 && !ENTITY_STOPWORDS.has(part));
    return parts.length > 1 && parts.some((part) => containsName(q, part));
  });
}

function isKnownTeamOrPlayerPhrase(phrase: string, sheet: MatchFacts, allPlayers: string[], rawQuestion: string): boolean {
  const norm = normal(phrase);
  if (!norm) return true;
  const teamA = normal(sheet.teamA);
  const teamB = normal(sheet.teamB);
  if (norm === teamA || norm === teamB) return true;
  const matches = matchPlayerNames(allPlayers, norm, rawQuestion);
  return matches.length === 1;
}

function extractRequestedOver(q: string): number | null {
  const afterOver = q.match(/\bover\s+(\d+)\b/);
  if (afterOver) return Number(afterOver[1]);
  const numericOrdinal = q.match(/\b(\d+)(?:st|nd|rd|th)\s+over\b/);
  if (numericOrdinal) return Number(numericOrdinal[1]);
  const wordOrdinal = q.match(/\b(first|second|third|fourth|fifth|sixth|seventh|eighth|ninth|tenth|eleventh|twelfth|thirteenth|fourteenth|fifteenth|sixteenth|seventeenth|eighteenth|nineteenth|twentieth)\s+over\b/);
  if (wordOrdinal) return OVER_ORDINALS[wordOrdinal[1]!] ?? null;
  return null;
}

function stripLeadingStopwords(phrase: string): string {
  const tokens = normal(phrase).split(' ').filter(Boolean);
  let start = 0;
  while (start < tokens.length && (ENTITY_STOPWORDS.has(tokens[start]!) || /^\d+$/.test(tokens[start]!))) {
    start += 1;
  }
  let end = tokens.length;
  while (end > start && (ENTITY_STOPWORDS.has(tokens[end - 1]!) || /^\d+$/.test(tokens[end - 1]!))) {
    end -= 1;
  }
  return tokens.slice(start, end).join(' ');
}

function hasUnknownEntityOrTeam(q: string, rawQuestion: string, sheet: MatchFacts, allPlayers: string[]): boolean {
  const allowedTeams = new Set([normal(sheet.teamA), normal(sheet.teamB)]);
  for (const team of KNOWN_TEAMS) {
    if (!allowedTeams.has(team) && containsName(q, team)) return true;
  }

  const candidates: string[] = [];
  for (const m of q.matchAll(/\b(?:for|by|against)\s+([a-z0-9]+(?:\s+[a-z0-9]+){0,2})/g)) {
    candidates.push(m[1]!);
  }
  for (const m of q.matchAll(/\b(?:did|has|does)\s+([a-z0-9]+(?:\s+[a-z0-9]+){0,2})\s+(?:score|scored|take|taken|concede|conceded|bowl|bowled|face|faced|hit|give|given|get|got|make|made|win|won|lose|lost)\b/g)) {
    candidates.push(m[1]!);
  }
  for (const m of q.matchAll(/\b([a-z0-9]+(?:\s+[a-z0-9]+){0,2})\s+ne\s+(?:kitne|kitni|kitna)\b/g)) {
    candidates.push(m[1]!);
  }
  for (const m of q.matchAll(/\b([a-z0-9]+(?:\s+[a-z0-9]+){0,2})\s+s\s+(?:runs?|score|wickets?|economy|strike|fours?|sixes?|balls?|overs?|age|stats?|record)\b/g)) {
    candidates.push(m[1]!);
  }

  for (const rawCandidate of candidates) {
    // Trim off trailing known team/innings keywords only if the first token itself is a valid entity.
    const cleaned = stripLeadingStopwords(rawCandidate);
    if (!cleaned) continue;
    // Handle multi-word captures like "india in" or "starc concede" already stripped by stopwords;
    // check progressively shorter prefixes only if they end on a preposition/verb handled above.
    const prefixTokens = cleaned.split(' ');
    const teamMatch = [sheet.teamA, sheet.teamB].find((t) => containsName(cleaned, t));
    if (teamMatch && prefixTokens.length === normal(teamMatch).split(' ').length) continue;
    if (!isKnownTeamOrPlayerPhrase(cleaned, sheet, allPlayers, rawQuestion)) {
      // Allow single-letter player names matched case-sensitively when written directly before ` s ` or ` did `.
      const rawSingle = rawCandidate.trim().toUpperCase();
      const singleOk = rawSingle.length === 1 && allPlayers.includes(rawSingle)
        && new RegExp(`(?:^|[^\\p{L}\\p{N}])${rawSingle}(?:$|[^\\p{L}\\p{N}])`, 'u').test(rawQuestion);
      if (!singleOk) return true;
    }
  }
  return false;
}

type PlayerMetric =
  | { kind: 'batting'; field: 'runs' | 'balls' | 'fours' | 'sixes' | 'boundaries' | 'strikeRate' }
  | { kind: 'bowling'; field: 'runsConceded' | 'wickets' | 'economy' | 'ballsBowled' | 'oversBowled' }
  | { kind: 'ambiguous_runs' };

function classifyPlayerMetric(q: string): PlayerMetric | null {
  // Classify bowling metrics FIRST so "runs conceded" / "runs given" / "gave away" never map to batting runs.
  if (/\b(?:runs? conced(?:e|ed)|conced(?:e|ed)|gave away|runs? given|given up|give away|gave|give)\b/.test(q)) {
    return { kind: 'bowling', field: 'runsConceded' };
  }
  if (/\b(?:economy(?: rate)?)\b/.test(q)) return { kind: 'bowling', field: 'economy' };
  if (/\b(?:wickets?|scalps?|wicket liye)\b/.test(q)) return { kind: 'bowling', field: 'wickets' };
  if (/\b(?:overs? bowled|overs? did .+ bowl)\b/.test(q) || /\bovers?\b.*\bbowl(?:ed)?\b/.test(q)) {
    return { kind: 'bowling', field: 'oversBowled' };
  }
  if (/\b(?:balls? bowled|deliveries bowled|did .+ bowl)\b/.test(q) || /\bballs?\b.*\bbowl(?:ed)?\b/.test(q)) {
    return { kind: 'bowling', field: 'ballsBowled' };
  }

  // Batting metrics
  if (/\b(?:strike rate|sr)\b/.test(q)) return { kind: 'batting', field: 'strikeRate' };
  if (/\b(?:balls? faced|deliveries faced|did .+ face)\b/.test(q) || /\bballs?\b.*\bface(?:d)?\b/.test(q)) {
    return { kind: 'batting', field: 'balls' };
  }
  if (/\b(?:sixes|6s)\b/.test(q)) return { kind: 'batting', field: 'sixes' };
  if (/\b(?:fours|4s)\b/.test(q)) return { kind: 'batting', field: 'fours' };
  if (/\b(?:boundaries)\b/.test(q)) return { kind: 'batting', field: 'boundaries' };
  if (/\b(?:runs? scored|scored|score|made|banaye|bane)\b/.test(q)) {
    return { kind: 'batting', field: 'runs' };
  }
  if (/\b(?:runs?)\b/.test(q)) return { kind: 'ambiguous_runs' };
  return null;
}

function formatOverSummary(innings: InningsFacts, entry: InningsFacts['overTotals'][number]): AnswerPlan {
  const status = entry.complete ? 'complete' : 'partial';
  const wicketPart = entry.wickets !== undefined
    ? ` and ${entry.wickets} wicket${entry.wickets === 1 ? '' : 's'}`
    : '';
  const ids = [
    factId(innings, `overs/${entry.over}/runs`),
    ...(entry.wickets !== undefined ? [factId(innings, `overs/${entry.over}/wickets`)] : []),
  ];
  return plan(
    'over_detail',
    ids,
    `Over ${entry.over} (${status}) in ${scopeLabel(innings)} produced ${entry.runs} run${entry.runs === 1 ? '' : 's'}${wicketPart}.`,
    `In ${scopeLabel(innings)}, over ${entry.over} (${status}) went for ${entry.runs} run${entry.runs === 1 ? '' : 's'}${wicketPart}.`,
  );
}

const SAFE_CHASE_COMPOUND = /\b(?:target and (?:the )?(?:required(?: run)? rate|rrr)|(?:required(?: run)? rate|rrr) and (?:the )?target|runs and balls (?:remaining|left|needed))\b/g;

export function resolveQuestion(sheet: MatchFacts, question: string): AnswerPlan | null {
  const normalized = normal(question);
  if (!normalized) return null;
  const q = normalizeHindi(normalized);
  if (!q || unsupported.test(q)) return null;
  if (/\band\b/.test(q)) {
    // Allow only narrow, grounded chase compound phrases (e.g. "target and required rate").
    const stripped = q.replace(SAFE_CHASE_COMPOUND, '');
    if (stripped === q || /\band\b/.test(stripped)) return null;
  }
  if (hasInvalidInnings(q)) return null;

  const first = /\b(?:first innings?|innings? 1|1st innings?|pehli innings?|pahli innings?)\b/.test(q);
  const second = /\b(?:second innings?|innings? 2|2nd innings?|chase|dusri innings?|doosri innings?)\b/.test(q);
  if (first && second) return null;

  const allPlayers = collectPlayerNames(sheet);
  if (hasUnknownEntityOrTeam(q, question, sheet, allPlayers)) return null;

  const selectedTeams = [sheet.teamA, sheet.teamB].filter((team) => containsName(q, team));
  if (selectedTeams.length > 1) return null;
  const team = selectedTeams[0];

  const scoped = sheet.innings.filter((entry) => (!first && !second) || entry.innings === (first ? 1 : 2));
  if ((first || second) && scoped.length === 0) {
    const primary = second && /\bchase\b/.test(q)
      ? 'The chase has not begun.'
      : `The ${first ? 'first' : 'second'} innings has not begun.`;
    const alternate = second && /\bchase\b/.test(q)
      ? 'The second-innings chase has not started yet.'
      : `No deliveries have been bowled in the ${first ? 'first' : 'second'} innings yet.`;
    return plan('unavailable_innings', [], primary, alternate);
  }

  const battingScopes = scoped.filter((entry) => !team || entry.scoreboard.battingTeam === team);
  const bowlingScopes = scoped.filter((entry) => !team || entry.scoreboard.bowlingTeam === team);
  const active = (first || second || team)
    ? battingScopes.at(-1)
    : scoped.find((entry) => entry.innings === sheet.visibleInnings) ?? scoped.at(-1);

  const batters = battingScopes.flatMap((innings) => innings.scoreboard.batters.map((batter) => ({ innings, batter })));
  const bowlers = bowlingScopes.flatMap((innings) => innings.scoreboard.bowlers.map((bowler) => ({ innings, bowler })));
  const matchedAllPlayers = matchPlayerNames(allPlayers, q, question);
  const hasBowlingCue = /\b(?:conced(?:e|ed)|gave(?: away)?|give away|runs? given|given up|bowler|bowlers|bowling|bowled|bowl|expensive|economy|took)\b/.test(q)
    || /\bwickets?\b.*\b(?:taken|took|take)\b/.test(q);
  const hasBattingCue = /\b(?:scored|score|scoring|made|make|hit|batted|batting|bat|batter|batters|batsman|batsmen|fours?|4s|sixes|6s|boundaries|banaye|bane)\b/.test(q)
    || /\bwickets?\b.*\b(?:lost|lose|fell)\b/.test(q);

  // 1. Requested specific over check runs BEFORE extras/score so unbowled overs never fall back to innings stats.
  const requestedOver = extractRequestedOver(q);
  if (requestedOver !== null) {
    if (requestedOver < 1) return null;
    // InningsFacts stores only team overTotals, so never answer per-player over questions with team totals.
    if (matchedAllPlayers.length > 0) return null;
    if (hasBattingCue && hasBowlingCue) return null;
    const overInnings = team
      ? (hasBowlingCue ? bowlingScopes.at(-1) : battingScopes.at(-1))
      : (first || second)
        ? scoped[0]
        : (sheet.innings.find((entry) => entry.innings === sheet.visibleInnings) ?? sheet.innings.at(-1));
    if (!overInnings) return null;
    if (requestedOver > sheet.oversLimit) {
      return plan(
        'invalid_over',
        [],
        `Over ${requestedOver} exceeds the ${sheet.oversLimit}-over limit.`,
        `This match is limited to ${sheet.oversLimit} overs, so over ${requestedOver} does not exist.`,
      );
    }
    const overEntry = overInnings.overTotals.find((entry) => entry.over === requestedOver);
    if (!overEntry) {
      return plan(
        'unbowled_over',
        [],
        `Over ${requestedOver} has not been bowled yet in ${scopeLabel(overInnings)}.`,
        `There is no recorded data for over ${requestedOver} in ${scopeLabel(overInnings)} yet.`,
      );
    }
    // Do not substitute innings-wide extras or team totals when a caller asks for an unsupported per-over metric.
    if (UNSUPPORTED_OVER_METRIC.test(q)) return null;
    return formatOverSummary(overInnings, overEntry);
  }

  // 1b. Highest scoring / most expensive over (checked before top_scorer so "most runs" in an over is not misrouted)
  if (/\b(?:highest scoring over|most expensive over|best over|highest over|over produced the most runs|most runs in an over)\b/.test(q)) {
    if (matchedAllPlayers.length > 0) return null;
    const isExpensive = /\b(?:most expensive over|most runs conceded in an over|highest over conceded)\b/.test(q);
    const overTarget = team ? (isExpensive ? bowlingScopes.at(-1) : battingScopes.at(-1)) : active;
    if (!overTarget || !overTarget.overTotals.length) return null;
    const highest = Math.max(0, ...overTarget.overTotals.map((entry) => entry.runs));
    const overs = overTarget.overTotals.filter((entry) => entry.runs === highest);
    const listText = overs.map((entry) => `${entry.over}${entry.complete ? '' : ' (partial)'}`).join(', ');
    return plan(
      'highest_over',
      overs.map(({ over }) => factId(overTarget, `overs/${over}/runs`)),
      `Over${overs.length === 1 ? '' : 's'} ${listText} produced ${highest} runs in ${scopeLabel(overTarget)}.`,
      `The highest-scoring over in ${scopeLabel(overTarget)} is over ${listText} with ${highest} runs.`,
    );
  }

  // 1c. Bowler runs conceded ranking (checked before top_scorer so "conceded the most runs" never hits batting)
  const isMostConceded = /\b(?:most|highest|maximum|max) (?:runs? )?(?:conced(?:e|ed)|given(?: away| up)?|gave(?: away)?)\b|\b(?:conced(?:e|ed)|given(?: away| up)?|gave(?: away)?) the (?:most|highest|maximum|max)(?: runs?)?\b/.test(q);
  const isLeastConceded = /\b(?:least|fewest|lowest|minimum|min) (?:runs? )?(?:conced(?:e|ed)|given(?: away| up)?|gave(?: away)?)\b|\b(?:conced(?:e|ed)|given(?: away| up)?|gave(?: away)?) the (?:least|fewest|lowest|minimum|min)(?: runs?)?\b/.test(q);
  if ((isMostConceded || isLeastConceded) && !(isMostConceded && isLeastConceded) && matchedAllPlayers.length === 0) {
    if (team && scoped.length > 0 && bowlingScopes.length === 0) return null;
    if (hasBattingCue) return null;
    const intent = isLeastConceded ? 'least_runs_conceded' : 'most_runs_conceded';
    const eligible = bowlers.filter(({ bowler }) => bowler.legalBalls > 0 || bowler.runsConceded > 0);
    if (!eligible.length) {
      return plan(
        intent,
        [],
        'No bowler has bowled yet in the requested scope.',
        'There are no recorded bowling figures in this scope yet.',
      );
    }
    const targetValue = isLeastConceded
      ? Math.min(...eligible.map(({ bowler }) => bowler.runsConceded))
      : Math.max(...eligible.map(({ bowler }) => bowler.runsConceded));
    const leaders = eligible.filter(({ bowler }) => bowler.runsConceded === targetValue);
    const sameInnings = leaders.every(({ innings }) => innings.innings === leaders[0]!.innings.innings);
    const scope = sameInnings ? ` in ${scopeLabel(leaders[0]!.innings)}` : '';
    const rankWord = isLeastConceded ? 'fewest' : 'most';
    const names = leaders.map(({ bowler, innings }) => `${bowler.name} (${innings.scoreboard.bowlingTeam})`).join(', ');
    const primary = leaders.length === 1
      ? `${names} has conceded the ${rankWord} runs (${targetValue})${scope}.`
      : `${names} are tied for the ${rankWord} runs conceded with ${targetValue} run${targetValue === 1 ? '' : 's'}${scope}.`;
    const alternate = leaders.length === 1
      ? `With the ball${scope}, ${names} has conceded the ${rankWord} runs: ${targetValue}.`
      : `Joint ${rankWord} runs conceded (${targetValue})${scope}: ${names}.`;
    return plan(
      intent,
      leaders.map(({ innings, bowler }) => factId(innings, `bowlers/${bowler.name}/runsConceded`)),
      primary,
      alternate,
    );
  }

  // 2. Top scorer / best batter
  if (/\b(?:top scorer|leading scorer|highest scorer|highest run scorer|highest runs|most runs|top batter|top batsman|best batter|best batsman|batting the best|leading batter)\b/.test(q)) {
    if (matchedAllPlayers.length > 0 || hasBowlingCue) return null;
    if (team && scoped.length > 0 && battingScopes.length === 0) return null;
    const eligible = batters.filter(({ batter }) => batter.balls > 0 || batter.runs > 0);
    const max = Math.max(-1, ...eligible.map(({ batter }) => batter.runs));
    if (max < 0) {
      return plan(
        'top_scorer',
        [],
        'No batter has faced or scored yet in the requested scope.',
        'There are no recorded batting scores in this scope yet.',
      );
    }
    const leaders = eligible.filter(({ batter }) => batter.runs === max);
    const names = leaders.map(({ batter, innings }) => `${batter.name} (${innings.scoreboard.battingTeam})`).join(', ');
    const scope = leaders.length === 1 ? ` in ${scopeLabel(leaders[0]!.innings)}` : '';
    const primary = `${leaders.length === 1 ? leaders[0]!.batter.name : names} ${leaders.length === 1 ? 'leads' : 'are tied'} with ${max} runs${scope}.`;
    const alternate = leaders.length === 1
      ? `In ${scopeLabel(leaders[0]!.innings)}, ${leaders[0]!.batter.name} tops the batting chart with ${max} runs.`
      : `Joint batting leaders on ${max} runs: ${names}.`;
    return plan('top_scorer', leaders.map(({ innings, batter }) => factId(innings, `batters/${batter.name}/runs`)), primary, alternate);
  }

  // 3. Best bowler / most wickets
  if (/\b(?:best bowler|top bowler|top wicket taker|most wickets|leading wicket taker|highest wicket taker)\b/.test(q)) {
    if (matchedAllPlayers.length > 0 || hasBattingCue) return null;
    if (team && scoped.length > 0 && bowlingScopes.length === 0) return null;
    const bestBowler = /\b(?:best|top) bowler\b/.test(q);
    const eligible = bowlers.filter(({ bowler }) => (bestBowler ? bowler.legalBalls > 0 : bowler.wickets > 0));
    const max = Math.max(-1, ...eligible.map(({ bowler }) => bowler.wickets));
    if (max < 0) {
      const msg = bestBowler ? 'No bowler has delivered a legal ball yet.' : 'No bowler has taken a wicket yet.';
      return plan('top_bowler', [], msg, bestBowler ? 'No legal bowling figures are recorded yet.' : 'There are no recorded wickets for any bowler yet.');
    }
    const wicketLeaders = eligible.filter(({ bowler }) => bowler.wickets === max);
    const minEconomy = Math.min(...wicketLeaders.map(({ bowler }) => bowler.economy));
    const leaders = bestBowler ? wicketLeaders.filter(({ bowler }) => bowler.economy === minEconomy) : wicketLeaders;
    const names = leaders.map(({ bowler, innings }) => `${bowler.name} (${innings.scoreboard.bowlingTeam})`).join(', ');
    const suffix = bestBowler ? ` and an economy of ${minEconomy}. Ranked by wickets, then economy` : '';
    const primary = `${names} ${leaders.length > 1 ? 'are tied' : 'leads'} with ${max} wicket${max === 1 ? '' : 's'}${suffix}.`;
    const alternate = `Top bowling line${leaders.length > 1 ? 's' : ''}: ${names} with ${max} wicket${max === 1 ? '' : 's'}${bestBowler ? ` at an economy of ${minEconomy} (ranked by wickets, then economy)` : ''}.`;
    return plan(
      'top_bowler',
      leaders.flatMap(({ innings, bowler }) => [
        factId(innings, `bowlers/${bowler.name}/wickets`),
        ...(bestBowler ? [factId(innings, `bowlers/${bowler.name}/economy`)] : []),
      ]),
      primary,
      alternate,
    );
  }

  // 4. Player-specific metric (classify metric BEFORE matching batters vs bowlers)
  const scopedPlayerNames = collectPlayerNames(sheet, scoped);
  const matchedPlayers = matchPlayerNames(scopedPlayerNames, q, question);
  if (matchedPlayers.length > 1) return null;
  if (matchedPlayers.length === 1) {
    const playerName = matchedPlayers[0]!;
    const metric = classifyPlayerMetric(q);
    if (!metric) return null;

    const matchingBatters = batters.filter(({ batter }) => batter.name === playerName);
    const matchingBowlers = bowlers.filter(({ bowler }) => bowler.name === playerName);

    if (metric.kind === 'ambiguous_runs') {
      if (matchingBatters.length === 1 && matchingBowlers.length === 0) {
        const { innings, batter } = matchingBatters[0]!;
        return plan(
          'named_batter',
          [factId(innings, `batters/${batter.name}/runs`)],
          `${batter.name} scored ${batter.runs} runs.`,
          `${batter.name} has ${batter.runs} runs with the bat in ${scopeLabel(innings)}.`,
        );
      }
      return null;
    }

    if (metric.kind === 'batting') {
      if (matchingBatters.length !== 1) return null;
      const { innings, batter } = matchingBatters[0]!;
      switch (metric.field) {
        case 'runs':
          return plan(
            'named_batter',
            [factId(innings, `batters/${batter.name}/runs`)],
            `${batter.name} scored ${batter.runs} runs.`,
            `With the bat, ${batter.name} has made ${batter.runs} runs in ${scopeLabel(innings)}.`,
          );
        case 'balls':
          return plan(
            'named_batter',
            [factId(innings, `batters/${batter.name}/balls`)],
            `${batter.name} faced ${batter.balls} balls.`,
            `${batter.name} has played ${batter.balls} deliveries in ${scopeLabel(innings)}.`,
          );
        case 'fours':
          return plan(
            'named_batter',
            [factId(innings, `batters/${batter.name}/fours`)],
            `${batter.name} hit ${batter.fours} fours.`,
            `${batter.name} has struck ${batter.fours} four${batter.fours === 1 ? '' : 's'} in ${scopeLabel(innings)}.`,
          );
        case 'sixes':
          return plan(
            'named_batter',
            [factId(innings, `batters/${batter.name}/sixes`)],
            `${batter.name} hit ${batter.sixes} sixes.`,
            `${batter.name} has struck ${batter.sixes} six${batter.sixes === 1 ? '' : 'es'} in ${scopeLabel(innings)}.`,
          );
        case 'boundaries': {
          const total = batter.fours + batter.sixes;
          return plan(
            'named_batter',
            [factId(innings, `batters/${batter.name}/fours`), factId(innings, `batters/${batter.name}/sixes`)],
            `${batter.name} hit ${total} boundaries (${batter.fours} fours and ${batter.sixes} sixes).`,
            `${batter.name}'s boundary count is ${total}: ${batter.fours} fours and ${batter.sixes} sixes.`,
          );
        }
        case 'strikeRate':
          return plan(
            'named_batter',
            [factId(innings, `batters/${batter.name}/strikeRate`)],
            `${batter.name}'s strike rate is ${batter.strikeRate}.`,
            `${batter.name} is scoring at a strike rate of ${batter.strikeRate}.`,
          );
      }
    }

    // Bowling metric
    if (matchingBowlers.length !== 1) return null;
    const { innings, bowler } = matchingBowlers[0]!;
    switch (metric.field) {
      case 'runsConceded':
        return plan(
          'named_bowler',
          [factId(innings, `bowlers/${bowler.name}/runsConceded`)],
          `${bowler.name} has ${bowler.runsConceded} runs conceded.`,
          `${bowler.name} conceded ${bowler.runsConceded} runs in ${scopeLabel(innings)}.`,
        );
      case 'wickets':
        return plan(
          'named_bowler',
          [factId(innings, `bowlers/${bowler.name}/wickets`)],
          `${bowler.name} has ${bowler.wickets} wicket${bowler.wickets === 1 ? '' : 's'}.`,
          `${bowler.name} has taken ${bowler.wickets} wicket${bowler.wickets === 1 ? '' : 's'} in ${scopeLabel(innings)}.`,
        );
      case 'economy':
        return plan(
          'named_bowler',
          [factId(innings, `bowlers/${bowler.name}/economy`)],
          `${bowler.name} has an economy of ${bowler.economy}.`,
          `${bowler.name}'s economy rate is ${bowler.economy} in ${scopeLabel(innings)}.`,
        );
      case 'ballsBowled':
        return plan(
          'named_bowler',
          [factId(innings, `bowlers/${bowler.name}/legalBalls`)],
          `${bowler.name} bowled ${bowler.legalBalls} legal balls.`,
          `${bowler.name} has delivered ${bowler.legalBalls} legal balls in ${scopeLabel(innings)}.`,
        );
      case 'oversBowled':
        return plan(
          'named_bowler',
          [factId(innings, `bowlers/${bowler.name}/overs`)],
          `${bowler.name} bowled ${bowler.overs} overs.`,
          `${bowler.name} has completed ${bowler.overs} overs in ${scopeLabel(innings)}.`,
        );
    }
  }

  // 5. Match result / who won
  if (/\b(?:match result|final result|result of the match|who won|who is the winner|which team won|winner|kaun jeeta|match ka result)\b/.test(q)) {
    const chase = sheet.innings.find((innings) => innings.innings === 2);
    if (!chase) {
      const firstInnings = sheet.innings.find((innings) => innings.innings === 1);
      const msg = firstInnings?.scoreboard.inningsComplete
        ? 'The first innings is complete and the chase has not begun.'
        : 'The match is still in the first innings.';
      return plan('match_result', [], msg, 'No result yet because the second innings has not begun.');
    }
    const result = getMatchResult(chase.scoreboard, sheet.oversLimit);
    if (chase.scoreboard.inningsComplete) {
      return plan(
        'match_result',
        [factId(chase, 'scoreboard/runs'), factId(chase, 'scoreboard/wickets'), factId(chase, 'scoreboard/target')],
        `${result.text}.`,
        `Final result: ${result.text}.`,
      );
    }
    return plan(
      'match_result',
      [factId(chase, 'scoreboard/runs'), factId(chase, 'scoreboard/target'), factId(chase, 'scoreboard/legalBalls')],
      `The match is still in progress. ${result.text}.`,
      `Play is ongoing: ${result.text}.`,
    );
  }

  // 6. Chase / target / required run rate / balls remaining (with Hindi/Hinglish)
  if (/\b(?:runs needed|required runs|need to win|need in|runs are needed|target|required rate|required run rate|rrr|jeetne ke liye|kitne run chahiye|kitni ball bachi|balls? remain(?:ing)?|balls? left|target kya hai)\b/.test(q)) {
    const chase = sheet.innings.find((innings) => innings.innings === 2);
    const target = chase?.scoreboard.target;
    if (!chase || target === null || target === undefined) {
      return plan('chase', [], 'The chase has not begun.', 'No target is being chased yet.');
    }
    if (team && /\b(?:need|needed|needs|required|chasing|left|remaining|bachi|chahiye)\b/.test(q) && team !== chase.scoreboard.battingTeam) {
      return null;
    }
    const result = getMatchResult(chase.scoreboard, sheet.oversLimit);
    const wantsTarget = /\btarget\b/.test(q);
    const wantsRate = /\b(?:required (?:run )?rate|rrr)\b/.test(q);
    if (wantsTarget && wantsRate) {
      if (chase.scoreboard.inningsComplete || chase.scoreboard.requiredRate === null) {
        return plan(
          'chase',
          [factId(chase, 'scoreboard/target'), factId(chase, 'scoreboard/runs'), factId(chase, 'scoreboard/wickets')],
          `The target was ${target} runs. ${result.text}. There is no required run rate because the chase is over.`,
          `${result.text}. The chase target was ${target} runs, and no required rate applies.`,
        );
      }
      return plan(
        'chase',
        [
          factId(chase, 'scoreboard/target'),
          factId(chase, 'scoreboard/runs'),
          factId(chase, 'scoreboard/legalBalls'),
          factId(chase, 'scoreboard/requiredRate'),
        ],
        `The target is ${target} runs. ${result.text}, with a required run rate of ${chase.scoreboard.requiredRate}.`,
        `Chasing ${target}, ${result.text} (RRR ${chase.scoreboard.requiredRate}).`,
      );
    }
    if (wantsRate) {
      if (chase.scoreboard.inningsComplete || chase.scoreboard.requiredRate === null) {
        return plan(
          'required_rate',
          [factId(chase, 'scoreboard/requiredRate')],
          `There is no required run rate because the chase is over. ${result.text}.`,
          `The chase has finished: ${result.text}.`,
        );
      }
      return plan(
        'required_rate',
        [factId(chase, 'scoreboard/requiredRate')],
        `${chase.scoreboard.battingTeam} requires ${chase.scoreboard.requiredRate} runs per over.`,
        `The required run rate for ${chase.scoreboard.battingTeam} is ${chase.scoreboard.requiredRate}.`,
      );
    }
    if (chase.scoreboard.inningsComplete) {
      return plan(
        'chase',
        [factId(chase, 'scoreboard/target'), factId(chase, 'scoreboard/runs'), factId(chase, 'scoreboard/wickets')],
        `The target was ${target} runs. ${result.text}.`,
        `${result.text}. The chase target was ${target} runs.`,
      );
    }
    return plan(
      'chase',
      [factId(chase, 'scoreboard/target'), factId(chase, 'scoreboard/runs'), factId(chase, 'scoreboard/legalBalls')],
      `The target is ${target} runs. ${result.text}.`,
      `Chasing ${target}, ${result.text}.`,
    );
  }

  // 7. Prediction leaderboard
  if (/\b(?:leaderboard|prediction leader|predictions? leader|top predictor|leading the predictions?|leading predictions?|winning the predictions?)\b/.test(q)) {
    const leader = sheet.leaderboard[0];
    return plan(
      'leaderboard',
      leader ? [`leaderboard/${leader.userId}/points`] : [],
      leader ? `${leader.name} leads the prediction leaderboard with ${leader.points} points.` : 'No predictions have been scored yet.',
      leader ? `Current prediction leader is ${leader.name} on ${leader.points} points.` : 'There are no scored predictions yet.',
    );
  }

  if (!active) return null;
  const score = active.scoreboard;

  // 8. Team-level sixes / fours / boundaries
  if (/\b(?:sixes|6s|fours|4s|boundaries)\b/.test(q)) {
    if (team && scoped.length > 0 && battingScopes.length === 0) return null;
    const isSixes = /\b(?:sixes|6s)\b/.test(q);
    const isFours = /\b(?:fours|4s)\b/.test(q);
    const foursTotal = score.batters.reduce((sum, b) => sum + b.fours, 0);
    const sixesTotal = score.batters.reduce((sum, b) => sum + b.sixes, 0);
    if (isSixes) {
      const ids = score.batters.filter((b) => b.sixes > 0).map((b) => factId(active, `batters/${b.name}/sixes`));
      return plan(
        'team_boundaries',
        ids.length ? ids : [factId(active, 'scoreboard/runs')],
        `${score.battingTeam} hit ${sixesTotal} six${sixesTotal === 1 ? '' : 'es'} in ${scopeLabel(active)}.`,
        `There ${sixesTotal === 1 ? 'has been' : 'have been'} ${sixesTotal} six${sixesTotal === 1 ? '' : 'es'} by ${score.battingTeam} in ${scopeLabel(active)}.`,
      );
    }
    if (isFours) {
      const ids = score.batters.filter((b) => b.fours > 0).map((b) => factId(active, `batters/${b.name}/fours`));
      return plan(
        'team_boundaries',
        ids.length ? ids : [factId(active, 'scoreboard/runs')],
        `${score.battingTeam} hit ${foursTotal} four${foursTotal === 1 ? '' : 's'} in ${scopeLabel(active)}.`,
        `There ${foursTotal === 1 ? 'has been' : 'have been'} ${foursTotal} four${foursTotal === 1 ? '' : 's'} by ${score.battingTeam} in ${scopeLabel(active)}.`,
      );
    }
    const total = foursTotal + sixesTotal;
    const ids = score.batters
      .filter((b) => b.fours > 0 || b.sixes > 0)
      .map((b) => factId(active, `batters/${b.name}/fours`));
    return plan(
      'team_boundaries',
      ids.length ? ids : [factId(active, 'scoreboard/runs')],
      `${score.battingTeam} hit ${total} boundaries (${foursTotal} fours and ${sixesTotal} sixes) in ${scopeLabel(active)}.`,
      `Boundary total for ${score.battingTeam} in ${scopeLabel(active)} is ${total}: ${foursTotal} fours and ${sixesTotal} sixes.`,
    );
  }

  // 9. Extras & extras breakdown
  if (/\b(?:extras?|extra runs?|wides?|no balls?|byes?|leg byes?)\b/.test(q)) {
    const breakdown = /\b(?:breakdown|break down|detail|details|list)\b/.test(q);
    if (breakdown) {
      const total = Object.values(active.extras).reduce((sum, value) => sum + value, 0);
      return plan(
        'extras_breakdown',
        [
          factId(active, 'extras/wide'),
          factId(active, 'extras/no_ball'),
          factId(active, 'extras/bye'),
          factId(active, 'extras/leg_bye'),
        ],
        `Extras total ${total} in ${scopeLabel(active)}: ${active.extras.wide} wide, ${active.extras.no_ball} no-ball, ${active.extras.bye} bye, ${active.extras.leg_bye} leg-bye.`,
        `In ${scopeLabel(active)}, ${total} extras break down as ${active.extras.wide} wide, ${active.extras.no_ball} no-ball, ${active.extras.bye} bye, and ${active.extras.leg_bye} leg-bye.`,
      );
    }
    const kind = /\bleg byes?\b/.test(q) ? 'leg_bye'
      : /\bno balls?\b/.test(q) ? 'no_ball'
        : /\bwides?\b/.test(q) ? 'wide'
          : /\bbyes?\b/.test(q) ? 'bye'
            : null;
    const total = kind ? active.extras[kind] : Object.values(active.extras).reduce((sum, value) => sum + value, 0);
    const label = kind ? `${kind.replace('_', '-')} runs` : 'extras';
    return plan(
      'extras',
      [factId(active, `extras/${kind ?? 'total'}`)],
      `There have been ${total} ${label} in ${scopeLabel(active)}.`,
      `${scopeLabel(active)[0]!.toUpperCase() + scopeLabel(active).slice(1)} includes ${total} ${label}.`,
    );
  }

  // 10. Current partnership
  if (/\b(?:partnership|current stand)\b/.test(q)) {
    const list = active.partnerships;
    if (!list || list.length === 0) {
      return plan('partnership', [], 'Partnership data is not recorded in this snapshot.', 'No partnership breakdown is available for this innings yet.');
    }
    const current = [...list].reverse().find((p) => p.isActive) ?? list[list.length - 1]!;
    return plan(
      'partnership',
      [factId(active, `partnership/${current.number}`)],
      `${current.batterA} and ${current.batterB} ${current.isActive ? 'have added' : 'added'} ${current.runs} run${current.runs === 1 ? '' : 's'} from ${current.balls} ball${current.balls === 1 ? '' : 's'} (${current.batterA} ${current.batterARuns}, ${current.batterB} ${current.batterBRuns}, extras ${current.extras}).`,
      `Current partnership: ${current.runs} run${current.runs === 1 ? '' : 's'} off ${current.balls} ball${current.balls === 1 ? '' : 's'} between ${current.batterA} (${current.batterARuns}) and ${current.batterB} (${current.batterBRuns}), including ${current.extras} extras.`,
    );
  }

  // 11. Last over
  if (/\blast over\b/.test(q)) {
    if (matchedAllPlayers.length > 0 || UNSUPPORTED_OVER_METRIC.test(q) || (hasBattingCue && hasBowlingCue)) return null;
    const lastOverInnings = team ? (hasBowlingCue ? bowlingScopes.at(-1) : battingScopes.at(-1)) : active;
    const lastOver = lastOverInnings?.overTotals.at(-1);
    if (!lastOverInnings || !lastOver) return null;
    return formatOverSummary(lastOverInnings, lastOver);
  }

  // 13. Fall of wickets
  if (/\b(?:fall of wickets|wickets fell)\b/.test(q)) {
    const primary = active.falls.length
      ? `${active.falls.map((fall) => `${fall.batter} fell at ${fall.runs}/${fall.wickets}`).join('; ')}.`
      : 'No wicket has fallen in this innings.';
    const alternate = active.falls.length
      ? `Wicket timeline: ${active.falls.map((fall) => `${fall.runs}/${fall.wickets} (${fall.batter})`).join(', ')}.`
      : 'The batting side has not lost a wicket yet in this innings.';
    return plan('falls', active.falls.map((fall) => factId(active, `fall/${fall.seq}`)), primary, alternate);
  }

  // 14. Recent deliveries (last ball / last N balls up to 12)
  const recentMatch = q.match(/\b(?:last ball|last delivery|last (\d+|six|twelve) balls?)\b/);
  if (recentMatch) {
    const token = recentMatch[1];
    const requestedCount = !token ? 1 : token === 'six' ? 6 : token === 'twelve' ? 12 : Number(token);
    if (requestedCount < 1 || requestedCount > 12) return null;
    const recent = active.recent.slice(-requestedCount);
    if (!recent.length) return null;
    const body = recent
      .map((row) => `${row.striker} against ${row.bowler}: ${row.totalRuns} runs${row.extrasType === 'none' ? '' : ` (${row.extrasType})`}${row.isWicket ? ', wicket' : ''}`)
      .join('; ');
    return plan('recent', recent.map((row) => factId(active, `delivery/${row.seq}`)), `${body}.`, `Recent deliveries: ${body}.`);
  }

  // 15. Scoreboard / Hindi/Hinglish score checks
  const isHinglishScore = /\b(?:abhi score kya hai|score kya hai|kitne wicket gire(?: hain)?|kitne run bane(?: hain)?)\b/.test(q);
  const scopedQuestion = team
    ? q.replace(normal(team), '').replace(/\b(?:for|of|does|have)\b/g, '').replace(/\s+/g, ' ').trim()
    : q;
  const isEnglishScore = /^(?:what (?:is|are|was|were)(?: the)?|what s(?: the)?|show(?: me)?|tell me(?: the)?|how many|current|live)?\s*(?:current |live |total |first innings? |second innings? |1st innings? |2nd innings? )?(?:score|runs|wickets|overs|run rate|crr)(?: (?:now|so far|today|are there|have fallen|have been bowled|have been scored|in the first innings?|in the second innings?|in the 1st innings?|in the 2nd innings?|right now))?$/.test(scopedQuestion);

  if (isHinglishScore || isEnglishScore) {
    const base = `${score.battingTeam} is ${score.runs}/${score.wickets} after ${score.overs} overs, with a run rate of ${score.crr}.`;
    const alt = `Score in ${scopeLabel(active)}: ${score.battingTeam} ${score.runs}/${score.wickets} (${score.overs} overs, CRR ${score.crr}).`;
    return plan(
      'score',
      [
        factId(active, 'scoreboard/runs'),
        factId(active, 'scoreboard/wickets'),
        factId(active, 'scoreboard/overs'),
        factId(active, 'scoreboard/crr'),
      ],
      base,
      alt,
    );
  }

  return null;
}

const responseSchema = z.object({
  intent: z.string().min(1),
  factIds: z.array(z.string()).max(50),
  variant: z.union([z.literal(0), z.literal(1)]),
}).strict();

export async function answerFromFacts(sheet: MatchFacts, question: string, config: AiConfig): Promise<string> {
  const answer = resolveQuestion(sheet, question);
  if (!answer) return REFUSAL;
  const result = responseSchema.safeParse(await providerJson(
    config,
    'ask',
    'Choose exactly the intended intent and select all and only its grounded fact identifiers, with variant 0 or 1. Return {"intent":"...","factIds":["..."],"variant":0}.',
    {
      question,
      match: {
        teamA: sheet.teamA,
        teamB: sheet.teamB,
        matchCycle: sheet.matchCycle,
        visibleInnings: sheet.visibleInnings,
        oversLimit: sheet.oversLimit,
        throughSeq: sheet.throughSeq,
      },
      allowed: { intent: answer.intent, factIds: answer.factIds, phraseVariants: answer.variants },
    },
  ));
  if (
    result.success
    && result.data.intent === answer.intent
    && JSON.stringify([...result.data.factIds].sort()) === JSON.stringify([...answer.factIds].sort())
  ) {
    recordValidated('ask');
    console.info('llm_validated', { operation: 'ask', cutoff: sheet.throughSeq, intent: answer.intent });
    return answer.variants[result.data.variant];
  }
  recordFallback('ask');
  return answer.variants[0];
}

export async function ask(pool: Pool, matchId: string, question: string, config: AiConfig): Promise<string> {
  return answerFromFacts(await buildMatchFactSheet(pool, matchId), question, config);
}
