CREATE INDEX IF NOT EXISTS outbox_dispatched_cleanup_idx ON outbox (dispatched_at) WHERE dispatched_at IS NOT NULL;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS jobs_completed_cleanup_idx ON jobs (completed_at) WHERE state = 'completed';
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS jobs_failed_idx ON jobs (kind, available_at) WHERE state = 'failed';
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS balls_commentary_pending_idx ON balls (match_id, seq) WHERE commentary IS NULL;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS balls_match_cycle_innings_seq_idx ON balls (match_id, match_cycle, innings, seq);
