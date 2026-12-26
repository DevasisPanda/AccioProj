import { z } from 'zod';
import { getMatchResult } from '@krikbuzz/cricket';
import { recordFallback, recordValidated } from './budget.js';
import type { InningsFacts } from './facts.js';
import { providerJson, type AiConfig } from './provider.js';
import type { AiSource } from './commentary.js';

interface HighlightCandidate {
  id: string;
  text: string;
}

export async function summarizeInnings(
  facts: InningsFacts,
  config: AiConfig,
  oversLimit?: number,
): Promise<{ summaryText: string; highlights: string[]; source: AiSource }> {
  const score = facts.scoreboard;
  const terminalResult = score.innings === 2 && score.inningsComplete
    ? getMatchResult(score, oversLimit ?? Math.max(Math.ceil(score.legalBalls / 6), 1))
    : null;
  const summaryText = terminalResult
    ? `${score.battingTeam} finished on ${score.runs}/${score.wickets} after ${score.overs} overs. ${terminalResult.text}.`
    : `${score.battingTeam} finished on ${score.runs}/${score.wickets} after ${score.overs} overs.`;

  const candidates: HighlightCandidate[] = [];
  const seenTexts = new Set<string>();
  const addCandidate = (id: string, text: string): void => {
    if (seenTexts.has(text)) return;
    seenTexts.add(text);
    candidates.push({ id, text });
  };

  if (terminalResult && terminalResult.status !== 'in_progress' && terminalResult.status !== 'innings_complete') {
    addCandidate('result', `${terminalResult.text}.`);
  }

  const topBatter = [...score.batters]
    .sort((a, b) => b.runs - a.runs || a.balls - b.balls || a.name.localeCompare(b.name))
    .find((batter) => batter.balls > 0 || batter.runs > 0);
  if (topBatter) {
    addCandidate(
      'top',
      `${topBatter.name} scored ${topBatter.runs} run${topBatter.runs === 1 ? '' : 's'} from ${topBatter.balls} ball${topBatter.balls === 1 ? '' : 's'}.`,
    );
  }

  const bestBowler = [...score.bowlers]
    .filter((bowler) => bowler.wickets > 0)
    .sort((a, b) => b.wickets - a.wickets || a.economy - b.economy || a.name.localeCompare(b.name))[0];
  if (bestBowler) {
    addCandidate(
      'best_bowler',
      `${bestBowler.name} took ${bestBowler.wickets} wicket${bestBowler.wickets === 1 ? '' : 's'} for ${bestBowler.runsConceded} run${bestBowler.runsConceded === 1 ? '' : 's'} in ${bestBowler.overs} overs.`,
    );
  }

  const bestOver = [...facts.overTotals].sort((a, b) => b.runs - a.runs || a.over - b.over)[0];
  if (bestOver) {
    addCandidate(
      'over',
      `Over ${bestOver.over} produced ${bestOver.runs} run${bestOver.runs === 1 ? '' : 's'}${bestOver.complete ? '' : ' (partial)'}.`,
    );
  }

  const wicketClusterOver = [...facts.overTotals]
    .filter((entry) => (entry.wickets ?? 0) >= 2)
    .sort((a, b) => (b.wickets ?? 0) - (a.wickets ?? 0) || a.over - b.over)[0];
  if (wicketClusterOver) {
    addCandidate(
      'wicket_cluster',
      `${wicketClusterOver.wickets} wickets fell in over ${wicketClusterOver.over}.`,
    );
  }

  const totalFours = score.batters.reduce((sum, batter) => sum + batter.fours, 0);
  const totalSixes = score.batters.reduce((sum, batter) => sum + batter.sixes, 0);
  if (totalFours + totalSixes > 0) {
    addCandidate(
      'boundaries',
      `${score.battingTeam} struck ${totalFours} four${totalFours === 1 ? '' : 's'} and ${totalSixes} six${totalSixes === 1 ? '' : 'es'}.`,
    );
  }

  const totalExtras = Object.values(facts.extras).reduce((sum, value) => sum + value, 0);
  if (totalExtras > 0) {
    addCandidate(
      'extras',
      `${totalExtras} extra${totalExtras === 1 ? '' : 's'} conceded in the innings.`,
    );
  }

  // Guaranteed distinct baseline candidates for short, 0-wicket, or 0-ball innings.
  addCandidate('total', `${score.battingTeam} scored ${score.runs} runs.`);
  addCandidate('wickets', `${score.wickets} wicket${score.wickets === 1 ? '' : 's'} fell in the innings.`);
  addCandidate('deliveries', `${score.legalBalls} legal deliveries were bowled.`);

  const response = z.object({ highlightIds: z.array(z.string()).length(3) }).strict().safeParse(
    await providerJson(
      config,
      'summary',
      'Choose exactly three distinct highlight IDs from the grounded list. Return {"highlightIds":["...","...","..."]}.',
      {
        innings: facts.innings,
        score: {
          battingTeam: score.battingTeam,
          bowlingTeam: score.bowlingTeam,
          runs: score.runs,
          wickets: score.wickets,
          overs: score.overs,
          legalBalls: score.legalBalls,
          target: score.target,
          inningsComplete: score.inningsComplete,
          cycleComplete: score.cycleComplete,
        },
        allowedHighlights: candidates,
        summaryText,
      },
    ),
  );
  if (response.success && new Set(response.data.highlightIds).size === 3) {
    const selected = response.data.highlightIds.map((id) => candidates.find((candidate) => candidate.id === id));
    if (selected.every((entry) => entry !== undefined)) {
      recordValidated('summary');
      return { summaryText, highlights: selected.map((entry) => entry!.text), source: 'model' };
    }
  }
  recordFallback('summary');
  return { summaryText, highlights: candidates.slice(0, 3).map((candidate) => candidate.text), source: 'fallback' };
}
