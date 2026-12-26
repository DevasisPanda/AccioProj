import { readSnapshot, safeSequence, type Pool } from "./connection.js";

export interface MatchReconciliationResult {
  ok: boolean;
  matchId: string;
  lastSeq: number;
  maxSeq: number;
  minSeq: number;
  totalBalls: number;
  issues: string[];
}

/**
 * Verifies that matches.last_seq agrees with MAX(balls.seq) and that committed
 * deliveries form a contiguous 1..last_seq sequence without gaps or duplicates.
 * Run before admitting writes after a backup restore or manual recovery.
 */
export async function reconcileMatchState(
  pool: Pool,
  matchId: string,
): Promise<MatchReconciliationResult> {
  return readSnapshot(pool, async (client) => {
    const match = await client.query<{ last_seq: string }>(
      "SELECT last_seq FROM matches WHERE id = $1",
      [matchId],
    );
    if (!match.rows[0]) {
      throw new Error(`Match not found during reconciliation: ${matchId}`);
    }
    const lastSeq = safeSequence(match.rows[0].last_seq);
    const stats = await client.query<{
      total_balls: string;
      min_seq: string;
      max_seq: string;
    }>(
      `SELECT COUNT(*)::bigint AS total_balls,
              COALESCE(MIN(seq), 0)::bigint AS min_seq,
              COALESCE(MAX(seq), 0)::bigint AS max_seq
       FROM balls
       WHERE match_id = $1`,
      [matchId],
    );
    const row = stats.rows[0];
    const totalBalls = safeSequence(row?.total_balls ?? "0");
    const minSeq = safeSequence(row?.min_seq ?? "0");
    const maxSeq = safeSequence(row?.max_seq ?? "0");
    const issues: string[] = [];

    if (lastSeq !== maxSeq) {
      issues.push(`matches.last_seq (${lastSeq}) does not equal MAX(balls.seq) (${maxSeq})`);
    }
    if (totalBalls === 0) {
      if (lastSeq !== 0 || maxSeq !== 0) {
        issues.push(`No ball rows exist for match while last_seq=${lastSeq}`);
      }
    } else {
      if (minSeq !== 1) {
        issues.push(`Expected first delivery seq=1 but found min_seq=${minSeq}`);
      }
      if (totalBalls !== maxSeq) {
        const gap = await client.query<{ prev_seq: string; seq: string }>(
          `SELECT prev_seq, seq FROM (
             SELECT seq, LAG(seq, 1, 0) OVER (ORDER BY seq) AS prev_seq
             FROM balls
             WHERE match_id = $1
           ) ordered
           WHERE seq <> prev_seq + 1
           ORDER BY seq
           LIMIT 1`,
          [matchId],
        );
        if (gap.rows[0]) {
          issues.push(
            `Sequence discontinuity between seq=${safeSequence(gap.rows[0].prev_seq)} and seq=${safeSequence(gap.rows[0].seq)}`,
          );
        } else {
          issues.push(`Expected ${maxSeq} contiguous deliveries but found ${totalBalls}`);
        }
      }
    }

    return {
      ok: issues.length === 0,
      matchId,
      lastSeq,
      maxSeq,
      minSeq,
      totalBalls,
      issues,
    };
  });
}
