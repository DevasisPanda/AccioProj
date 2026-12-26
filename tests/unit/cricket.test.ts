import { describe, expect, it } from 'vitest';
import {
  initialState, applyDelivery, computeScorecard, generateDelivery, getNextPrediction, prepareNextDelivery,
  getMatchResult, computeExtras, computeFallOfWickets, computePartnerships, computeOverTotals,
  computeScoringMix, predictNextCrease, advanceInningsScorecard,
  type Delivery, type MatchContext,
} from '@krikbuzz/cricket';
import { BallSchema, ScoreboardSchema, type Ball, type InningsScorecardResponse } from '@krikbuzz/contracts';

const context: MatchContext = {
  matchId: 'demo', teamA: 'India', teamB: 'Australia', oversLimit: 2,
  rosterA: Array.from('ABCDEFGHIJK', (name) => ({ name, canBowl: true })),
  rosterB: Array.from('ZYXWVUTSRQP', (name) => ({ name, canBowl: true })),
};

function firstOverDelivery(
  seq: number, strikerName: string, nonStrikerName: string, ballInOver: number,
  runsOffBat: number, extrasRuns: number, extrasType: Delivery['extrasType'],
  wicketType: Delivery['wicketType'] = null,
): Delivery {
  return {
    matchId: 'demo', seq, matchCycle: 1, innings: 1, overNumber: 1, ballInOver,
    isLegal: extrasType !== 'wide' && extrasType !== 'no_ball', strikerName, nonStrikerName, bowlerName: 'Z',
    runsOffBat, extrasRuns, extrasType, totalRuns: runsOffBat + extrasRuns,
    isWicket: wicketType !== null, wicketType, dismissedBatter: wicketType ? strikerName : null,
  };
}

// F1 uses a literal delivery ordering, participants, and independently calculated scoreboard prefixes.
const firstOver: Delivery[] = [
  firstOverDelivery(1, 'A', 'B', 0, 0, 1, 'wide'),
  firstOverDelivery(2, 'A', 'B', 1, 4, 0, 'none'),
  firstOverDelivery(3, 'A', 'B', 1, 2, 1, 'no_ball'),
  firstOverDelivery(4, 'A', 'B', 2, 1, 0, 'none'),
  firstOverDelivery(5, 'B', 'A', 3, 0, 1, 'bye'),
  firstOverDelivery(6, 'A', 'B', 4, 0, 0, 'none'),
  firstOverDelivery(7, 'A', 'B', 5, 0, 0, 'none', 'bowled'),
  firstOverDelivery(8, 'C', 'B', 6, 2, 0, 'none'),
];

const f1Expected = [
  [1, 0, 0, '0.0', 0], [5, 0, 1, '0.1', 30], [8, 0, 1, '0.1', 48],
  [9, 0, 2, '0.2', 27], [10, 0, 3, '0.3', 20], [10, 0, 4, '0.4', 15],
  [10, 1, 5, '0.5', 12], [12, 1, 6, '1.0', 12],
] as const;

describe('SCORE-1 cricket delivery accounting', () => {
  it('builds the empty scoreboard and slot without using clock or storage', () => {
    const state = initialState(context);
    expect(state.scoreboard).toMatchObject({ runs: 0, wickets: 0, legalBalls: 0, overs: '0.0', crr: 0, target: null });
    expect(getNextPrediction(state)).toEqual({ matchCycle: 1, innings: 1, over: 1 });
    expect(ScoreboardSchema.parse(state.scoreboard)).toEqual(state.scoreboard);
  });

  it('agrees with every F1 prefix and only closes the over on the sixth legal ball', () => {
    let state = initialState(context);
    for (const [index, ball] of firstOver.entries()) {
      const before = JSON.stringify(state);
      const transition = applyDelivery(state, ball);
      const score = transition.scoreboard;
      expect([score.runs, score.wickets, score.legalBalls, score.overs, score.crr]).toEqual(f1Expected[index]);
      expect(transition.overComplete).toBe(index === 7);
      expect(transition.actualOverRuns).toBe(score.runs);
      expect(transition.nextPrediction).toEqual({ matchCycle: 1, innings: 1, over: 2 });
      expect(computeScorecard(firstOver.slice(0, index + 1), context)).toEqual(score);
      expect(JSON.stringify(state)).toBe(before);
      state = transition.state;
      expect(ScoreboardSchema.parse(score)).toEqual(score);
    }
    expect(state.scoreboard.batters).toEqual([
      { name: 'A', runs: 7, balls: 5, fours: 1, sixes: 0, strikeRate: 140, isOut: true },
      { name: 'B', runs: 0, balls: 1, fours: 0, sixes: 0, strikeRate: 0, isOut: false },
      { name: 'C', runs: 2, balls: 1, fours: 0, sixes: 0, strikeRate: 200, isOut: false },
    ]);
    expect(state.scoreboard.bowlers).toEqual([
      { name: 'Z', legalBalls: 6, overs: '1.0', runsConceded: 11, wickets: 1, economy: 11 },
    ]);
    expect(state.strikerName).toBe('B');
    expect(state.bowlerName).toBe('Y');
    expect(state.extras).toEqual({ none: 0, wide: 1, no_ball: 1, bye: 1, leg_bye: 0 });
  });

  it('supports consecutive no-balls, byes and a run-out with one completed run', () => {
    const balls: Delivery[] = [
      firstOverDelivery(1, 'A', 'B', 0, 6, 1, 'no_ball'),
      firstOverDelivery(2, 'A', 'B', 0, 0, 1, 'no_ball'),
      firstOverDelivery(3, 'A', 'B', 1, 0, 1, 'leg_bye'),
      firstOverDelivery(4, 'B', 'A', 2, 1, 0, 'none', 'run_out'),
    ];
    let state = initialState(context);
    for (const ball of balls) state = applyDelivery(state, ball).state;
    expect(state.scoreboard).toMatchObject({ runs: 10, wickets: 1, legalBalls: 2, overs: '0.2', crr: 30 });
    expect(state.scoreboard.batters.find((batter) => batter.name === 'A')).toEqual({
      name: 'A', runs: 6, balls: 3, fours: 0, sixes: 1, strikeRate: 200, isOut: false,
    });
    expect(state.scoreboard.batters.find((batter) => batter.name === 'B')?.isOut).toBe(true);
    expect(state.scoreboard.bowlers[0]).toMatchObject({ runsConceded: 9, wickets: 0, legalBalls: 2 });
    expect([state.strikerName, state.nonStrikerName]).toEqual(['A', 'C']);
  });

  it('rejects invalid participants, sequence, extras, slot, total and dismissal', () => {
    const state = initialState(context);
    for (const change of [
      { seq: 2 }, { ballInOver: 1 }, { strikerName: 'C' }, { extrasRuns: 0 },
      { totalRuns: 5 }, { wicketType: 'caught' as const }, { isLegal: true },
    ]) {
      expect(() => applyDelivery(state, { ...firstOver[0]!, ...change })).toThrow(/Invalid delivery demo/);
    }
  });
});

describe('SCORE-2 innings and cycle lifecycle', () => {
  it('closes F2 on an illegal chase delivery and continues with the next sequence', () => {
    let state = initialState(context);
    for (const ball of firstOver) state = applyDelivery(state, ball).state;
    const dots: Delivery[] = Array.from({ length: 6 }, (_, index) => ({
      ...firstOverDelivery(9 + index, 'B', 'C', index + 1, 0, 0, 'none'), overNumber: 2, bowlerName: 'Y',
    }));
    for (const [index, ball] of dots.entries()) {
      const transition = applyDelivery(state, ball);
      expect(transition.inningsComplete).toBe(index === 5);
      expect(transition.overComplete).toBe(index === 5);
      expect(transition.cycleComplete).toBe(false);
      state = transition.state;
    }
    expect(state.scoreboard).toMatchObject({ innings: 1, throughSeq: 14, runs: 12, overs: '2.0' });
    expect(getNextPrediction(state)).toEqual({ matchCycle: 1, innings: 2, over: 1 });

    const chase: Delivery[] = [
      { ...firstOverDelivery(15, 'Z', 'Y', 1, 6, 0, 'none'), innings: 2, bowlerName: 'A' },
      { ...firstOverDelivery(16, 'Z', 'Y', 2, 4, 0, 'none'), innings: 2, bowlerName: 'A' },
      { ...firstOverDelivery(17, 'Z', 'Y', 3, 2, 0, 'none'), innings: 2, bowlerName: 'A' },
      { ...firstOverDelivery(18, 'Z', 'Y', 3, 0, 1, 'wide'), innings: 2, bowlerName: 'A' },
    ];
    expect(prepareNextDelivery(state).scoreboard.target).toBe(13);
    for (const [index, ball] of chase.entries()) {
      const transition = applyDelivery(state, ball);
      state = transition.state;
      if (index === 2) expect(transition.scoreboard.requiredRate).toBe(0.67);
      expect(transition.overComplete).toBe(index === 3);
      expect(transition.inningsComplete).toBe(index === 3);
      expect(transition.cycleComplete).toBe(index === 3);
      if (index === 3) expect(transition.actualOverRuns).toBe(13);
    }
    expect(state.firstInnings?.runs).toBe(12);
    expect(state.scoreboard).toMatchObject({ runs: 13, innings: 2, throughSeq: 18, legalBalls: 3, overs: '0.3', requiredRate: 0 });
    expect(getNextPrediction(state)).toEqual({ matchCycle: 2, innings: 1, over: 1 });
    const next = generateDelivery(state, () => 0);
    expect(next).toMatchObject({ seq: 19, matchCycle: 2, innings: 1, strikerName: 'A' });
    const result = applyDelivery(state, next).state;
    expect(result.scoreboard).toMatchObject({ runs: 0, wickets: 0, overs: '0.1', target: null, matchCycle: 2 });
    expect(result.firstInnings).toBeNull();
    expect(computeScorecard([...firstOver, ...dots, ...chase, next], context)).toEqual(result.scoreboard);
    expect(computeScorecard([next], context)).toEqual(result.scoreboard);
  });

  it('closes innings on the tenth wicket, never selecting a dismissed player again', () => {
    let state = initialState({ ...context, oversLimit: 20 });
    const dismissed = new Set<string>();
    for (let index = 0; index < 10; index += 1) {
      const ball = generateDelivery(state, () => 0.95);
      expect(dismissed.has(ball.strikerName)).toBe(false);
      dismissed.add(ball.strikerName);
      const transition = applyDelivery(state, ball);
      expect(transition.inningsComplete).toBe(index === 9);
      state = transition.state;
    }
    expect(state.scoreboard).toMatchObject({ wickets: 10, runs: 0, legalBalls: 10 });
    const next = generateDelivery(state, () => 0);
    expect(next).toMatchObject({ seq: 11, innings: 2, strikerName: 'Z' });
  });

  it('closes a tie and a winning sixth ball exactly once', () => {
    const oneOver = { ...context, oversLimit: 1 };
    for (const targetWin of [false, true]) {
      let state = initialState(oneOver);
      for (let index = 0; index < 6; index += 1) {
        state = applyDelivery(state, generateDelivery(state, () => 0)).state;
      }
      expect(state.scoreboard.inningsComplete).toBe(true);
      for (let index = 0; index < 6; index += 1) {
        const rng = targetWin && index === 5 ? () => 0.45 : () => 0;
        const transition = applyDelivery(state, generateDelivery(state, rng));
        state = transition.state;
        expect(transition.inningsComplete).toBe(index === 5);
        expect(transition.cycleComplete).toBe(index === 5);
        expect(transition.overComplete).toBe(index === 5);
      }
      expect(state.scoreboard.runs).toBe(targetWin ? 1 : 0);
      expect(state.scoreboard.requiredRate).toBe(targetWin ? 0 : null);
    }
  });
});

describe('SIM-1 simulator', () => {
  it('maps every weighted ticket once and produces wire-compatible deliveries', () => {
    const state = initialState(context);
    const counts: Record<string, number> = {};
    for (let ticket = 0; ticket < 100; ticket += 1) {
      const ball = generateDelivery(state, () => (ticket + 0.5) / 100);
      const key = ball.isWicket ? 'wicket' : ball.extrasType !== 'none' ? ball.extrasType : String(ball.runsOffBat);
      counts[key] = (counts[key] ?? 0) + 1;
      expect(BallSchema.safeParse({ ...ball, id: String(ticket), commentary: null,
        createdAt: '2026-01-01T00:00:00.000Z', serverTimestamp: 1767225600000 }).success).toBe(true);
      expect(() => applyDelivery(state, ball)).not.toThrow();
    }
    expect(counts).toEqual({ '0': 29, '1': 31, '2': 10, '3': 2, '4': 11, '6': 5,
      wide: 4, no_ball: 2, wicket: 4, bye: 1, leg_bye: 1 });
  });

  it('rotates at least five eligible bowlers through twenty legal overs', () => {
    const fiveBowlerContext = {
      ...context,
      oversLimit: 20,
      rosterB: context.rosterB.map((player, index) => ({ ...player, canBowl: index < 5 })),
    };
    let state = initialState(fiveBowlerContext);
    for (let index = 0; index < 120; index += 1) {
      state = applyDelivery(state, generateDelivery(state, () => 0)).state;
    }
    expect(state.scoreboard).toMatchObject({ throughSeq: 120, overs: '20.0', inningsComplete: true });
    expect(state.scoreboard.bowlers.map((bowler) => [bowler.name, bowler.legalBalls]))
      .toEqual([['Z', 24], ['Y', 24], ['X', 24], ['W', 24], ['V', 24]]);
  });
});

describe('BUG-06 terminal match results and cricket derivation helpers', () => {
  it('computes chasing win by wickets, defending win by runs, tie, all-out loss, and live chase accurately', () => {
    const base = {
      matchCycle: 1, innings: 2 as const, throughSeq: 12,
      battingTeam: 'Australia', bowlingTeam: 'India',
      crr: 6, batters: [], bowlers: [], cycleComplete: true,
    };
    // Tie at quota (1-over game, India 0/0, target 1, Australia 0/0 after 1.0)
    expect(getMatchResult({ ...base, runs: 0, wickets: 0, legalBalls: 6, overs: '1.0', target: 1, requiredRate: null, inningsComplete: true }, 1))
      .toEqual({ status: 'tie', winner: null, margin: 0, unit: null, runsNeeded: 0, ballsRemaining: 0, text: 'Match tied' });
    // Defending win by 1 run (India 1/0, target 2, Australia 0/0 after 1.0)
    expect(getMatchResult({ ...base, runs: 0, wickets: 0, legalBalls: 6, overs: '1.0', target: 2, requiredRate: null, inningsComplete: true }, 1))
      .toEqual({ status: 'defending_win', winner: 'India', margin: 1, unit: 'runs', runsNeeded: null, ballsRemaining: 0, text: 'India won by 1 run' });
    // All-out loss (target 13, Australia 10/10 at 1.4)
    expect(getMatchResult({ ...base, runs: 10, wickets: 10, legalBalls: 10, overs: '1.4', target: 13, requiredRate: null, inningsComplete: true }, 2))
      .toEqual({ status: 'defending_win', winner: 'India', margin: 2, unit: 'runs', runsNeeded: null, ballsRemaining: 0, text: 'India won by 2 runs' });
    // Chasing win on illegal delivery (F2: target 13, Australia 13/0 at 0.3)
    expect(getMatchResult({ ...base, runs: 13, wickets: 0, legalBalls: 3, overs: '0.3', target: 13, requiredRate: 0, inningsComplete: true }, 2))
      .toEqual({ status: 'chasing_win', winner: 'Australia', margin: 10, unit: 'wickets', runsNeeded: 0, ballsRemaining: 9, text: 'Australia won by 10 wickets' });
    // Chasing win by 1 wicket on final legal ball
    expect(getMatchResult({ ...base, runs: 13, wickets: 9, legalBalls: 12, overs: '2.0', target: 13, requiredRate: 0, inningsComplete: true }, 2))
      .toEqual({ status: 'chasing_win', winner: 'Australia', margin: 1, unit: 'wickets', runsNeeded: 0, ballsRemaining: 0, text: 'Australia won by 1 wicket' });
    // Live chase in progress
    expect(getMatchResult({ ...base, runs: 12, wickets: 0, legalBalls: 3, overs: '0.3', target: 13, requiredRate: 0.67, inningsComplete: false, cycleComplete: false }, 2))
      .toEqual({ status: 'in_progress', winner: null, margin: null, unit: null, runsNeeded: 1, ballsRemaining: 9, text: 'Australia needs 1 run from 9 balls' });
    // First innings in progress
    expect(getMatchResult({ ...base, innings: 1, runs: 12, wickets: 1, legalBalls: 6, overs: '1.0', target: null, requiredRate: null, inningsComplete: false, cycleComplete: false }, 2))
      .toMatchObject({ status: 'in_progress', winner: null, runsNeeded: null, ballsRemaining: 6 });
  });

  it('derives F1 extras, fall of wickets, numbered partnerships, and over totals accurately', () => {
    expect(computeExtras(firstOver)).toEqual({ none: 0, wide: 1, no_ball: 1, bye: 1, leg_bye: 0 });
    expect(computeFallOfWickets(firstOver)).toEqual([
      { seq: 7, wicketNumber: 1, batter: 'A', runs: 10, overs: '0.5' },
    ]);
    const partnerships = computePartnerships(firstOver);
    expect(partnerships).toEqual([
      { number: 1, innings: 1, batterA: 'A', batterB: 'B', runs: 10, balls: 6, batterARuns: 7, batterBRuns: 0, extras: 3, isActive: false },
      { number: 2, innings: 1, batterA: 'C', batterB: 'B', runs: 2, balls: 1, batterARuns: 2, batterBRuns: 0, extras: 0, isActive: true },
    ]);
    expect(computeOverTotals(firstOver, 2)).toEqual([
      { over: 1, innings: 1, runs: 12, wickets: 1, legalBalls: 6, complete: true, cumulativeRuns: 12, cumulativeWickets: 1, runRate: 12 },
    ]);
  });

  it('SCORE-1 predictNextCrease and advanceInningsScorecard match applyDelivery exactly across wickets, run-outs, and ball six', () => {
    // 1. F1 every ball: predictNextCrease must agree with authoritative striker/nonStriker/bowler.
    let state = initialState(context);
    const wireBalls: Ball[] = [];
    for (const d of firstOver) {
      const transition = applyDelivery(state, d);
      const wireBall: Ball = {
        ...d,
        id: `b-${d.seq}`,
        commentary: null,
        createdAt: '2026-12-26T00:00:00.000Z',
        serverTimestamp: 1766707200000 + d.seq * 1000,
      };
      wireBalls.push(wireBall);
      const predicted = predictNextCrease(wireBall, transition.scoreboard);
      expect(predicted).toEqual({
        strikerName: transition.state.strikerName,
        nonStrikerName: transition.state.nonStrikerName,
        bowlerName: transition.overComplete ? null : transition.state.bowlerName,
      });
      state = transition.state;
    }

    // 2. Non-striker run-out after an odd run swaps ends before replacing the dismissed batter.
    const roState0 = initialState(context);
    const roBall: Delivery = firstOverDelivery(1, 'A', 'B', 1, 1, 0, 'none', 'run_out');
    roBall.dismissedBatter = 'B';
    const roTransition = applyDelivery(roState0, roBall);
    expect(predictNextCrease(roBall, roTransition.scoreboard)).toEqual({
      strikerName: roTransition.state.strikerName,
      nonStrikerName: roTransition.state.nonStrikerName,
      bowlerName: roTransition.state.bowlerName,
    });
    expect(roTransition.state.strikerName).toBe('C');
    expect(roTransition.state.nonStrikerName).toBe('A');

    // 3. Unknown replacement batter hides striker star (returns null strikerName).
    expect(predictNextCrease(roBall, {
      ...roTransition.scoreboard,
      batters: roTransition.scoreboard.batters.filter((b) => b.name !== 'C'),
    })).toEqual({ strikerName: null, nonStrikerName: 'A', bowlerName: 'Z' });

    // 4. Incremental advanceInningsScorecard matches full recomputation step-by-step on F1.
    let inc: InningsScorecardResponse = {
      matchId: 'demo',
      matchCycle: 1,
      innings: 1,
      throughSeq: 0,
      available: true,
      scoreboard: null,
      extras: { none: 0, wide: 0, no_ball: 0, bye: 0, leg_bye: 0, total: 0 },
      falls: [],
      partnerships: [],
      overTotals: [],
      scoringMix: { dots: 0, onesTwosThrees: 0, fours: 0, sixes: 0, extras: 0 },
      activeCrease: null,
    };
    let fold = initialState(context);
    for (const [idx, wb] of wireBalls.entries()) {
      const tr = applyDelivery(fold, firstOver[idx]!);
      const next = advanceInningsScorecard(inc, wb, tr.scoreboard, 2);
      expect(next).not.toBeNull();
      inc = next!;
      const prefix = wireBalls.slice(0, idx + 1);
      const ex = computeExtras(prefix);
      expect(inc.extras).toEqual({ ...ex, total: ex.wide + ex.no_ball + ex.bye + ex.leg_bye });
      expect(inc.falls).toEqual(computeFallOfWickets(prefix));
      expect(inc.partnerships).toEqual(computePartnerships(prefix, tr.scoreboard.inningsComplete));
      expect(inc.overTotals).toEqual(computeOverTotals(prefix, 2, tr.scoreboard.inningsComplete));
      expect(inc.scoringMix).toEqual(computeScoringMix(prefix));
      // Out-of-order / duplicate ball must return null rather than double-counting.
      expect(advanceInningsScorecard(inc, wb, tr.scoreboard, 2)).toBeNull();
      fold = tr.state;
    }
  });
});
