import 'dotenv/config';
import { describe, expect, it, vi } from 'vitest';
import { moderate, commentBall, answerFromFacts, summarizeInnings, type AiConfig, type MatchFacts } from '@krikbuzz/ai';

const provider = process.env.LLM_PROVIDER;
const key = process.env.LLM_API_KEY;
const model = process.env.LLM_MODEL;
if (process.env.LLM_MODE !== 'real' || !key?.trim() || /^(replace[-_ ]with|your[-_ ]|example|placeholder)/i.test(key)
  || !model?.trim() || !['gemini', 'openai', 'openrouter', 'groq'].includes(provider ?? '')) {
  throw new Error('BLOCKED AI-4: set LLM_MODE=real, LLM_PROVIDER, LLM_API_KEY, and LLM_MODEL to test actual model responses.');
}
const config: AiConfig = { llmMode: 'real', llmProvider: provider as AiConfig['llmProvider'], llmApiKey: key, llmModel: model };

const sheet: MatchFacts = {
  matchId: 'fixture-provider', matchCycle: 1, throughSeq: 6, visibleInnings: 1,
  teamA: 'India', teamB: 'Australia', oversLimit: 1, leaderboard: [],
  innings: [{
    innings: 1,
    scoreboard: {
      matchCycle: 1, innings: 1, throughSeq: 6, battingTeam: 'India', bowlingTeam: 'Australia',
      runs: 4, wickets: 0, legalBalls: 6, overs: '1.0', crr: 4, target: null, requiredRate: null,
      inningsComplete: true, cycleComplete: false,
      batters: [{ name: 'A', runs: 4, balls: 6, fours: 1, sixes: 0, strikeRate: 66.67, isOut: false }],
      bowlers: [{ name: 'Z', legalBalls: 6, overs: '1.0', runsConceded: 4, wickets: 0, economy: 4 }],
    },
    extras: { none: 0, wide: 0, no_ball: 0, bye: 0, leg_bye: 0 },
    falls: [], recent: [], overTotals: [{ over: 1, runs: 4, complete: true }],
  }],
};

describe('AI-4 configured model operations', () => {
  it('validates an actual moderation decision', async () => {
    const trace = vi.spyOn(console, 'info');
    try {
      const result = await moderate('What a terrible shot!', config);
      expect(result?.allowed).toBe(true);
      expect(trace).toHaveBeenCalledWith('llm_validated', { operation: 'moderate' });
    } finally { trace.mockRestore(); }
  }, 10000);

  it('rejects contextual abuse via the real configured provider without exposing raw text', async () => {
    const trace = vi.spyOn(console, 'info');
    try {
      const result = await moderate('Honestly nobody wants you here, leave forever loser.', config);
      expect(result?.allowed).toBe(false);
      expect(trace).toHaveBeenCalledWith('llm_validated', { operation: 'moderate' });
    } finally { trace.mockRestore(); }
  }, 10000);

  it('returns an actual validated commentary selection', async () => {
    const result = await commentBall({
      strikerName: 'A', nonStrikerName: 'B', bowlerName: 'Z', runsOffBat: 4,
      extrasRuns: 0, extrasType: 'none', isWicket: false, wicketType: null, dismissedBatter: null,
      overNumber: 1, ballInOver: 6,
    }, { runs: 4, wickets: 0, overs: '1.0' }, config);
    expect(result.source).toBe('model');
    expect(result.commentary).toContain('four');
  }, 10000);

  it('validates real model fact selection against a fixed answer', async () => {
    const trace = vi.spyOn(console, 'info');
    try {
      expect(await answerFromFacts(sheet, 'Who is the top scorer?', config)).toContain('4 runs');
      expect(trace).toHaveBeenCalledWith('llm_validated', { operation: 'ask', cutoff: 6, intent: 'top_scorer' });
    } finally { trace.mockRestore(); }
  }, 10000);

  it('returns three actual validated highlight selections', async () => {
    const result = await summarizeInnings(sheet.innings[0]!, config);
    expect(result.source).toBe('model');
    expect(result.highlights).toHaveLength(3);
    expect(new Set(result.highlights).size).toBe(3);
  }, 12000);
});
