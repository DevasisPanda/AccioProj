import { z } from 'zod';
import type { Ball, Scoreboard } from '@krikbuzz/contracts';
import { getMatchResult } from '@krikbuzz/cricket';
import { recordFallback, recordValidated } from './budget.js';
import { providerJson, type AiConfig } from './provider.js';

type CommentaryBall = Pick<
  Ball,
  | 'strikerName'
  | 'nonStrikerName'
  | 'bowlerName'
  | 'runsOffBat'
  | 'extrasRuns'
  | 'extrasType'
  | 'isWicket'
  | 'wicketType'
  | 'dismissedBatter'
  | 'overNumber'
  | 'ballInOver'
>;

type CommentaryScore = Pick<Scoreboard, 'runs' | 'wickets' | 'overs'>
  & Partial<Pick<
    Scoreboard,
    | 'matchCycle'
    | 'innings'
    | 'throughSeq'
    | 'battingTeam'
    | 'bowlingTeam'
    | 'legalBalls'
    | 'crr'
    | 'target'
    | 'requiredRate'
    | 'inningsComplete'
    | 'cycleComplete'
    | 'batters'
    | 'bowlers'
  >>;

export type AiSource = 'model' | 'fallback';

export interface CommentaryOptions {
  oversLimit?: number;
  resultText?: string;
}

const RUN_WORDS = ['no run', 'one', 'two', 'three', 'four', 'five', 'six'] as const;

export function commentaryOptions(ball: CommentaryBall): string[] {
  const { strikerName: batter, bowlerName: bowler, extrasRuns, runsOffBat, dismissedBatter } = ball;
  const runWord = RUN_WORDS[runsOffBat] ?? String(runsOffBat);

  if (ball.isWicket) {
    switch (ball.wicketType) {
      case 'bowled':
        return [
          `${bowler} bowls ${batter}.`,
          `Wicket as ${batter} is bowled by ${bowler}.`,
          `${batter} is dismissed bowled by ${bowler}.`,
          `${bowler} claims ${batter}, bowled.`,
        ];
      case 'caught':
        return [
          `${batter} is caught off ${bowler}.`,
          `Wicket for ${bowler} as ${batter} is caught.`,
          `${batter} departs caught off the bowling of ${bowler}.`,
          `${bowler} dismisses ${batter}, caught.`,
        ];
      case 'lbw':
        return [
          `${batter} is out LBW to ${bowler}.`,
          `${bowler} gets ${batter} LBW.`,
          `Wicket as ${batter} is trapped LBW by ${bowler}.`,
          `${bowler} dismisses ${batter} via LBW.`,
        ];
      case 'run_out': {
        const outBatter = dismissedBatter ?? batter;
        return [
          `${outBatter} is run out.`,
          `Run-out ends ${outBatter}'s innings.`,
          `Wicket recorded as ${outBatter} is run out.`,
          `${outBatter} departs via a run-out.`,
        ];
      }
    }
  }

  if (ball.extrasType === 'wide') {
    if (extrasRuns === 1) {
      return [
        `${bowler} sends down a wide to ${batter}.`,
        `Wide from ${bowler}, adding one extra.`,
        `One extra added from a wide by ${bowler} to ${batter}.`,
        `${bowler} concedes a wide, one run added.`,
      ];
    }
    return [
      `A wide from ${bowler} adds ${extrasRuns} extras.`,
      `${bowler} bowls a wide to ${batter} for ${extrasRuns} extras.`,
      `Wide delivery by ${bowler}; ${extrasRuns} runs added as extras.`,
      `${extrasRuns} extra runs come from a wide by ${bowler}.`,
    ];
  }

  if (ball.extrasType === 'no_ball') {
    if (runsOffBat === 0) {
      return [
        `No-ball from ${bowler} adds one extra.`,
        `${bowler} bowls a no-ball to ${batter}, adding one extra.`,
        `One extra run added from a no-ball by ${bowler}.`,
        `No-ball called against ${bowler}; one extra added.`,
      ];
    }
    return [
      `${batter} takes ${runWord} off ${bowler}'s no-ball.`,
      `No-ball from ${bowler} and ${runWord} off the bat.`,
      `${bowler} bowls a no-ball; ${batter} adds ${runWord} off the bat.`,
      `One extra plus ${runWord} off the bat for ${batter} on ${bowler}'s no-ball.`,
    ];
  }

  if (ball.extrasType === 'bye' || ball.extrasType === 'leg_bye') {
    const label = ball.extrasType === 'bye' ? 'bye' : 'leg-bye';
    const unit = extrasRuns === 1 ? 'run' : 'runs';
    return [
      `${extrasRuns} ${label} ${unit} added to the total.`,
      `${label === 'bye' ? 'Bye' : 'Leg-bye'} off ${bowler} to ${batter}: ${extrasRuns} ${unit}.`,
      `${extrasRuns} extra ${unit} taken as ${label} from ${bowler}'s delivery.`,
    ];
  }

  if (runsOffBat === 0) {
    return [
      `${bowler} delivers a dot ball to ${batter}.`,
      `No run for ${batter}.`,
      `Dot ball from ${bowler} against ${batter}.`,
      `${batter} scores no run off ${bowler}.`,
    ];
  }

  if (runsOffBat === 4) {
    return [
      `${batter} takes four off ${bowler}.`,
      `${bowler} concedes four off ${batter}'s bat.`,
      `${batter} adds four runs off ${bowler}.`,
      `Boundary four for ${batter} against ${bowler}.`,
    ];
  }

  if (runsOffBat === 6) {
    return [
      `${batter} takes six off ${bowler}.`,
      `${bowler} concedes six off ${batter}'s bat.`,
      `${batter} adds six runs off ${bowler}.`,
      `Maximum six for ${batter} against ${bowler}.`,
    ];
  }

  return [
    `${batter} takes ${runWord} off ${bowler}.`,
    `${bowler} concedes ${runWord} off ${batter}'s bat.`,
    `${batter} adds ${runWord} ${runsOffBat === 1 ? 'run' : 'runs'} against ${bowler}.`,
    `${runWord} off the bat for ${batter} from ${bowler}.`,
  ];
}

function resolveResultSuffix(score: CommentaryScore, options?: CommentaryOptions): string {
  if (!score.inningsComplete || score.innings !== 2 || score.target === null || score.target === undefined) {
    return '';
  }
  if (options?.resultText?.trim()) {
    const clean = options.resultText.trim().replace(/\.+$/, '');
    return ` ${clean}.`;
  }
  if (
    options?.oversLimit !== undefined
    && score.battingTeam
    && score.bowlingTeam
    && score.legalBalls !== undefined
    && score.matchCycle !== undefined
    && score.throughSeq !== undefined
    && score.crr !== undefined
  ) {
    const fullScore: Scoreboard = {
      matchCycle: score.matchCycle,
      innings: 2,
      throughSeq: score.throughSeq,
      battingTeam: score.battingTeam,
      bowlingTeam: score.bowlingTeam,
      runs: score.runs,
      wickets: score.wickets,
      legalBalls: score.legalBalls,
      overs: score.overs,
      crr: score.crr,
      target: score.target,
      requiredRate: score.requiredRate ?? null,
      inningsComplete: true,
      cycleComplete: score.cycleComplete ?? true,
      batters: score.batters ?? [],
      bowlers: score.bowlers ?? [],
    };
    const result = getMatchResult(fullScore, options.oversLimit);
    return ` ${result.text}.`;
  }
  if (score.battingTeam && score.runs >= score.target) {
    const wicketsLeft = Math.max(0, 10 - score.wickets);
    return ` ${score.battingTeam} won by ${wicketsLeft} wicket${wicketsLeft === 1 ? '' : 's'}.`;
  }
  return '';
}

const replySchema = z.object({ commentary: z.string().min(1).max(180) }).strict();

export async function commentBall(
  ball: CommentaryBall,
  score: CommentaryScore,
  config: AiConfig,
  options?: CommentaryOptions,
): Promise<{ commentary: string; source: AiSource }> {
  // Construct every field explicitly so callers cannot include other stored deliveries.
  const delivery: CommentaryBall = {
    strikerName: ball.strikerName,
    nonStrikerName: ball.nonStrikerName,
    bowlerName: ball.bowlerName,
    runsOffBat: ball.runsOffBat,
    extrasRuns: ball.extrasRuns,
    extrasType: ball.extrasType,
    isWicket: ball.isWicket,
    wicketType: ball.wicketType,
    dismissedBatter: ball.dismissedBatter,
    overNumber: ball.overNumber,
    ballInOver: ball.ballInOver,
  };
  const baseOptions = commentaryOptions(delivery);
  const suffix = resolveResultSuffix(score, options);
  const allowedOptions = suffix
    ? baseOptions.map((line) => (line.length + suffix.length <= 180 ? `${line}${suffix}` : line))
    : baseOptions;

  const result = replySchema.safeParse(await providerJson(
    config,
    'commentary',
    'Select a concise commentary sentence from allowedSentences exactly as supplied. Return {"commentary":"sentence"}.',
    {
      delivery,
      currentScore: { runs: score.runs, wickets: score.wickets, overs: score.overs },
      allowedSentences: allowedOptions,
    },
  ));
  if (result.success && allowedOptions.includes(result.data.commentary)) {
    recordValidated('commentary');
    return { commentary: result.data.commentary, source: 'model' };
  }
  recordFallback('commentary');
  return { commentary: allowedOptions[0]!, source: 'fallback' };
}
