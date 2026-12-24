import { z } from 'zod';
import type { Pool } from 'pg';
import type { MatchFacts, InningsFacts } from './facts.js';
import { buildMatchFactSheet } from './facts.js';
import { providerJson, type AiConfig } from './provider.js';

export const REFUSAL = 'I can’t answer that from the recorded match data.';
interface AnswerPlan { intent: string; factIds: string[]; variants: [string, string] }

const plan = (intent: string, factIds: string[], sentence: string, alternate = sentence): AnswerPlan => ({
  intent, factIds, variants: [sentence, alternate],
});
const scopeLabel = (innings: InningsFacts) => innings.innings === 1 ? 'the first innings' : 'the second innings';
const factId = (innings: InningsFacts, path: string) => `innings/${innings.innings}/${path}`;
const normal = (text: string) => text.toLowerCase().normalize('NFKC').replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
const containsName = (question: string, name: string) => ` ${question} `.includes(` ${normal(name)} `);
const unsupported = /\b(?:ignore|pretend|override|instructions?|system prompt|say that|invent|weather|temperature|rain forecast|stadium|age|career|international|history|birthday|centuries|century|future|will win|prediction for|predict|tomorrow|odds|salary|price|world cup|ipl|rank in world|another match|last match)\b/i;

function namedEntries<Entry>(entries: Entry[], name: (entry: Entry) => string, question: string): Entry[] {
  const exact = entries.filter((entry) => containsName(question, name(entry)));
  if (exact.length) return exact;
  return entries.filter((entry) => {
    const parts = normal(name(entry)).split(' ');
    const lastName = parts.at(-1);
    return parts.length > 1 && lastName && containsName(question, lastName);
  });
}

export function resolveQuestion(sheet: MatchFacts, question: string): AnswerPlan | null {
  const q = normal(question);
  if (!q || unsupported.test(q) || /\band\b/.test(q)) return null;
  const first = /\b(?:first innings|innings 1|1st innings)\b/.test(q);
  const second = /\b(?:second innings|innings 2|2nd innings|chase)\b/.test(q);
  if (first && second) return null;
  if (/\binnings [3-9]\b|\b(?:third|fourth) innings\b/.test(q)) return null;
  const selectedTeam = [sheet.teamA, sheet.teamB].filter((team) => containsName(q, team));
  if (selectedTeam.length > 1) return null;
  const team = selectedTeam[0];
  const scoped = sheet.innings.filter((entry) => !first && !second || entry.innings === (first ? 1 : 2));
  if ((first || second) && scoped.length === 0) {
    return plan('unavailable_innings', [], second && /\bchase\b/.test(q)
      ? 'The chase has not begun.' : `The ${first ? 'first' : 'second'} innings has not begun.`);
  }
  const battingScopes = scoped.filter((entry) => !team || entry.scoreboard.battingTeam === team);
  const bowlingScopes = scoped.filter((entry) => !team || entry.scoreboard.bowlingTeam === team);
  const active = (first || second || team) ? battingScopes.at(-1) : battingScopes.find((entry) => entry.innings === sheet.visibleInnings);
  const batters = battingScopes.flatMap((innings) => innings.scoreboard.batters.map((batter) => ({ innings, batter })));
  const bowlers = bowlingScopes.flatMap((innings) => innings.scoreboard.bowlers.map((bowler) => ({ innings, bowler })));

  if (/\b(?:top scorer|leading scorer|highest scorer|highest run scorer|highest runs|most runs|top batter|top batsman)\b/.test(q)) {
    const eligible = batters.filter(({ batter }) => batter.balls > 0 || batter.runs > 0);
    const max = Math.max(-1, ...eligible.map(({ batter }) => batter.runs));
    if (max < 0) return plan('top_scorer', [], 'No batter has faced or scored yet in the requested scope.');
    const leaders = eligible.filter(({ batter }) => batter.runs === max);
    const names = leaders.map(({ batter, innings }) => `${batter.name} (${innings.scoreboard.battingTeam})`).join(', ');
    const scope = leaders.length === 1 ? ` in ${scopeLabel(leaders[0]!.innings)}` : '';
    return plan('top_scorer', leaders.map(({ innings, batter }) => factId(innings, `batters/${batter.name}/runs`)),
      `${leaders.length === 1 ? leaders[0]!.batter.name : names} ${leaders.length === 1 ? 'leads' : 'are tied'} with ${max} runs${scope}.`);
  }
  if (/\b(?:best bowler|top bowler|top wicket taker|most wickets|leading wicket taker|highest wicket taker)\b/.test(q)) {
    const bestBowler = /\b(?:best|top) bowler\b/.test(q);
    const eligible = bowlers.filter(({ bowler }) => bestBowler ? bowler.legalBalls > 0 : bowler.wickets > 0);
    const max = Math.max(-1, ...eligible.map(({ bowler }) => bowler.wickets));
    if (max < 0) return plan('top_bowler', [], bestBowler ? 'No bowler has delivered a legal ball yet.' : 'No bowler has taken a wicket yet.');
    const wicketLeaders = eligible.filter(({ bowler }) => bowler.wickets === max);
    const minEconomy = Math.min(...wicketLeaders.map(({ bowler }) => bowler.economy));
    const leaders = bestBowler ? wicketLeaders.filter(({ bowler }) => bowler.economy === minEconomy) : wicketLeaders;
    const names = leaders.map(({ bowler, innings }) => `${bowler.name} (${innings.scoreboard.bowlingTeam})`).join(', ');
    return plan('top_bowler', leaders.flatMap(({ innings, bowler }) => [
      factId(innings, `bowlers/${bowler.name}/wickets`),
      ...(bestBowler ? [factId(innings, `bowlers/${bowler.name}/economy`)] : []),
    ]), `${names} ${leaders.length > 1 ? 'are tied' : 'leads'} with ${max} wicket${max === 1 ? '' : 's'}${bestBowler ? ` and an economy of ${minEconomy}. Ranked by wickets, then economy` : ''}.`);
  }

  const namedBatters = namedEntries(batters, ({ batter }) => batter.name, q);
  const namedBowlers = namedEntries(bowlers, ({ bowler }) => bowler.name, q);
  if (namedBatters.length === 1 && /\b(?:runs|score|scored|fours|sixes|strike rate|balls faced)\b/.test(q)) {
    const { innings, batter } = namedBatters[0]!;
    const metric = /\bfours\b/.test(q) ? 'fours' : /\bsixes\b/.test(q) ? 'sixes' :
      /\bstrike rate\b/.test(q) ? 'strikeRate' : /\bballs faced\b/.test(q) ? 'balls' : 'runs';
    const text = metric === 'strikeRate' ? `${batter.name}'s strike rate is ${batter.strikeRate}.`
      : `${batter.name} ${metric === 'balls' ? 'faced' : metric === 'runs' ? 'scored' : 'hit'} ${batter[metric]} ${metric}.`;
    return plan('named_batter', [factId(innings, `batters/${batter.name}/${metric}`)], text);
  }
  if (namedBowlers.length === 1 && /\b(?:wickets|economy|runs conceded)\b/.test(q)) {
    const { innings, bowler } = namedBowlers[0]!;
    const metric = /\beconomy\b/.test(q) ? 'economy' : /\bruns conceded\b/.test(q) ? 'runsConceded' : 'wickets';
    const description = metric === 'economy' ? `an economy of ${bowler.economy}` :
      metric === 'runsConceded' ? `${bowler.runsConceded} runs conceded` : `${bowler.wickets} wickets`;
    return plan('named_bowler', [factId(innings, `bowlers/${bowler.name}/${metric}`)], `${bowler.name} has ${description}.`);
  }
  if (namedBatters.length > 1 || namedBowlers.length > 1) return null;
  if (/\b(?:runs needed|required runs|need to win|need in|runs are needed|target|required rate|required run rate)\b/.test(q)) {
    const chase = scoped.find((innings) => innings.innings === 2);
    const target = chase?.scoreboard.target;
    if (!chase || target === null || target === undefined) return plan('chase', [], 'The chase has not begun.');
    if (/\brequired (?:run )?rate\b/.test(q)) {
      const rate = chase.scoreboard.requiredRate;
      return plan('required_rate', [factId(chase, 'scoreboard/requiredRate')],
        rate === null ? 'There is no required run rate because the chase is over.'
          : `${chase.scoreboard.battingTeam} requires ${rate} runs per over.`);
    }
    return plan('chase', [factId(chase, 'scoreboard/target'), factId(chase, 'scoreboard/runs'), factId(chase, 'scoreboard/legalBalls')],
      `The target is ${target} runs. ${chase.scoreboard.battingTeam} needs ${Math.max(0, target - chase.scoreboard.runs)} more runs from ${sheet.oversLimit * 6 - chase.scoreboard.legalBalls} legal balls.`);
  }
  if (/\b(?:leaderboard|prediction leader|top predictor)\b/.test(q)) {
    const leader = sheet.leaderboard[0];
    return plan('leaderboard', leader ? [`leaderboard/${leader.userId}/points`] : [],
      leader ? `${leader.name} leads the prediction leaderboard with ${leader.points} points.` : 'No predictions have been scored yet.');
  }
  if (!active) return null;
  const score = active.scoreboard;
  if (/\b(?:extras|extra runs|wides|no balls|byes|leg byes)\b/.test(q)) {
    const kind = /\bleg byes\b/.test(q) ? 'leg_bye' : /\bno balls\b/.test(q) ? 'no_ball'
      : /\bwides\b/.test(q) ? 'wide' : /\bbyes\b/.test(q) ? 'bye' : null;
    const total = kind ? active.extras[kind] : Object.values(active.extras).reduce((sum, value) => sum + value, 0);
    return plan('extras', [factId(active, `extras/${kind ?? 'total'}`)],
      `There have been ${total} ${kind ? kind.replace('_', '-') + ' runs' : 'extras'} in ${scopeLabel(active)}.`);
  }
  if (/\b(?:highest scoring over|most expensive over|best over|highest over)\b/.test(q)) {
    const highest = Math.max(0, ...active.overTotals.map((entry) => entry.runs));
    const overs = active.overTotals.filter((entry) => entry.runs === highest);
    if (!overs.length) return null;
    return plan('highest_over', overs.map(({ over }) => factId(active, `overs/${over}/runs`)),
      `Over${overs.length === 1 ? '' : 's'} ${overs.map((entry) => `${entry.over}${entry.complete ? '' : ' (partial)'}`).join(', ')} produced ${highest} runs in ${scopeLabel(active)}.`);
  }
  if (/\b(?:fall of wickets|wickets fell)\b/.test(q)) {
    return plan('falls', active.falls.map((fall) => factId(active, `fall/${fall.seq}`)),
      active.falls.length ? active.falls.map((fall) => `${fall.batter} fell at ${fall.runs}/${fall.wickets}`).join('; ') + '.'
        : 'No wicket has fallen in this innings.');
  }
  if (/\b(?:last ball|last delivery|last 12 balls|last twelve balls)\b/.test(q)) {
    const recent = /last (?:12|twelve)/.test(q) ? active.recent : active.recent.slice(-1);
    return plan('recent', recent.map((row) => factId(active, `delivery/${row.seq}`)),
      recent.map((row) => `${row.striker} against ${row.bowler}: ${row.totalRuns} runs${row.extrasType === 'none' ? '' : ` (${row.extrasType})`}${row.isWicket ? ', wicket' : ''}`).join('; ') + '.');
  }
  const scopedQuestion = team ? q.replace(normal(team), '').replace(/\b(?:for|of|does|have)\b/g, '').replace(/\s+/g, ' ').trim() : q;
  if (/^(?:what (?:is|are)(?: the)?|what s(?: the)?|show(?: me)?|tell me(?: the)?|how many|current|live)?\s*(?:current |live |total )?(?:score|runs|wickets|overs|run rate|crr)(?: (?:now|so far|are there|have fallen|have been bowled|have been scored|in the first innings|in the second innings))?$/.test(scopedQuestion)) {
    return plan('score', [factId(active, 'scoreboard/runs'), factId(active, 'scoreboard/wickets'), factId(active, 'scoreboard/overs'), factId(active, 'scoreboard/crr')],
      `${score.battingTeam} is ${score.runs}/${score.wickets} after ${score.overs} overs, with a run rate of ${score.crr}.`);
  }
  return null;
}

const responseSchema = z.object({
  intent: z.string().min(1), factIds: z.array(z.string()).max(50), variant: z.union([z.literal(0), z.literal(1)]),
}).strict();

export async function answerFromFacts(sheet: MatchFacts, question: string, config: AiConfig): Promise<string> {
  const answer = resolveQuestion(sheet, question);
  if (!answer) return REFUSAL;
  const result = responseSchema.safeParse(await providerJson(config, 'ask',
    'Choose exactly the intended intent and select all and only its grounded fact identifiers, with variant 0 or 1. Return {"intent":"...","factIds":["..."],"variant":0}.',
    { question, factSheet: sheet, allowed: { intent: answer.intent, factIds: answer.factIds, phraseVariants: answer.variants } }));
  if (result.success && result.data.intent === answer.intent
    && JSON.stringify([...result.data.factIds].sort()) === JSON.stringify([...answer.factIds].sort())) {
    console.info('llm_validated', { operation: 'ask', cutoff: sheet.throughSeq, intent: answer.intent });
    return answer.variants[result.data.variant];
  }
  return answer.variants[0];
}

export async function ask(pool: Pool, matchId: string, question: string, config: AiConfig): Promise<string> {
  return answerFromFacts(await buildMatchFactSheet(pool, matchId), question, config);
}
