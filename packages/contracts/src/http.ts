import { z } from 'zod';
import {
  UserSchema, MatchSchema, BallSchema, ScoreboardSchema, PredictionSchema, LeaderSchema,
  MessageSchema, SummarySchema, InningsSchema, PositiveIntegerSchema, CursorSchema, BucketSchema, IdSchema,
} from './models.js';

function trimmedText(maximum: number) {
  return z.string().trim().min(1).refine((value) => Array.from(value).length <= maximum, {
    message: `Must be at most ${maximum} characters`,
  });
}

const emailSchema = z.string().trim().toLowerCase().email();
const signupPasswordSchema = z.string().refine((value) => {
  const length = Array.from(value).length;
  return length >= 8 && length <= 128;
}, { message: 'Password must have 8 to 128 characters' });
const loginPasswordSchema = z.string().min(1).refine((value) => Array.from(value).length <= 128);

export const SignupSchema = z.object({
  name: trimmedText(60),
  email: emailSchema,
  password: signupPasswordSchema,
  role: z.unknown().optional(),
}).strict().transform(({ name, email, password }) => ({ name, email, password }));

export const LoginSchema = z.object({
  email: emailSchema,
  password: loginPasswordSchema,
}).strict();

export const PredictionInputSchema = z.object({
  innings: InningsSchema,
  over: PositiveIntegerSchema,
  bucket: BucketSchema,
}).strict();

export const ChatInputSchema = z.object({
  text: trimmedText(300),
}).strict();

export const AskInputSchema = z.object({
  question: trimmedText(500),
}).strict();

export const SimulateInputSchema = z.object({}).strict().optional();

const endpointSchema = z.string().url().refine((value) => {
  const url = new URL(value);
  return url.protocol === 'https:' && !url.username && !url.password && !url.hash;
}, { message: 'Push endpoint must use HTTPS without credentials or fragment' });

export const PushSubscribeInputSchema = z.object({
  matchId: IdSchema,
  subscription: z.object({
    endpoint: endpointSchema,
    keys: z.object({ p256dh: z.string().min(1), auth: z.string().min(1) }).strict(),
  }).strict(),
}).strict();

export const PushUnsubscribeInputSchema = z.object({
  matchId: IdSchema,
  endpoint: endpointSchema,
}).strict();

const decimalSchema = z.string().regex(/^[0-9]+$/).transform(Number).pipe(CursorSchema);
const positiveDecimalSchema = decimalSchema.pipe(PositiveIntegerSchema);

/** Parses a single base-10 query string. Arrays are rejected to prevent repeated query values. */
export function parseSince(input: unknown): number {
  return input === undefined ? 0 : decimalSchema.parse(input);
}

export function parseLimit(input: unknown): number {
  return input === undefined ? 50 : positiveDecimalSchema.pipe(PositiveIntegerSchema.max(100)).parse(input);
}

export function parseCycle(input: unknown): number | undefined {
  return input === undefined ? undefined : positiveDecimalSchema.parse(input);
}

export function parseBefore(input: unknown): number | undefined {
  return input === undefined ? undefined : positiveDecimalSchema.parse(input);
}

export function parseInnings(input: unknown): 1 | 2 | undefined {
  return input === undefined ? undefined : positiveDecimalSchema.pipe(InningsSchema).parse(input);
}

const nonNegativeInt = z.number().int().safe().nonnegative();
const positiveInt = nonNegativeInt.positive();
const rateNum = z.number().finite().nonnegative();
const oversStr = z.string().regex(/^(0|[1-9]\d*)\.[0-5]$/);

export const ExtrasBreakdownSchema = z.object({
  none: nonNegativeInt,
  wide: nonNegativeInt,
  no_ball: nonNegativeInt,
  bye: nonNegativeInt,
  leg_bye: nonNegativeInt,
  total: nonNegativeInt,
}).strict();

export const InningsFallSchema = z.object({
  seq: positiveInt,
  wicketNumber: positiveInt.max(10),
  batter: z.string().min(1),
  runs: nonNegativeInt,
  overs: oversStr,
}).strict();

export const InningsPartnershipSchema = z.object({
  number: positiveInt,
  innings: InningsSchema,
  batterA: z.string().min(1),
  batterB: z.string().min(1),
  runs: nonNegativeInt,
  balls: nonNegativeInt,
  batterARuns: nonNegativeInt,
  batterBRuns: nonNegativeInt,
  extras: nonNegativeInt,
  isActive: z.boolean(),
}).strict();

export const InningsOverTotalSchema = z.object({
  over: positiveInt,
  innings: InningsSchema,
  runs: nonNegativeInt,
  wickets: nonNegativeInt.max(10),
  legalBalls: nonNegativeInt.max(6),
  complete: z.boolean(),
  cumulativeRuns: nonNegativeInt,
  cumulativeWickets: nonNegativeInt.max(10),
  runRate: rateNum,
}).strict();

export const ScoringMixSchema = z.object({
  dots: nonNegativeInt,
  onesTwosThrees: nonNegativeInt,
  fours: nonNegativeInt,
  sixes: nonNegativeInt,
  extras: nonNegativeInt,
}).strict();

export const ActiveCreaseSchema = z.object({
  strikerName: z.string().min(1).nullable(),
  nonStrikerName: z.string().min(1).nullable(),
  bowlerName: z.string().min(1).nullable(),
}).strict();

export const InningsScorecardResponseSchema = z.object({
  matchId: IdSchema,
  matchCycle: positiveInt,
  innings: InningsSchema,
  throughSeq: CursorSchema,
  available: z.boolean(),
  scoreboard: ScoreboardSchema.nullable(),
  extras: ExtrasBreakdownSchema,
  falls: z.array(InningsFallSchema),
  partnerships: z.array(InningsPartnershipSchema),
  overTotals: z.array(InningsOverTotalSchema),
  scoringMix: ScoringMixSchema,
  activeCrease: ActiveCreaseSchema.nullable(),
}).strict();

export const BallsPageResponseSchema = z.object({
  balls: z.array(BallSchema),
  hasMore: z.boolean(),
  nextBefore: CursorSchema.nullable(),
}).strict();

export const AiStatusResponseSchema = z.object({
  mode: z.enum(['real', 'degraded', 'test']),
  status: z.enum(['available', 'limited', 'unavailable']),
  label: z.string().min(1),
  circuitOpen: z.boolean().optional(),
}).strict();

export const PersonalRankResponseSchema = z.object({
  matchCycle: PositiveIntegerSchema,
  rank: PositiveIntegerSchema.nullable(),
  points: z.number().int().nonnegative(),
  predictionsCount: z.number().int().nonnegative(),
  exactHits: z.number().int().nonnegative(),
  adjacentHits: z.number().int().nonnegative(),
  misses: z.number().int().nonnegative(),
  currentStreak: z.number().int().nonnegative(),
  accuracyPct: z.number().finite().min(0).max(100),
  totalRanked: z.number().int().nonnegative(),
}).strict();

export const PushStatusResponseSchema = z.object({
  subscribed: z.boolean(),
  matchId: IdSchema,
}).strict();

export const HealthResponseSchema = z.object({ status: z.literal('ok') }).strict();
export const UnavailableHealthResponseSchema = z.object({ status: z.literal('unavailable') }).strict();
export const AuthResponseSchema = z.object({ token: z.string().min(1), user: UserSchema }).strict();
export const SignupResponseSchema = AuthResponseSchema;
export const LoginResponseSchema = AuthResponseSchema;
export const MatchesResponseSchema = z.array(MatchSchema);
export const BallsResponseSchema = z.object({ balls: z.array(BallSchema) }).strict();
export const PredictionResponseSchema = z.object({ prediction: PredictionSchema }).strict();
export const LeaderboardResponseSchema = z.array(LeaderSchema).max(50);
export const ChatResponseSchema = z.object({ message: MessageSchema }).strict();
export const AskResponseSchema = z.object({ answer: z.string().min(1) }).strict();
export const SimulateResponseSchema = z.object({ ball: BallSchema, scoreboard: ScoreboardSchema }).strict();
export const ChatHistoryResponseSchema = z.object({ messages: z.array(MessageSchema).max(100) }).strict();
export const PredictionHistoryResponseSchema = z.object({ predictions: z.array(PredictionSchema) }).strict();
export const SummariesResponseSchema = z.object({ summaries: z.array(SummarySchema) }).strict();
export const PushSubscribeResponseSchema = z.object({ subscribed: z.literal(true) }).strict();

export type SignupInput = z.infer<typeof SignupSchema>;
export type LoginInput = z.infer<typeof LoginSchema>;
export type PredictionInput = z.infer<typeof PredictionInputSchema>;
export type ChatInput = z.infer<typeof ChatInputSchema>;
export type AskInput = z.infer<typeof AskInputSchema>;
export type PushSubscribeInput = z.infer<typeof PushSubscribeInputSchema>;
export type PushUnsubscribeInput = z.infer<typeof PushUnsubscribeInputSchema>;
export type AuthResponse = z.infer<typeof AuthResponseSchema>;
export type HealthResponse = z.infer<typeof HealthResponseSchema>;
export type MatchesResponse = z.infer<typeof MatchesResponseSchema>;
export type BallsResponse = z.infer<typeof BallsResponseSchema>;
export type PredictionResponse = z.infer<typeof PredictionResponseSchema>;
export type LeaderboardResponse = z.infer<typeof LeaderboardResponseSchema>;
export type ChatResponse = z.infer<typeof ChatResponseSchema>;
export type AskResponse = z.infer<typeof AskResponseSchema>;
export type SimulateResponse = z.infer<typeof SimulateResponseSchema>;
export type ChatHistoryResponse = z.infer<typeof ChatHistoryResponseSchema>;
export type PredictionHistoryResponse = z.infer<typeof PredictionHistoryResponseSchema>;
export type SummariesResponse = z.infer<typeof SummariesResponseSchema>;
export type BallsPageResponse = z.infer<typeof BallsPageResponseSchema>;
export type AiStatusResponse = z.infer<typeof AiStatusResponseSchema>;
export type PersonalRankResponse = z.infer<typeof PersonalRankResponseSchema>;
export type PushStatusResponse = z.infer<typeof PushStatusResponseSchema>;
export type ExtrasBreakdown = z.infer<typeof ExtrasBreakdownSchema>;
export type ScoringMix = z.infer<typeof ScoringMixSchema>;
export type ActiveCrease = z.infer<typeof ActiveCreaseSchema>;
export type InningsScorecardResponse = z.infer<typeof InningsScorecardResponseSchema>;
