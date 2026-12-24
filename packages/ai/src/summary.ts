import { z } from 'zod';
import type { InningsFacts } from './facts.js';
import { providerJson, type AiConfig } from './provider.js';
import type { AiSource } from './commentary.js';

export async function summarizeInnings(facts: InningsFacts, config: AiConfig):
Promise<{ summaryText: string; highlights: string[]; source: AiSource }> {
  const score = facts.scoreboard;
  const summaryText = `${score.battingTeam} finished on ${score.runs}/${score.wickets} after ${score.overs} overs.`;
  const candidates = [
    { id: 'total', text: `${score.battingTeam} scored ${score.runs} runs.` },
    { id: 'wickets', text: `${score.wickets} wicket${score.wickets === 1 ? '' : 's'} fell in the innings.` },
    { id: 'deliveries', text: `${score.legalBalls} legal deliveries were bowled.` },
  ];
  const top = [...score.batters].sort((a, b) => b.runs - a.runs).find((batter) => batter.balls > 0 || batter.runs > 0);
  if (top) candidates.unshift({ id: 'top', text: `${top.name} scored ${top.runs} runs from ${top.balls} balls.` });
  const best = [...facts.overTotals].sort((a, b) => b.runs - a.runs)[0];
  if (best) candidates.unshift({ id: 'over', text: `Over ${best.over} produced ${best.runs} runs.` });
  const response = z.object({ highlightIds: z.array(z.string()).length(3) }).strict().safeParse(
    await providerJson(config, 'summary',
      'Choose exactly three distinct highlight IDs from the grounded list. Return {"highlightIds":["...","...","..."]}.',
      { facts, allowedHighlights: candidates, summaryText }));
  if (response.success && new Set(response.data.highlightIds).size === 3) {
    const selected = response.data.highlightIds.map((id) => candidates.find((candidate) => candidate.id === id));
    if (selected.every((entry) => entry !== undefined)) {
      return { summaryText, highlights: selected.map((entry) => entry!.text), source: 'model' };
    }
  }
  return { summaryText, highlights: candidates.slice(0, 3).map((candidate) => candidate.text), source: 'fallback' };
}
