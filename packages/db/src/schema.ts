import { sql } from "drizzle-orm";
import { bigint, boolean, check, foreignKey, index, integer, jsonb, pgTable, primaryKey,
  text, timestamp, unique, uuid } from "drizzle-orm/pg-core";

const clock = sql`clock_timestamp()`;
const safeMax = sql`9007199254740991`;
const created = () => timestamp("created_at", { withTimezone: true }).notNull().default(clock);
const time = (name: string) => timestamp(name, { withTimezone: true });
const seq = (name: string) => bigint(name, { mode: "bigint" });

export const users = pgTable("users", {
  id: uuid("id").primaryKey().defaultRandom(),
  email: text("email").notNull().unique(),
  passwordHash: text("password_hash").notNull(),
  name: text("name").notNull(),
  role: text("role", { enum: ["fan", "admin"] }).notNull().default("fan"),
  createdAt: created(),
}, (t) => [
  check("users_email_check", sql`${t.email} = lower(btrim(${t.email})) AND length(${t.email}) > 0`),
  check("users_name_check", sql`length(btrim(${t.name})) BETWEEN 1 AND 60`),
  check("users_role_check", sql`${t.role} IN ('fan', 'admin')`),
]);

export const matches = pgTable("matches", {
  id: text("id").primaryKey(),
  title: text("title").notNull(),
  teamA: text("team_a").notNull(),
  teamB: text("team_b").notNull(),
  status: text("status", { enum: ["live", "innings_break", "completed"] }).notNull().default("live"),
  currentInnings: integer("current_innings").notNull().default(1),
  oversLimit: integer("overs_limit").notNull().default(20),
  matchCycle: integer("match_cycle").notNull().default(1),
  lastSeq: seq("last_seq").notNull().default(0n),
  nextDeliveryAt: time("next_delivery_at").notNull().default(clock),
  scoreState: jsonb("score_state"),
  nextPrediction: jsonb("next_prediction"),
  rosterVersion: integer("roster_version").notNull().default(1),
  createdAt: created(),
}, (t) => [
  check("matches_team_b_check", sql`${t.teamA} <> ${t.teamB}`),
  check("matches_status_check", sql`${t.status} IN ('live', 'innings_break', 'completed')`),
  check("matches_current_innings_check", sql`${t.currentInnings} IN (1, 2)`),
  check("matches_overs_limit_check", sql`${t.oversLimit} > 0`),
  check("matches_match_cycle_check", sql`${t.matchCycle} > 0`),
  check("matches_last_seq_check", sql`${t.lastSeq} BETWEEN 0 AND ${safeMax}`),
  check("matches_roster_version_check", sql`${t.rosterVersion} > 0`),
]);

export const rosters = pgTable("rosters", {
  matchId: text("match_id").notNull().references(() => matches.id),
  version: integer("version").notNull(),
  team: text("team").notNull(),
  position: integer("position").notNull(),
  playerName: text("player_name").notNull(),
  canBowl: boolean("can_bowl").notNull().default(false),
}, (t) => [
  primaryKey({ name: "rosters_pkey", columns: [t.matchId, t.version, t.team, t.position] }),
  unique("rosters_match_id_version_team_player_name_key").on(t.matchId, t.version, t.team, t.playerName),
  check("rosters_version_check", sql`${t.version} > 0`),
  check("rosters_position_check", sql`${t.position} BETWEEN 1 AND 11`),
  check("rosters_player_name_check", sql`length(btrim(${t.playerName})) > 0`),
]);

export const balls = pgTable("balls", {
  id: uuid("id").primaryKey().defaultRandom(),
  matchId: text("match_id").notNull().references(() => matches.id),
  seq: seq("seq").notNull(),
  matchCycle: integer("match_cycle").notNull(),
  innings: integer("innings").notNull(),
  overNumber: integer("over_number").notNull(),
  ballInOver: integer("ball_in_over").notNull(),
  isLegal: boolean("is_legal").notNull(),
  strikerName: text("striker_name").notNull(),
  nonStrikerName: text("non_striker_name").notNull(),
  bowlerName: text("bowler_name").notNull(),
  rosterVersion: integer("roster_version").notNull().default(1),
  runsOffBat: integer("runs_off_bat").notNull(),
  extrasRuns: integer("extras_runs").notNull(),
  extrasType: text("extras_type", { enum: ["none", "wide", "no_ball", "bye", "leg_bye"] }).notNull(),
  totalRuns: integer("total_runs").notNull(),
  isWicket: boolean("is_wicket").notNull(),
  wicketType: text("wicket_type"),
  dismissedBatter: text("dismissed_batter"),
  scoreAfter: jsonb("score_after").notNull(),
  slotAfter: jsonb("slot_after"),
  commentary: text("commentary"),
  commentarySource: text("commentary_source", { enum: ["model", "fallback"] }),
  createdAt: created(),
  serverTimestamp: seq("server_timestamp").notNull().default(sql`(extract(epoch FROM clock_timestamp()) * 1000)::bigint`),
}, (t) => [
  unique("balls_match_seq_key").on(t.matchId, t.seq),
  index("balls_over_idx").on(t.matchId, t.matchCycle, t.innings, t.overNumber, t.seq),
  index("balls_commentary_pending_idx").on(t.matchId, t.seq).where(sql`${t.commentary} IS NULL`),
  index("balls_match_cycle_innings_seq_idx").on(t.matchId, t.matchCycle, t.innings, t.seq),
  check("balls_seq_check", sql`${t.seq} BETWEEN 1 AND ${safeMax}`),
  check("balls_match_cycle_check", sql`${t.matchCycle} > 0`),
  check("balls_innings_check", sql`${t.innings} IN (1, 2)`),
  check("balls_over_number_check", sql`${t.overNumber} > 0`),
  check("balls_non_striker_name_check", sql`${t.strikerName} <> ${t.nonStrikerName}`),
  check("balls_roster_version_check", sql`${t.rosterVersion} > 0`),
  check("balls_runs_off_bat_check", sql`${t.runsOffBat} >= 0`),
  check("balls_extras_runs_check", sql`${t.extrasRuns} >= 0`),
  check("balls_extras_type_check", sql`${t.extrasType} IN ('none', 'wide', 'no_ball', 'bye', 'leg_bye')`),
  check("balls_total_runs_check", sql`${t.totalRuns} = ${t.runsOffBat} + ${t.extrasRuns}`),
  check("balls_commentary_source_check", sql`${t.commentarySource} IN ('model', 'fallback')`),
  check("balls_slot_check", sql`(${t.isLegal} AND ${t.ballInOver} BETWEEN 1 AND 6) OR (NOT ${t.isLegal} AND ${t.ballInOver} BETWEEN 0 AND 5)`),
  check("balls_legal_check", sql`${t.isLegal} = (${t.extrasType} NOT IN ('wide', 'no_ball'))`),
  check("balls_extras_check", sql`(${t.extrasType} = 'none' AND ${t.extrasRuns} = 0) OR
    (${t.extrasType} = 'no_ball' AND ${t.extrasRuns} = 1) OR
    (${t.extrasType} IN ('wide', 'bye', 'leg_bye') AND ${t.extrasRuns} > 0 AND ${t.runsOffBat} = 0)`),
  check("balls_dismissal_check", sql`(${t.isWicket} AND ${t.wicketType} IS NOT NULL AND ${t.dismissedBatter} IS NOT NULL
    AND ${t.dismissedBatter} IN (${t.strikerName}, ${t.nonStrikerName}))
    OR (NOT ${t.isWicket} AND ${t.wicketType} IS NULL AND ${t.dismissedBatter} IS NULL)`),
  check("balls_timestamp_check", sql`${t.serverTimestamp} BETWEEN 0 AND ${safeMax}`),
]);

export const predictions = pgTable("predictions", {
  id: uuid("id").primaryKey().defaultRandom(),
  matchId: text("match_id").notNull().references(() => matches.id),
  matchCycle: integer("match_cycle").notNull(),
  userId: uuid("user_id").notNull().references(() => users.id),
  innings: integer("innings").notNull(),
  overNumber: integer("over_number").notNull(),
  bucket: text("bucket", { enum: ["0-5", "6-10", "11+"] }).notNull(),
  status: text("status", { enum: ["pending", "scored", "void"] }).notNull().default("pending"),
  pointsAwarded: integer("points_awarded"),
  scoredAt: time("scored_at"),
  createdAt: created(),
}, (t) => [
  unique("predictions_slot_key").on(t.matchId, t.matchCycle, t.userId, t.innings, t.overNumber),
  index("predictions_settle_idx").on(t.matchId, t.matchCycle, t.innings, t.overNumber, t.status),
  index("predictions_history_idx").on(t.matchId, t.userId, t.matchCycle),
  check("predictions_match_cycle_check", sql`${t.matchCycle} > 0`),
  check("predictions_innings_check", sql`${t.innings} IN (1, 2)`),
  check("predictions_over_number_check", sql`${t.overNumber} > 0`),
  check("predictions_bucket_check", sql`${t.bucket} IN ('0-5', '6-10', '11+')`),
  check("predictions_status_check", sql`${t.status} IN ('pending', 'scored', 'void')`),
  check("predictions_score_check", sql`(${t.status} IN ('pending', 'void') AND ${t.pointsAwarded} IS NULL AND ${t.scoredAt} IS NULL)
    OR (${t.status} = 'scored' AND ${t.pointsAwarded} IS NOT NULL AND ${t.pointsAwarded} IN (0, 3, 10) AND ${t.scoredAt} IS NOT NULL)`),
]);

export const chatMessages = pgTable("chat_messages", {
  id: uuid("id").primaryKey().defaultRandom(),
  matchId: text("match_id").notNull().references(() => matches.id),
  userId: uuid("user_id").notNull().references(() => users.id),
  userName: text("user_name").notNull(),
  text: text("text").notNull(),
  createdAt: created(),
}, (t) => [
  check("chat_messages_text_check", sql`length(btrim(${t.text})) BETWEEN 1 AND 300`),
  index("chat_history_idx").on(t.matchId, t.createdAt.desc(), t.id.desc()),
]);

export const inningsSummaries = pgTable("innings_summaries", {
  id: uuid("id").primaryKey().defaultRandom(),
  matchId: text("match_id").notNull().references(() => matches.id),
  matchCycle: integer("match_cycle").notNull(),
  innings: integer("innings").notNull(),
  throughSeq: seq("through_seq").notNull(),
  summaryText: text("summary_text").notNull(),
  highlightsJson: jsonb("highlights_json").notNull(),
  createdAt: created(),
}, (t) => [
  unique().on(t.matchId, t.matchCycle, t.innings),
  foreignKey({ columns: [t.matchId, t.throughSeq], foreignColumns: [balls.matchId, balls.seq] }),
  check("innings_summaries_match_cycle_check", sql`${t.matchCycle} > 0`),
  check("innings_summaries_innings_check", sql`${t.innings} IN (1, 2)`),
  check("innings_summaries_summary_text_check", sql`length(btrim(${t.summaryText})) > 0`),
  check("innings_summaries_highlights_json_check", sql`jsonb_typeof(${t.highlightsJson}) = 'array' AND jsonb_array_length(${t.highlightsJson}) = 3
    AND jsonb_typeof(${t.highlightsJson}->0) = 'string' AND length(btrim(${t.highlightsJson}->>0)) > 0
    AND jsonb_typeof(${t.highlightsJson}->1) = 'string' AND length(btrim(${t.highlightsJson}->>1)) > 0
    AND jsonb_typeof(${t.highlightsJson}->2) = 'string' AND length(btrim(${t.highlightsJson}->>2)) > 0`),
]);

export const outbox = pgTable("outbox", {
  id: uuid("id").primaryKey().defaultRandom(),
  eventKey: text("event_key").notNull().unique(),
  matchId: text("match_id").notNull().references(() => matches.id),
  kind: text("kind").notNull(),
  relatedSeq: seq("related_seq"),
  payload: jsonb("payload").notNull(),
  createdAt: created(),
  availableAt: time("available_at").notNull().default(clock),
  leaseUntil: time("lease_until"),
  leaseOwner: text("lease_owner"),
  attempts: integer("attempts").notNull().default(0),
  dispatchedAt: time("dispatched_at"),
}, (t) => [
  foreignKey({ columns: [t.matchId, t.relatedSeq], foreignColumns: [balls.matchId, balls.seq] }),
  index("outbox_pending_idx").on(t.availableAt, t.createdAt, t.id).where(sql`${t.dispatchedAt} IS NULL`),
  index("outbox_dispatched_cleanup_idx").on(t.dispatchedAt).where(sql`${t.dispatchedAt} IS NOT NULL`),
  check("outbox_attempts_check", sql`${t.attempts} >= 0`),
]);

export const jobs = pgTable("jobs", {
  id: uuid("id").primaryKey().defaultRandom(),
  jobKey: text("job_key").notNull().unique(),
  kind: text("kind").notNull(),
  matchId: text("match_id").notNull().references(() => matches.id),
  matchCycle: integer("match_cycle").notNull(),
  innings: integer("innings"),
  throughSeq: seq("through_seq"),
  state: text("state", { enum: ["pending", "running", "completed", "failed"] }).notNull().default("pending"),
  availableAt: time("available_at").notNull().default(clock),
  leaseOwner: text("lease_owner"),
  leaseUntil: time("lease_until"),
  attempts: integer("attempts").notNull().default(0),
  lastErrorCode: text("last_error_code"),
  completedAt: time("completed_at"),
}, (t) => [
  foreignKey({ columns: [t.matchId, t.throughSeq], foreignColumns: [balls.matchId, balls.seq] }),
  index("jobs_claim_idx").on(t.state, t.availableAt, t.leaseUntil),
  index("jobs_completed_cleanup_idx").on(t.completedAt).where(sql`${t.state} = 'completed'`),
  index("jobs_failed_idx").on(t.kind, t.availableAt).where(sql`${t.state} = 'failed'`),
  check("jobs_match_cycle_check", sql`${t.matchCycle} > 0`),
  check("jobs_innings_check", sql`${t.innings} IN (1, 2)`),
  check("jobs_state_check", sql`${t.state} IN ('pending', 'running', 'completed', 'failed')`),
  check("jobs_attempts_check", sql`${t.attempts} >= 0`),
]);

export const pushSubscriptions = pgTable("push_subscriptions", {
  id: uuid("id").primaryKey().defaultRandom(),
  userId: uuid("user_id").notNull().references(() => users.id),
  matchId: text("match_id").notNull().references(() => matches.id),
  endpoint: text("endpoint").notNull(),
  p256dh: text("p256dh").notNull(),
  auth: text("auth").notNull(),
  createdAt: created(),
  revokedAt: time("revoked_at"),
}, (t) => [
  unique().on(t.matchId, t.endpoint),
  index("push_active_idx").on(t.matchId).where(sql`${t.revokedAt} IS NULL`),
]);

export const pushDeliveries = pgTable("push_deliveries", {
  subscriptionId: uuid("subscription_id").notNull().references(() => pushSubscriptions.id),
  matchId: text("match_id").notNull().references(() => matches.id),
  seq: seq("seq").notNull(),
  state: text("state", { enum: ["pending", "running", "completed", "failed"] }).notNull().default("pending"),
  attempts: integer("attempts").notNull().default(0),
  updatedAt: time("updated_at").notNull().default(clock),
}, (t) => [
  primaryKey({ name: "push_deliveries_pkey", columns: [t.subscriptionId, t.matchId, t.seq] }),
  foreignKey({ columns: [t.matchId, t.seq], foreignColumns: [balls.matchId, balls.seq] }),
  check("push_deliveries_state_check", sql`${t.state} IN ('pending', 'running', 'completed', 'failed')`),
  check("push_deliveries_attempts_check", sql`${t.attempts} >= 0`),
]);
