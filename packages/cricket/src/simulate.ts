import type { Delivery, MatchState } from './scorecard.js';
import { prepareNextDelivery } from './scorecard.js';

function ticket(rng: () => number, size: number): number {
  const value = rng();
  if (!Number.isFinite(value) || value < 0 || value >= 1) throw new Error('Random input outside [0,1)');
  return Math.floor(value * size);
}

const noBallRuns = [0, 1, 2, 4, 6] as const;
const wicketTypes = ['bowled', 'caught', 'lbw'] as const;

/** One weighted delivery. State transitions remain in the scorecard reducer. */
export function generateDelivery(previous: MatchState, rng: () => number = Math.random): Delivery {
  const state = prepareNextDelivery(previous);
  const { scoreboard, context, strikerName, nonStrikerName, bowlerName } = state;
  const outcome = ticket(rng, 100);
  let runsOffBat = 0;
  let extrasRuns = 0;
  let extrasType: Delivery['extrasType'] = 'none';
  let wicketType: Delivery['wicketType'] = null;

  if (outcome < 29) runsOffBat = 0;
  else if (outcome < 60) runsOffBat = 1;
  else if (outcome < 70) runsOffBat = 2;
  else if (outcome < 72) runsOffBat = 3;
  else if (outcome < 83) runsOffBat = 4;
  else if (outcome < 88) runsOffBat = 6;
  else if (outcome < 92) { extrasType = 'wide'; extrasRuns = 1; }
  else if (outcome < 94) {
    extrasType = 'no_ball'; extrasRuns = 1;
    runsOffBat = noBallRuns[ticket(rng, noBallRuns.length)]!;
  } else if (outcome < 98) {
    wicketType = wicketTypes[ticket(rng, wicketTypes.length)]!;
  } else if (outcome === 98) { extrasType = 'bye'; extrasRuns = 1; }
  else { extrasType = 'leg_bye'; extrasRuns = 1; }

  const isLegal = extrasType !== 'wide' && extrasType !== 'no_ball';
  return {
    matchId: context.matchId, seq: scoreboard.throughSeq + 1,
    matchCycle: scoreboard.matchCycle, innings: scoreboard.innings,
    overNumber: Math.floor(scoreboard.legalBalls / 6) + 1,
    ballInOver: scoreboard.legalBalls % 6 + Number(isLegal),
    isLegal, strikerName, nonStrikerName, bowlerName, runsOffBat, extrasRuns, extrasType,
    totalRuns: runsOffBat + extrasRuns, isWicket: wicketType !== null,
    wicketType, dismissedBatter: wicketType === null ? null : strikerName,
  };
}
