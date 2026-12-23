import { z } from 'zod';
import {
  BallSchema, ScoreboardSchema, SlotSchema, SequenceSchema, IdSchema, CursorSchema,
  NonNegativeIntegerSchema, PositiveIntegerSchema, InningsSchema, LeaderSchema, MessageSchema, SummarySchema,
} from './models.js';

export const BallEventSchema = z.object({
  type: z.literal('ball'),
  matchId: IdSchema,
  seq: SequenceSchema,
  ball: BallSchema,
  scoreboard: ScoreboardSchema,
  serverTimestamp: NonNegativeIntegerSchema,
  nextPrediction: SlotSchema.nullable(),
}).strict();

export const CommentaryEventSchema = z.object({
  type: z.literal('commentary'),
  matchId: IdSchema,
  seq: SequenceSchema,
  commentary: z.string().min(1),
}).strict();

export const LeaderboardEventSchema = z.object({
  type: z.literal('leaderboard'),
  matchId: IdSchema,
  matchCycle: PositiveIntegerSchema,
  throughSeq: CursorSchema,
  leaderboard: z.array(LeaderSchema).max(50),
}).strict();

export const ChatEventSchema = z.object({
  type: z.literal('chat'),
  matchId: IdSchema,
  message: MessageSchema,
}).strict();

export const InningsSummaryEventSchema = z.object({
  type: z.literal('innings_summary'),
  matchId: IdSchema,
  matchCycle: PositiveIntegerSchema,
  innings: InningsSchema,
  summary: SummarySchema,
}).strict();

export const SyncedEventSchema = z.object({
  type: z.literal('synced'),
  matchId: IdSchema,
  throughSeq: CursorSchema,
}).strict();

export const MatchEventSchema = z.discriminatedUnion('type', [
  BallEventSchema, CommentaryEventSchema, LeaderboardEventSchema,
  ChatEventSchema, InningsSummaryEventSchema, SyncedEventSchema,
]).superRefine((event, context) => {
  if (event.type === 'ball') {
    if (event.ball.matchId !== event.matchId || event.ball.seq !== event.seq
      || event.scoreboard.throughSeq !== event.seq || event.ball.serverTimestamp !== event.serverTimestamp
      || event.scoreboard.matchCycle !== event.ball.matchCycle || event.scoreboard.innings !== event.ball.innings) {
      context.addIssue({ code: 'custom', message: 'Ball event references must agree with the delivery' });
    }
  } else if (event.type === 'chat') {
    if (event.message.matchId !== event.matchId) {
      context.addIssue({ code: 'custom', message: 'Message match does not agree with event' });
    }
  } else if (event.type === 'innings_summary') {
    if (event.summary.matchId !== event.matchId || event.summary.matchCycle !== event.matchCycle
      || event.summary.innings !== event.innings) {
      context.addIssue({ code: 'custom', message: 'Summary scope does not agree with event' });
    }
  }
});

export type BallEvent = z.infer<typeof BallEventSchema>;
export type CommentaryEvent = z.infer<typeof CommentaryEventSchema>;
export type LeaderboardEvent = z.infer<typeof LeaderboardEventSchema>;
export type ChatEvent = z.infer<typeof ChatEventSchema>;
export type InningsSummaryEvent = z.infer<typeof InningsSummaryEventSchema>;
export type SyncedEvent = z.infer<typeof SyncedEventSchema>;
export type MatchEvent = z.infer<typeof MatchEventSchema>;
