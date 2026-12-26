import type { Ball, Batter, Bowler, ExtrasType, Innings, Scoreboard, Slot } from '@krikbuzz/contracts';

export type Delivery = Omit<Ball, 'id' | 'commentary' | 'createdAt' | 'serverTimestamp'>;

export interface Player {
  name: string;
  canBowl: boolean;
}

export interface MatchContext {
  matchId: string;
  teamA: string;
  teamB: string;
  oversLimit: number;
  rosterA: Player[];
  rosterB: Player[];
}

export interface MatchState {
  context: MatchContext;
  scoreboard: Scoreboard;
  firstInnings: Scoreboard | null;
  strikerName: string;
  nonStrikerName: string;
  bowlerName: string;
  nextBatterIndex: number;
  lastOverNumber: number;
  lastOverRuns: number;
  extras: Record<ExtrasType, number>;
}

export interface DeliveryTransition {
  state: MatchState;
  scoreboard: Scoreboard;
  nextPrediction: Slot | null;
  overComplete: boolean;
  inningsComplete: boolean;
  cycleComplete: boolean;
  actualOverRuns: number;
}

export interface MatchResult {
  status: 'in_progress' | 'innings_complete' | 'chasing_win' | 'defending_win' | 'tie';
  winner: string | null;
  margin: number | null;
  unit: 'runs' | 'wickets' | null;
  runsNeeded: number | null;
  ballsRemaining: number | null;
  text: string;
}

export interface FallOfWicket {
  seq: number;
  wicketNumber: number;
  batter: string;
  runs: number;
  overs: string;
}

export interface Partnership {
  number: number;
  innings: Innings;
  batterA: string;
  batterB: string;
  runs: number;
  balls: number;
  batterARuns: number;
  batterBRuns: number;
  extras: number;
  isActive: boolean;
}

export interface OverTotal {
  over: number;
  innings: Innings;
  runs: number;
  wickets: number;
  legalBalls: number;
  complete: boolean;
  cumulativeRuns: number;
  cumulativeWickets: number;
  runRate: number;
}

/** Single source of truth for chase status and completed match outcomes. */
export function getMatchResult(score: Scoreboard, oversLimit: number): MatchResult {
  const totalLegalBalls = oversLimit * 6;
  const ballsRemaining = Math.max(0, totalLegalBalls - score.legalBalls);
  if (score.target === null || score.innings === 1) {
    return {
      status: score.inningsComplete ? 'innings_complete' : 'in_progress',
      winner: null,
      margin: null,
      unit: null,
      runsNeeded: null,
      ballsRemaining: score.inningsComplete ? 0 : ballsRemaining,
      text: score.inningsComplete
        ? `${score.battingTeam} finished on ${score.runs}/${score.wickets} (${score.overs} ov)`
        : `${score.battingTeam} batting · ${score.runs}/${score.wickets} (${score.overs} ov)`,
    };
  }
  const firstInningsTotal = score.target - 1;
  if (!score.inningsComplete) {
    const runsNeeded = Math.max(0, score.target - score.runs);
    return {
      status: 'in_progress',
      winner: null,
      margin: null,
      unit: null,
      runsNeeded,
      ballsRemaining,
      text: `${score.battingTeam} needs ${runsNeeded} run${runsNeeded === 1 ? '' : 's'} from ${ballsRemaining} ball${ballsRemaining === 1 ? '' : 's'}`,
    };
  }
  if (score.runs >= score.target) {
    const wicketsLeft = Math.max(0, 10 - score.wickets);
    return {
      status: 'chasing_win',
      winner: score.battingTeam,
      margin: wicketsLeft,
      unit: 'wickets',
      runsNeeded: 0,
      ballsRemaining,
      text: `${score.battingTeam} won by ${wicketsLeft} wicket${wicketsLeft === 1 ? '' : 's'}`,
    };
  }
  if (score.runs === firstInningsTotal) {
    return {
      status: 'tie',
      winner: null,
      margin: 0,
      unit: null,
      runsNeeded: 0,
      ballsRemaining: 0,
      text: 'Match tied',
    };
  }
  const runsMargin = firstInningsTotal - score.runs;
  return {
    status: 'defending_win',
    winner: score.bowlingTeam,
    margin: runsMargin,
    unit: 'runs',
    runsNeeded: null,
    ballsRemaining: 0,
    text: `${score.bowlingTeam} won by ${runsMargin} run${runsMargin === 1 ? '' : 's'}`,
  };
}

type StatsBall = Pick<
  Ball,
  | 'seq'
  | 'innings'
  | 'overNumber'
  | 'ballInOver'
  | 'isLegal'
  | 'strikerName'
  | 'nonStrikerName'
  | 'runsOffBat'
  | 'extrasRuns'
  | 'extrasType'
  | 'totalRuns'
  | 'isWicket'
  | 'dismissedBatter'
>;

export function computeExtras(balls: readonly Pick<Ball, 'extrasType' | 'extrasRuns'>[]): Record<ExtrasType, number> {
  const extras: Record<ExtrasType, number> = { none: 0, wide: 0, no_ball: 0, bye: 0, leg_bye: 0 };
  for (const ball of balls) extras[ball.extrasType] += ball.extrasRuns;
  return extras;
}

export function computeFallOfWickets(balls: readonly StatsBall[]): FallOfWicket[] {
  let runs = 0;
  let wickets = 0;
  let legalBalls = 0;
  const falls: FallOfWicket[] = [];
  for (const ball of balls) {
    runs += ball.totalRuns;
    if (ball.isLegal) legalBalls += 1;
    if (ball.isWicket && ball.dismissedBatter) {
      wickets += 1;
      falls.push({
        seq: ball.seq,
        wicketNumber: wickets,
        batter: ball.dismissedBatter,
        runs,
        overs: formatOvers(legalBalls),
      });
    }
  }
  return falls;
}

export function computePartnerships(balls: readonly StatsBall[], inningsComplete = false): Partnership[] {
  if (!balls.length) return [];
  const ordered = [...balls].sort((a, b) => a.seq - b.seq);
  const partnerships: Partnership[] = [];
  let current: Partnership | null = null;
  let count = 0;
  let lastInnings: Innings | null = null;
  for (const ball of ordered) {
    if (!current || current.innings !== ball.innings) {
      count = lastInnings === ball.innings ? count + 1 : 1;
      lastInnings = ball.innings;
      current = {
        number: count,
        innings: ball.innings,
        batterA: ball.strikerName,
        batterB: ball.nonStrikerName,
        runs: 0,
        balls: 0,
        batterARuns: 0,
        batterBRuns: 0,
        extras: 0,
        isActive: true,
      };
      partnerships.push(current);
    }
    current.runs += ball.totalRuns;
    if (ball.extrasType !== 'wide') current.balls += 1;
    if (ball.strikerName === current.batterA) current.batterARuns += ball.runsOffBat;
    else if (ball.strikerName === current.batterB) current.batterBRuns += ball.runsOffBat;
    current.extras += ball.extrasRuns;
    if (ball.isWicket) {
      current.isActive = false;
      current = null;
    }
  }
  if (inningsComplete && current) current.isActive = false;
  return partnerships;
}

export function computeOverTotals(balls: readonly StatsBall[], oversLimit: number, inningsComplete = false): OverTotal[] {
  if (!balls.length) return [];
  const ordered = [...balls].sort((a, b) => a.seq - b.seq);
  const overs: OverTotal[] = [];
  let current: OverTotal | null = null;
  let cumulativeRuns = 0;
  let cumulativeWickets = 0;
  let cumulativeLegalBalls = 0;
  for (const ball of ordered) {
    if (!current || current.innings !== ball.innings || current.over !== ball.overNumber) {
      if (current && current.innings !== ball.innings) {
        cumulativeRuns = 0;
        cumulativeWickets = 0;
        cumulativeLegalBalls = 0;
      }
      current = {
        over: ball.overNumber,
        innings: ball.innings,
        runs: 0,
        wickets: 0,
        legalBalls: 0,
        complete: false,
        cumulativeRuns,
        cumulativeWickets,
        runRate: 0,
      };
      overs.push(current);
    }
    current.runs += ball.totalRuns;
    if (ball.isWicket) current.wickets += 1;
    if (ball.isLegal) current.legalBalls += 1;
    cumulativeRuns += ball.totalRuns;
    if (ball.isWicket) cumulativeWickets += 1;
    if (ball.isLegal) cumulativeLegalBalls += 1;
    current.cumulativeRuns = cumulativeRuns;
    current.cumulativeWickets = cumulativeWickets;
    current.runRate = ratio(cumulativeRuns * 6, cumulativeLegalBalls);
    if (current.legalBalls === 6 || (ball.overNumber === oversLimit && ball.isLegal && ball.ballInOver === 6) || cumulativeWickets === 10) {
      current.complete = true;
    }
  }
  if (inningsComplete && overs.length) {
    const last = overs[overs.length - 1]!;
    last.complete = true;
  }
  return overs;
}

export function formatOvers(legalBalls: number): string {
  return `${Math.floor(legalBalls / 6)}.${legalBalls % 6}`;
}

function ratio(numerator: number, denominator: number): number {
  return denominator === 0 ? 0 : Number((numerator / denominator).toFixed(2));
}

function validateContext(context: MatchContext): void {
  if (!context.matchId || !context.teamA || !context.teamB || context.teamA === context.teamB
    || !Number.isSafeInteger(context.oversLimit) || context.oversLimit < 1) {
    throw new Error('Invalid match context');
  }
  for (const roster of [context.rosterA, context.rosterB]) {
    const bowlersNeeded = Math.max(Math.ceil(context.oversLimit / 4), context.oversLimit > 1 ? 2 : 1);
    if (roster.length !== 11 || roster.some((player) => !player.name)
      || new Set(roster.map((player) => player.name)).size !== 11
      || roster.filter((player) => player.canBowl).length < bowlersNeeded) {
      throw new Error('Invalid roster or insufficient eligible bowlers');
    }
  }
}

function battingRoster(context: MatchContext, innings: Innings): Player[] {
  return innings === 1 ? context.rosterA : context.rosterB;
}

function eligibleBowlers(context: MatchContext, innings: Innings): Player[] {
  return (innings === 1 ? context.rosterB : context.rosterA).filter((player) => player.canBowl);
}

function bowlerForOver(context: MatchContext, innings: Innings, legalBalls: number): string {
  const bowlers = eligibleBowlers(context, innings);
  const overIndex = Math.floor(legalBalls / 6);
  return bowlers[overIndex % bowlers.length]!.name;
}

function startInnings(
  context: MatchContext,
  matchCycle: number,
  innings: Innings,
  throughSeq: number,
  firstInnings: Scoreboard | null,
): MatchState {
  const batting = battingRoster(context, innings);
  const target = firstInnings === null ? null : firstInnings.runs + 1;
  return {
    context,
    scoreboard: {
      matchCycle, innings, throughSeq,
      battingTeam: innings === 1 ? context.teamA : context.teamB,
      bowlingTeam: innings === 1 ? context.teamB : context.teamA,
      runs: 0, wickets: 0, legalBalls: 0, overs: '0.0', crr: 0,
      target, requiredRate: target === null ? null : ratio(target, context.oversLimit),
      inningsComplete: false, cycleComplete: false, batters: [], bowlers: [],
    },
    firstInnings,
    strikerName: batting[0]!.name,
    nonStrikerName: batting[1]!.name,
    bowlerName: bowlerForOver(context, innings, 0),
    nextBatterIndex: 2,
    lastOverNumber: 0,
    lastOverRuns: 0,
    extras: { none: 0, wide: 0, no_ball: 0, bye: 0, leg_bye: 0 },
  };
}

export function initialState(context: MatchContext): MatchState {
  validateContext(context);
  return startInnings(context, 1, 1, 0, null);
}

export function prepareNextDelivery(state: MatchState): MatchState {
  const score = state.scoreboard;
  if (!score.inningsComplete) return state;
  if (score.cycleComplete) {
    return startInnings(state.context, score.matchCycle + 1, 1, score.throughSeq, null);
  }
  return startInnings(state.context, score.matchCycle, 2, score.throughSeq, score);
}

export function getScoreboard(state: MatchState): Scoreboard {
  return state.scoreboard;
}

export function getNextPrediction(state: MatchState): Slot | null {
  const score = state.scoreboard;
  if (score.cycleComplete) {
    return { matchCycle: score.matchCycle + 1, innings: 1, over: 1 };
  }
  if (score.inningsComplete) {
    return { matchCycle: score.matchCycle, innings: 2, over: 1 };
  }
  const over = state.lastOverNumber + 1;
  return over <= state.context.oversLimit ? { matchCycle: score.matchCycle, innings: score.innings, over } : null;
}

function validateDelivery(state: MatchState, ball: Delivery): void {
  const score = state.scoreboard;
  function fail(reason: string): never {
    throw new Error(`Invalid delivery ${ball.matchId}/${ball.seq}: ${reason}`);
  }
  if (ball.matchId !== state.context.matchId || !Number.isSafeInteger(ball.seq) || ball.seq !== score.throughSeq + 1
    || ball.matchCycle !== score.matchCycle || ball.innings !== score.innings) {
    fail('unexpected match, sequence, cycle or innings');
  }
  if (ball.strikerName !== state.strikerName || ball.nonStrikerName !== state.nonStrikerName
    || ball.bowlerName !== state.bowlerName) {
    fail('unexpected delivery participants');
  }
  const legal = ball.extrasType !== 'wide' && ball.extrasType !== 'no_ball';
  if (ball.isLegal !== legal || ball.overNumber !== Math.floor(score.legalBalls / 6) + 1
    || ball.ballInOver !== score.legalBalls % 6 + Number(legal)) {
    fail('unexpected delivery slot or legality');
  }
  if (!Number.isSafeInteger(ball.runsOffBat) || ball.runsOffBat < 0 || ball.runsOffBat > 6
    || !Number.isSafeInteger(ball.extrasRuns) || ball.extrasRuns < 0
    || !Number.isSafeInteger(ball.totalRuns) || ball.totalRuns !== ball.runsOffBat + ball.extrasRuns) {
    fail('invalid runs');
  }
  switch (ball.extrasType) {
    case 'none':
      if (ball.extrasRuns !== 0) fail('extras without a type');
      break;
    case 'no_ball':
      if (ball.extrasRuns !== 1) fail('invalid automatic no-ball penalty');
      break;
    case 'wide':
    case 'bye':
    case 'leg_bye':
      if (ball.extrasRuns < 1 || ball.runsOffBat !== 0) fail('invalid extras-only delivery');
      break;
    default:
      fail('unknown extras type');
  }
  if (!ball.isWicket) {
    if (ball.wicketType !== null || ball.dismissedBatter !== null) fail('dismissal fields without a wicket');
    return;
  }
  if (!ball.isLegal || ball.extrasType !== 'none' || !ball.wicketType || !ball.dismissedBatter) {
    fail('unsupported dismissal');
  }
  if (ball.wicketType === 'run_out') {
    if (ball.dismissedBatter !== ball.strikerName && ball.dismissedBatter !== ball.nonStrikerName) {
      fail('run-out batter was not at the crease');
    }
  } else if (
    (ball.wicketType !== 'bowled' && ball.wicketType !== 'caught' && ball.wicketType !== 'lbw')
    || ball.dismissedBatter !== ball.strikerName || ball.totalRuns !== 0
  ) {
    fail('invalid bowler dismissal');
  }
}

function emptyBatter(name: string): Batter {
  return { name, runs: 0, balls: 0, fours: 0, sixes: 0, strikeRate: 0, isOut: false };
}

function emptyBowler(name: string): Bowler {
  return { name, legalBalls: 0, overs: '0.0', runsConceded: 0, wickets: 0, economy: 0 };
}

function ensureBatter(batters: Batter[], name: string): Batter {
  const existing = batters.find((batter) => batter.name === name);
  if (existing) return existing;
  const batter = emptyBatter(name);
  batters.push(batter);
  return batter;
}

function updateBatting(previous: Batter[], ball: Delivery): Batter[] {
  const batters = previous.map((batter) => ({ ...batter }));
  const striker = ensureBatter(batters, ball.strikerName);
  ensureBatter(batters, ball.nonStrikerName);
  striker.runs += ball.runsOffBat;
  if (ball.extrasType !== 'wide') striker.balls += 1;
  if (ball.runsOffBat === 4) striker.fours += 1;
  if (ball.runsOffBat === 6) striker.sixes += 1;
  striker.strikeRate = ratio(striker.runs * 100, striker.balls);
  if (ball.dismissedBatter) ensureBatter(batters, ball.dismissedBatter).isOut = true;
  return batters;
}

function updateBowling(previous: Bowler[], ball: Delivery): Bowler[] {
  const bowlers = previous.map((bowler) => ({ ...bowler }));
  let bowler = bowlers.find((entry) => entry.name === ball.bowlerName);
  if (!bowler) {
    bowler = emptyBowler(ball.bowlerName);
    bowlers.push(bowler);
  }
  bowler.legalBalls += Number(ball.isLegal);
  if (ball.extrasType !== 'bye' && ball.extrasType !== 'leg_bye') bowler.runsConceded += ball.totalRuns;
  if (ball.isWicket && ball.wicketType !== 'run_out') bowler.wickets += 1;
  bowler.overs = formatOvers(bowler.legalBalls);
  bowler.economy = ratio(bowler.runsConceded * 6, bowler.legalBalls);
  return bowlers;
}

function physicalRuns(ball: Delivery): number {
  if (ball.extrasType === 'wide') return ball.extrasRuns - 1;
  if (ball.extrasType === 'no_ball') return ball.runsOffBat;
  return ball.totalRuns;
}

export function applyDelivery(previous: MatchState, ball: Delivery): DeliveryTransition {
  const state = prepareNextDelivery(previous);
  validateDelivery(state, ball);
  const oldScore = state.scoreboard;
  const runs = oldScore.runs + ball.totalRuns;
  const wickets = oldScore.wickets + Number(ball.isWicket);
  const legalBalls = oldScore.legalBalls + Number(ball.isLegal);
  const remaining = state.context.oversLimit * 6 - legalBalls;
  const won = oldScore.target !== null && runs >= oldScore.target;
  const inningsComplete = won || wickets === 10 || remaining === 0;
  const cycleComplete = inningsComplete && oldScore.innings === 2;
  const overComplete = (ball.isLegal && legalBalls % 6 === 0) || inningsComplete;
  const actualOverRuns = (state.lastOverNumber === ball.overNumber ? state.lastOverRuns : 0) + ball.totalRuns;
  const batters = updateBatting(oldScore.batters, ball);
  const scoreboard: Scoreboard = {
    ...oldScore,
    throughSeq: ball.seq, runs, wickets, legalBalls,
    overs: formatOvers(legalBalls), crr: ratio(runs * 6, legalBalls),
    requiredRate: oldScore.target === null ? null
      : won ? 0 : inningsComplete ? null : ratio((oldScore.target - runs) * 6, remaining),
    inningsComplete, cycleComplete,
    batters,
    bowlers: updateBowling(oldScore.bowlers, ball),
  };
  let { strikerName, nonStrikerName, nextBatterIndex, bowlerName } = state;
  if (physicalRuns(ball) % 2 === 1) [strikerName, nonStrikerName] = [nonStrikerName, strikerName];
  if (!inningsComplete) {
    if (ball.dismissedBatter) {
      const replacement = battingRoster(state.context, oldScore.innings)[nextBatterIndex]!.name;
      nextBatterIndex += 1;
      if (strikerName === ball.dismissedBatter) strikerName = replacement;
      else nonStrikerName = replacement;
      ensureBatter(batters, replacement);
    }
    if (overComplete) {
      [strikerName, nonStrikerName] = [nonStrikerName, strikerName];
      bowlerName = bowlerForOver(state.context, oldScore.innings, legalBalls);
    }
  }
  const nextState: MatchState = {
    ...state,
    scoreboard, strikerName, nonStrikerName, nextBatterIndex, bowlerName,
    firstInnings: oldScore.innings === 1 && inningsComplete ? scoreboard : state.firstInnings,
    lastOverNumber: ball.overNumber, lastOverRuns: actualOverRuns,
    extras: { ...state.extras, [ball.extrasType]: state.extras[ball.extrasType] + ball.extrasRuns },
  };
  return {
    state: nextState, scoreboard, nextPrediction: getNextPrediction(nextState),
    overComplete, inningsComplete, cycleComplete, actualOverRuns,
  };
}

export function rebuildMatchState(balls: readonly Delivery[], context: MatchContext): MatchState {
  let state = initialState(context);
  const first = balls[0];
  // A retained cycle may be folded independently, but it must begin at its first delivery.
  if (first && first.matchCycle > 1 && first.innings === 1 && first.overNumber === 1
    && Number.isSafeInteger(first.seq) && first.seq > 1) {
    state = startInnings(context, first.matchCycle, 1, first.seq - 1, null);
  }
  return balls.reduce((current, ball) => applyDelivery(current, ball).state, state);
}

export function computeScorecard(balls: readonly Delivery[], context: MatchContext): Scoreboard {
  return rebuildMatchState(balls, context).scoreboard;
}
