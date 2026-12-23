import { z } from 'zod';

export const NonNegativeIntegerSchema = z.number().int().safe().nonnegative();
export const PositiveIntegerSchema = NonNegativeIntegerSchema.positive();
export const SequenceSchema = PositiveIntegerSchema;
export const CursorSchema = NonNegativeIntegerSchema;
export const IdSchema = z.string().min(1);
export const TimestampSchema = z.string().datetime();
export const RoleSchema = z.enum(['fan', 'admin']);
export const InningsSchema = z.union([z.literal(1), z.literal(2)]);
export const BucketSchema = z.enum(['0-5', '6-10', '11+']);
export const ExtrasTypeSchema = z.enum(['none', 'wide', 'no_ball', 'bye', 'leg_bye']);
export const WicketTypeSchema = z.enum(['bowled', 'caught', 'lbw', 'run_out']);
export const MatchStatusSchema = z.enum(['live', 'innings_break', 'completed']);
export const PredictionStatusSchema = z.enum(['pending', 'scored', 'void']);
export const PointsSchema = z.union([z.literal(0), z.literal(3), z.literal(10)]);

const rateSchema = z.number().finite().nonnegative();
const oversSchema = z.string().regex(/^(0|[1-9]\d*)\.[0-5]$/);
const textSchema = z.string().min(1);

export const UserSchema = z.object({
  id: IdSchema,
  email: z.string().email(),
  name: textSchema,
  role: RoleSchema,
}).strict();

export const SlotSchema = z.object({
  matchCycle: PositiveIntegerSchema,
  innings: InningsSchema,
  over: PositiveIntegerSchema,
}).strict();

export const BatterSchema = z.object({
  name: textSchema,
  runs: NonNegativeIntegerSchema,
  balls: NonNegativeIntegerSchema,
  fours: NonNegativeIntegerSchema,
  sixes: NonNegativeIntegerSchema,
  strikeRate: rateSchema,
  isOut: z.boolean(),
}).strict();

export const BowlerSchema = z.object({
  name: textSchema,
  legalBalls: NonNegativeIntegerSchema,
  overs: oversSchema,
  runsConceded: NonNegativeIntegerSchema,
  wickets: NonNegativeIntegerSchema.max(10),
  economy: rateSchema,
}).strict();

export const ScoreboardSchema = z.object({
  matchCycle: PositiveIntegerSchema,
  innings: InningsSchema,
  throughSeq: CursorSchema,
  battingTeam: textSchema,
  bowlingTeam: textSchema,
  runs: NonNegativeIntegerSchema,
  wickets: NonNegativeIntegerSchema.max(10),
  legalBalls: NonNegativeIntegerSchema,
  overs: oversSchema,
  crr: rateSchema,
  target: PositiveIntegerSchema.nullable(),
  requiredRate: rateSchema.nullable(),
  inningsComplete: z.boolean(),
  cycleComplete: z.boolean(),
  batters: z.array(BatterSchema),
  bowlers: z.array(BowlerSchema),
}).strict();

export const BallSchema = z.object({
  id: IdSchema,
  matchId: IdSchema,
  seq: SequenceSchema,
  matchCycle: PositiveIntegerSchema,
  innings: InningsSchema,
  overNumber: PositiveIntegerSchema,
  ballInOver: NonNegativeIntegerSchema.max(6),
  isLegal: z.boolean(),
  strikerName: textSchema,
  nonStrikerName: textSchema,
  bowlerName: textSchema,
  runsOffBat: NonNegativeIntegerSchema,
  extrasRuns: NonNegativeIntegerSchema,
  extrasType: ExtrasTypeSchema,
  totalRuns: NonNegativeIntegerSchema,
  isWicket: z.boolean(),
  wicketType: WicketTypeSchema.nullable(),
  dismissedBatter: textSchema.nullable(),
  commentary: textSchema.nullable(),
  createdAt: TimestampSchema,
  serverTimestamp: NonNegativeIntegerSchema,
}).strict().superRefine((ball, context) => {
  const legal = ball.extrasType !== 'wide' && ball.extrasType !== 'no_ball';
  if (ball.isLegal !== legal) {
    context.addIssue({ code: 'custom', path: ['isLegal'], message: 'Delivery legality conflicts with extras type' });
  }
  if ((legal && ball.ballInOver === 0) || (!legal && ball.ballInOver === 6)) {
    context.addIssue({ code: 'custom', path: ['ballInOver'], message: 'Invalid legal delivery slot' });
  }
  if (ball.totalRuns !== ball.runsOffBat + ball.extrasRuns) {
    context.addIssue({ code: 'custom', path: ['totalRuns'], message: 'Total must equal bat runs plus extras' });
  }
  if (ball.isWicket ? !ball.wicketType || !ball.dismissedBatter : ball.wicketType !== null || ball.dismissedBatter !== null) {
    context.addIssue({ code: 'custom', path: ['wicketType'], message: 'Dismissal fields must agree with wicket flag' });
  }
});

export const PredictionSchema = z.object({
  id: IdSchema,
  matchId: IdSchema,
  matchCycle: PositiveIntegerSchema,
  innings: InningsSchema,
  over: PositiveIntegerSchema,
  bucket: BucketSchema,
  status: PredictionStatusSchema,
  pointsAwarded: PointsSchema.nullable(),
  scoredAt: TimestampSchema.nullable(),
  createdAt: TimestampSchema,
}).strict().superRefine((prediction, context) => {
  const hasAward = prediction.pointsAwarded !== null && prediction.scoredAt !== null;
  const hasNoAward = prediction.pointsAwarded === null && prediction.scoredAt === null;
  if (prediction.status === 'scored' ? !hasAward : !hasNoAward) {
    context.addIssue({ code: 'custom', path: ['pointsAwarded'], message: 'Award fields must agree with prediction status' });
  }
});

export const LeaderSchema = z.object({
  userId: IdSchema,
  name: textSchema,
  points: NonNegativeIntegerSchema,
  predictionsCount: NonNegativeIntegerSchema,
  exactHits: NonNegativeIntegerSchema,
}).strict();

export const MessageSchema = z.object({
  id: IdSchema,
  matchId: IdSchema,
  userId: IdSchema,
  userName: textSchema,
  text: textSchema,
  createdAt: TimestampSchema,
}).strict();

export const SummarySchema = z.object({
  matchId: IdSchema,
  matchCycle: PositiveIntegerSchema,
  innings: InningsSchema,
  throughSeq: SequenceSchema,
  summaryText: textSchema,
  highlights: z.array(textSchema).length(3),
  createdAt: TimestampSchema,
}).strict();

export const MatchSchema = z.object({
  id: IdSchema,
  title: textSchema,
  teamA: textSchema,
  teamB: textSchema,
  status: MatchStatusSchema,
  matchCycle: PositiveIntegerSchema,
  currentInnings: InningsSchema,
  oversLimit: PositiveIntegerSchema,
  latestSeq: CursorSchema,
  scoreboard: ScoreboardSchema,
  recentBalls: z.array(BallSchema).max(24),
  nextPrediction: SlotSchema.nullable(),
}).strict().superRefine((match, context) => {
  if (match.scoreboard.throughSeq !== match.latestSeq || match.scoreboard.matchCycle !== match.matchCycle
    || match.scoreboard.innings !== match.currentInnings) {
    context.addIssue({ code: 'custom', path: ['scoreboard'], message: 'Scoreboard must describe the visible match head' });
  }
  let previousSeq = 0;
  for (const ball of match.recentBalls) {
    if (ball.matchId !== match.id || ball.seq <= previousSeq || ball.seq > match.latestSeq) {
      context.addIssue({ code: 'custom', path: ['recentBalls'], message: 'Recent balls must be ordered for this match' });
      break;
    }
    previousSeq = ball.seq;
  }
  if (previousSeq !== match.latestSeq) {
    context.addIssue({ code: 'custom', path: ['recentBalls'], message: 'Recent balls must end at the match head' });
  }
});

export type Role = z.infer<typeof RoleSchema>;
export type Innings = z.infer<typeof InningsSchema>;
export type Bucket = z.infer<typeof BucketSchema>;
export type ExtrasType = z.infer<typeof ExtrasTypeSchema>;
export type WicketType = z.infer<typeof WicketTypeSchema>;
export type MatchStatus = z.infer<typeof MatchStatusSchema>;
export type PredictionStatus = z.infer<typeof PredictionStatusSchema>;
export type Points = z.infer<typeof PointsSchema>;
export type User = z.infer<typeof UserSchema>;
export type Slot = z.infer<typeof SlotSchema>;
export type Batter = z.infer<typeof BatterSchema>;
export type Bowler = z.infer<typeof BowlerSchema>;
export type Scoreboard = z.infer<typeof ScoreboardSchema>;
export type Ball = z.infer<typeof BallSchema>;
export type Prediction = z.infer<typeof PredictionSchema>;
export type Leader = z.infer<typeof LeaderSchema>;
export type Message = z.infer<typeof MessageSchema>;
export type Summary = z.infer<typeof SummarySchema>;
export type Match = z.infer<typeof MatchSchema>;
