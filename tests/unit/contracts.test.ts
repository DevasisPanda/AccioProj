import { describe, expect, it } from 'vitest';
import {
  AskInputSchema, AskResponseSchema, AuthResponseSchema, BallSchema, BallsResponseSchema,
  ChatInputSchema, HealthResponseSchema, LoginSchema, MatchEventSchema, PredictionInputSchema,
  PredictionSchema, SignupSchema, SimulateInputSchema, parseSince, parseLimit, parseCycle,
  PREDICTION_LOCKED, PREDICTION_DUPLICATE, CHAT_RATE_LIMITED, CHAT_MODERATION_BLOCKED,
} from '@krikbuzz/contracts';

// This fixture is deliberately literal and based on the published H05/F1 example.
const wide = {
  id: '00000000-0000-4000-8000-000000000001',
  matchId: 'demo',
  seq: 1,
  matchCycle: 1,
  innings: 1,
  overNumber: 1,
  ballInOver: 0,
  isLegal: false,
  strikerName: 'A',
  nonStrikerName: 'B',
  bowlerName: 'Z',
  runsOffBat: 0,
  extrasRuns: 1,
  extrasType: 'wide',
  totalRuns: 1,
  isWicket: false,
  wicketType: null,
  dismissedBatter: null,
  commentary: null,
  createdAt: '2026-01-01T00:00:00.000Z',
  serverTimestamp: 1767225600000,
};

const scoreboard = {
  matchCycle: 1, innings: 1, throughSeq: 1,
  battingTeam: 'India', bowlingTeam: 'Australia',
  runs: 1, wickets: 0, legalBalls: 0, overs: '0.0', crr: 0,
  target: null, requiredRate: null, inningsComplete: false, cycleComplete: false,
  batters: [], bowlers: [],
};

const wideEvent = {
  type: 'ball', matchId: 'demo', seq: 1, ball: wide, scoreboard,
  serverTimestamp: 1767225600000, nextPrediction: { matchCycle: 1, innings: 1, over: 2 },
};

describe('BASE-1 HTTP and WebSocket contracts', () => {
  it('accepts literal F1 first wide with slot zero and preserves delivery identity', () => {
    expect(BallsResponseSchema.parse({ balls: [wide] })).toEqual({ balls: [wide] });
    expect(MatchEventSchema.parse(wideEvent)).toEqual(wideEvent);
    expect(MatchEventSchema.safeParse({ ...wideEvent, seq: 2 }).success).toBe(false);
    expect(BallSchema.safeParse({ ...wide, seq: '1' }).success).toBe(false);
    expect(BallSchema.safeParse({ ...wide, seq: 1.5 }).success).toBe(false);
    expect(BallSchema.safeParse({ ...wide, seq: Number.MAX_SAFE_INTEGER + 1 }).success).toBe(false);
    expect(BallSchema.safeParse({ ...wide, ballInOver: 6 }).success).toBe(false);
    expect(BallSchema.safeParse({ ...wide, isLegal: true }).success).toBe(false);
    expect(BallSchema.safeParse({ ...wide, totalRuns: 3 }).success).toBe(false);
  });

  it('validates all six event families with discriminated types', () => {
    const events = [
      wideEvent,
      { type: 'commentary', matchId: 'demo', seq: 1, commentary: 'Z sends down a wide to A.' },
      { type: 'leaderboard', matchId: 'demo', matchCycle: 1, throughSeq: 8, leaderboard: [] },
      {
        type: 'chat', matchId: 'demo',
        message: { id: 'm1', matchId: 'demo', userId: 'u1', userName: 'Fan', text: 'Great ball!', createdAt: wide.createdAt },
      },
      {
        type: 'innings_summary', matchId: 'demo', matchCycle: 1, innings: 1,
        summary: {
          matchId: 'demo', matchCycle: 1, innings: 1, throughSeq: 14, summaryText: 'India made 12.',
          highlights: ['A made 7.', 'Z took 1 wicket.', 'Extras added 3.'], createdAt: wide.createdAt,
        },
      },
      { type: 'synced', matchId: 'demo', throughSeq: 18 },
    ];
    for (const event of events) expect(MatchEventSchema.parse(event)).toEqual(event);
    const { type: _removed, ...missingType } = wideEvent;
    expect(MatchEventSchema.safeParse(missingType).success).toBe(false);
    expect(MatchEventSchema.safeParse({ ...wideEvent, scoreboard: { ...scoreboard, throughSeq: 2 } }).success)
      .toBe(false);
  });

  it('normalizes signup fields while discarding role injection and preserving password', () => {
    expect(SignupSchema.parse({ email: ' FAN@example.com ', password: ' long pass ', name: ' Fan ', role: 'admin' }))
      .toEqual({ email: 'fan@example.com', password: ' long pass ', name: 'Fan' });
    expect(SignupSchema.safeParse({ email: 'fan@example.com', password: 'short', name: 'Fan' }).success).toBe(false);
    expect(SignupSchema.safeParse({ email: 'fan@example.com', password: 'long pass' }).success).toBe(false);
    expect(LoginSchema.parse({ email: ' FAN@example.com ', password: ' long pass ' }))
      .toEqual({ email: 'fan@example.com', password: ' long pass ' });
    expect(LoginSchema.safeParse({ email: 'fan@example.com' }).success).toBe(false);
    const user = { id: 'u1', email: 'fan@example.com', name: 'Fan', role: 'fan' };
    expect(AuthResponseSchema.parse({ token: 'jwt', user })).toEqual({ token: 'jwt', user });
    expect(AuthResponseSchema.safeParse({ token: 'jwt', user: { ...user, password_hash: 'private' } }).success)
      .toBe(false);
  });

  it('requires safe unsigned decimal query values, including omission and zero', () => {
    expect(parseSince(undefined)).toBe(0);
    expect(parseSince('0')).toBe(0);
    expect(parseSince('0003')).toBe(3);
    expect(parseSince('9007199254740991')).toBe(Number.MAX_SAFE_INTEGER);
    for (const bad of ['-3', '+3', '3.5', '1e4', '', ' 3', '3 ', '9007199254740992', ['2', '3'], 2, null]) {
      expect(() => parseSince(bad)).toThrow();
    }
    expect(parseLimit(undefined)).toBe(50);
    expect(parseLimit('100')).toBe(100);
    expect(() => parseLimit('0')).toThrow();
    expect(() => parseLimit('101')).toThrow();
    expect(parseCycle(undefined)).toBeUndefined();
    expect(parseCycle('23')).toBe(23);
    expect(() => parseCycle('0')).toThrow();
  });

  it('validates exact prediction buckets and distinction between zero points and pending', () => {
    for (const bucket of ['0-5', '6-10', '11+']) {
      expect(PredictionInputSchema.parse({ innings: 1, over: 2, bucket })).toEqual({ innings: 1, over: 2, bucket });
    }
    for (const invalid of [{ innings: '1', over: 2, bucket: '11+' },
      { innings: 1, over: 0, bucket: '11+' },
      { innings: 1, over: 2, bucket: '10+' },
      { innings: 1, over: 2, bucket: '11+', pointsAwarded: 10 }]) {
      expect(PredictionInputSchema.safeParse(invalid).success).toBe(false);
    }
    const prediction = {
      id: 'p1', matchId: 'demo', matchCycle: 1, innings: 1, over: 2, bucket: '0-5',
      status: 'scored', pointsAwarded: 0, scoredAt: wide.createdAt, createdAt: wide.createdAt,
    };
    expect(PredictionSchema.parse(prediction)).toEqual(prediction);
    expect(PredictionSchema.safeParse({ ...prediction, status: 'pending' }).success).toBe(false);
  });

  it('checks trimmed Unicode code points rather than UTF-16 code units', () => {
    expect(ChatInputSchema.parse({ text: '  Great ball!  ' })).toEqual({ text: 'Great ball!' });
    const atLimit = '🏏'.repeat(300);
    expect(ChatInputSchema.parse({ text: atLimit }).text).toBe(atLimit);
    expect(ChatInputSchema.safeParse({ text: atLimit + '🏏' }).success).toBe(false);
    expect(ChatInputSchema.safeParse({ text: '   ' }).success).toBe(false);
    expect(AskInputSchema.parse({ question: ' Top scorer? ' })).toEqual({ question: 'Top scorer?' });
    expect(AskInputSchema.safeParse({ question: 'x'.repeat(501) }).success).toBe(false);
  });

  it('enforces exact health and Ask envelopes and the prescribed error strings', () => {
    expect(HealthResponseSchema.parse({ status: 'ok' })).toEqual({ status: 'ok' });
    expect(HealthResponseSchema.safeParse({ status: 'ok', db: 'ok' }).success).toBe(false);
    expect(AskResponseSchema.parse({ answer: 'A leads with 7 runs.' })).toEqual({ answer: 'A leads with 7 runs.' });
    expect(AskResponseSchema.safeParse({ answer: 'A leads', provider: 'mock' }).success).toBe(false);
    expect(SimulateInputSchema.safeParse(undefined).success).toBe(true);
    expect(SimulateInputSchema.safeParse({}).success).toBe(true);
    expect(SimulateInputSchema.safeParse({ pause: true }).success).toBe(false);
    expect(PREDICTION_LOCKED).toBe('Predictions for this over are locked');
    expect(PREDICTION_DUPLICATE).toBe('Prediction already submitted for this over');
    expect(CHAT_RATE_LIMITED).toBe('Rate limit exceeded. Max 5 messages per 10 seconds.');
    expect(CHAT_MODERATION_BLOCKED).toBe('Message blocked by moderation');
  });
});
