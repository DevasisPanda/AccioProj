import type { ErrorRequestHandler } from 'express';
import { ZodError } from 'zod';

export class HttpError extends Error {
  constructor(public readonly status: number, message: string, public readonly detail?: { reason?: string; retryAfter?: number }) {
    super(message);
  }
}

export function isUniqueViolation(error: unknown): boolean {
  return typeof error === 'object' && error !== null && 'code' in error && error.code === '23505';
}

export const errorHandler: ErrorRequestHandler = (error: unknown, _req, res, _next) => {
  if (res.headersSent) { res.end(); return; }
  if (error instanceof HttpError) {
    if (error.detail?.retryAfter !== undefined) res.setHeader('Retry-After', String(error.detail.retryAfter));
    res.status(error.status).json({ error: error.message, ...(error.detail?.reason ? { reason: error.detail.reason } : {}) });
    return;
  }
  if (error instanceof ZodError || error instanceof SyntaxError) {
    res.status(400).json({ error: 'Invalid request' });
    return;
  }
  if (typeof error === 'object' && error !== null && 'status' in error && error.status === 413) {
    res.status(413).json({ error: 'Request body too large' });
    return;
  }
  console.error('request_failed', error instanceof Error ? error.name : 'Unknown');
  res.status(503).json({ error: 'Service temporarily unavailable' });
};
