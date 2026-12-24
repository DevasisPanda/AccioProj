import { z } from 'zod';
import type { Ball, Scoreboard } from '@krikbuzz/contracts';
import { providerJson, type AiConfig } from './provider.js';

type CommentaryBall = Pick<Ball, 'strikerName' | 'nonStrikerName' | 'bowlerName' | 'runsOffBat' |
  'extrasRuns' | 'extrasType' | 'isWicket' | 'wicketType' | 'dismissedBatter' | 'overNumber' | 'ballInOver'>;
export type AiSource = 'model' | 'fallback';

export function commentaryOptions(ball: CommentaryBall): string[] {
  const { strikerName: batter, bowlerName: bowler, extrasRuns, runsOffBat, dismissedBatter } = ball;
  const runs = ['no run', 'one', 'two', 'three', 'four', 'five', 'six'][runsOffBat] ?? String(runsOffBat);
  if (ball.isWicket) {
    switch (ball.wicketType) {
      case 'bowled': return [`${bowler} bowls ${batter}.`, `Wicket as ${batter} is bowled by ${bowler}.`];
      case 'caught': return [`${batter} is caught off ${bowler}.`, `Wicket for ${bowler} as ${batter} is caught.`];
      case 'lbw': return [`${batter} is out LBW to ${bowler}.`, `${bowler} gets ${batter} LBW.`];
      case 'run_out': return [`${dismissedBatter} is run out.`, `Run-out ends ${dismissedBatter}'s innings.`];
    }
  }
  if (ball.extrasType === 'wide') {
    return extrasRuns === 1
      ? [`${bowler} sends down a wide to ${batter}.`, `Wide from ${bowler}, adding one extra.`]
      : [`A wide from ${bowler} adds ${extrasRuns} extras.`];
  }
  if (ball.extrasType === 'no_ball') {
    return runsOffBat ? [`${batter} takes ${runs} off ${bowler}'s no-ball.`, `No-ball from ${bowler} and ${runs} off the bat.`]
      : [`No-ball from ${bowler} adds one extra.`];
  }
  if (ball.extrasType === 'bye' || ball.extrasType === 'leg_bye') {
    return [`${extrasRuns} ${ball.extrasType === 'bye' ? 'bye' : 'leg-bye'} ${extrasRuns === 1 ? 'run' : 'runs'} added to the total.`];
  }
  if (runsOffBat === 0) return [`${bowler} delivers a dot ball to ${batter}.`, `No run for ${batter}.`];
  return [`${batter} takes ${runs} off ${bowler}.`, `${bowler} concedes ${runs} off ${batter}'s bat.`];
}

const replySchema = z.object({ commentary: z.string().min(1).max(180) }).strict();

export async function commentBall(ball: CommentaryBall, score: Pick<Scoreboard, 'runs' | 'wickets' | 'overs'>, config: AiConfig):
Promise<{ commentary: string; source: AiSource }> {
  // Construct every field explicitly so callers cannot include other stored deliveries.
  const delivery: CommentaryBall = {
    strikerName: ball.strikerName, nonStrikerName: ball.nonStrikerName, bowlerName: ball.bowlerName,
    runsOffBat: ball.runsOffBat, extrasRuns: ball.extrasRuns, extrasType: ball.extrasType,
    isWicket: ball.isWicket, wicketType: ball.wicketType, dismissedBatter: ball.dismissedBatter,
    overNumber: ball.overNumber, ballInOver: ball.ballInOver,
  };
  const options = commentaryOptions(delivery);
  const result = replySchema.safeParse(await providerJson(config, 'commentary',
    'Select a concise commentary sentence from allowedSentences exactly as supplied. Return {"commentary":"sentence"}.',
    { delivery, currentScore: { runs: score.runs, wickets: score.wickets, overs: score.overs }, allowedSentences: options }));
  if (result.success && options.includes(result.data.commentary)) {
    return { commentary: result.data.commentary, source: 'model' };
  }
  return { commentary: options[0]!, source: 'fallback' };
}
