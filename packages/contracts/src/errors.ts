import { z } from 'zod';

export const PREDICTION_LOCKED = 'Predictions for this over are locked';
export const PREDICTION_DUPLICATE = 'Prediction already submitted for this over';
export const CHAT_RATE_LIMITED = 'Rate limit exceeded. Max 5 messages per 10 seconds.';
export const CHAT_MODERATION_BLOCKED = 'Message blocked by moderation';

export const ErrorResponseSchema = z.object({ error: z.string().min(1) }).strict();
export const ModerationErrorResponseSchema = z.object({
  error: z.literal(CHAT_MODERATION_BLOCKED),
  reason: z.string().min(1),
}).strict();
export type ErrorResponse = z.infer<typeof ErrorResponseSchema>;
export type ModerationErrorResponse = z.infer<typeof ModerationErrorResponseSchema>;
