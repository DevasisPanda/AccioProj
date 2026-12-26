import { Award, Check, Flag, LockKeyhole, Medal, RefreshCw, Trophy, TrendingUp } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  LeaderboardResponseSchema,
  PersonalRankResponseSchema,
  PredictionHistoryResponseSchema,
  PredictionResponseSchema,
  type AuthResponse,
  type Ball,
  type Bucket,
  type Leader,
  type Match,
  type PersonalRankResponse,
  type Prediction,
  type Slot,
} from "@krikbuzz/contracts";
import { ApiError, errorText, request } from "../data/http.js";
import type { PanelState } from "../data/matchStore.js";

const buckets: Bucket[] = ["0-5", "6-10", "11+"];
const descriptions = ["Quiet over", "Steady runs", "Big over"];

function same(slot: Slot | null, pick: Prediction | Slot): boolean {
  return !!slot && slot.matchCycle === pick.matchCycle && slot.innings === pick.innings && slot.over === pick.over;
}

function pointsLabel(pick: Prediction): string {
  if (pick.status === "void") return "Over never started";
  if (pick.status !== "scored") return "Awaiting over";
  if (pick.pointsAwarded === 10) return "Exact (+10)";
  if (pick.pointsAwarded === 3) return "Adjacent (+3)";
  return "Miss (0)";
}

export function PredictionPanel({
  match,
  balls = [],
  leaders,
  leadersState,
  onRetryLeaders,
  session,
  writable,
  revision,
  onAuth,
  refresh,
}: {
  match: Match;
  balls?: Ball[];
  leaders: Leader[];
  leadersState?: PanelState;
  onRetryLeaders?: () => void;
  session: AuthResponse | null;
  writable: boolean;
  revision: number;
  onAuth: () => void;
  refresh: () => void;
}) {
  const slot = match.nextPrediction;
  const [selection, setSelection] = useState<{ slot: Slot; bucket: Bucket } | null>(null);
  const [predictions, setPredictions] = useState<Prediction[]>([]);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");
  const [historyState, setHistoryState] = useState<PanelState>({ status: "idle", error: "", lastLoadedAt: null });
  const [personalRank, setPersonalRank] = useState<PersonalRankResponse | null>(null);
  const [boardCycle, setBoardCycle] = useState<"current" | "previous">("current");
  const [previousLeaders, setPreviousLeaders] = useState<Leader[]>([]);
  const [prevBoardState, setPrevBoardState] = useState<PanelState>({ status: "idle", error: "", lastLoadedAt: null });

  // BUG-04: Track session & mutation revisions plus abort controllers for POST/GET/rank.
  const sessionRevRef = useRef(0);
  const mutationRevRef = useRef(0);
  const postAbortRef = useRef<AbortController | null>(null);
  const getAbortRef = useRef<AbortController | null>(null);
  const rankAbortRef = useRef<AbortController | null>(null);
  const prevBoardAbortRef = useRef<AbortController | null>(null);
  const base = `/api/matches/${encodeURIComponent(match.id)}`;

  useEffect(() => {
    if (selection && !same(slot, selection.slot)) {
      setSelection(null);
      setNotice("That over has started. Choose the next available over.");
    }
  }, [slot, selection]);

  // Reset all private prediction state and cancel in-flight requests on logout, account switch, or match change.
  useEffect(() => {
    sessionRevRef.current += 1;
    postAbortRef.current?.abort();
    postAbortRef.current = null;
    getAbortRef.current?.abort();
    getAbortRef.current = null;
    rankAbortRef.current?.abort();
    rankAbortRef.current = null;
    setSelection(null);
    setPredictions([]);
    setNotice("");
    setBusy(false);
    setPersonalRank(null);
    setHistoryState({ status: "idle", error: "", lastLoadedAt: null });
  }, [session?.token, match.id]);

  useEffect(() => {
    prevBoardAbortRef.current?.abort();
    prevBoardAbortRef.current = null;
    setBoardCycle("current");
    setPreviousLeaders([]);
    setPrevBoardState({ status: "idle", error: "", lastLoadedAt: null });
  }, [match.id, match.matchCycle]);

  useEffect(() => () => {
    sessionRevRef.current += 1;
    postAbortRef.current?.abort();
    getAbortRef.current?.abort();
    rankAbortRef.current?.abort();
    prevBoardAbortRef.current?.abort();
  }, []);

  const loadHistory = useCallback(() => {
    if (!session) return;
    getAbortRef.current?.abort();
    const controller = new AbortController();
    getAbortRef.current = controller;
    const rev = sessionRevRef.current;
    const capturedMutationRev = mutationRevRef.current;
    setHistoryState((prev) => ({
      ...prev,
      status: prev.lastLoadedAt ? "retrying" : prev.status === "error" ? "retrying" : "loading",
      error: "",
    }));
    void request(base + "/predictions/me", PredictionHistoryResponseSchema, {
      token: session.token,
      signal: controller.signal,
    }).then(({ predictions: history }) => {
      if (controller.signal.aborted || rev !== sessionRevRef.current) return;
      if (capturedMutationRev < mutationRevRef.current) {
        // An accepted POST completed while this GET was in flight: merge so newer picks never vanish.
        setPredictions((current) => {
          const merged = new Map(history.map((item) => [item.id, item]));
          for (const item of current) {
            if (!merged.has(item.id)) merged.set(item.id, item);
          }
          return [...merged.values()];
        });
      } else {
        setPredictions(history);
      }
      setHistoryState({ status: "loaded", error: "", lastLoadedAt: Date.now() });
    }).catch((failure) => {
      if (controller.signal.aborted || rev !== sessionRevRef.current) return;
      const message = errorText(failure);
      setHistoryState((prev) => ({
        status: prev.lastLoadedAt ? "stale" : "error",
        error: message,
        lastLoadedAt: prev.lastLoadedAt,
      }));
    }).finally(() => {
      if (getAbortRef.current === controller) getAbortRef.current = null;
    });
  }, [base, session]);

  useEffect(() => {
    if (!session) return;
    loadHistory();
  }, [session, revision, loadHistory]);

  useEffect(() => {
    if (!session) return;
    rankAbortRef.current?.abort();
    const controller = new AbortController();
    rankAbortRef.current = controller;
    const rev = sessionRevRef.current;
    void request(`${base}/leaderboard/me?cycle=${match.matchCycle}`, PersonalRankResponseSchema, {
      token: session.token,
      signal: controller.signal,
    }).then((data) => {
      if (!controller.signal.aborted && rev === sessionRevRef.current) {
        setPersonalRank(data);
      }
    }).catch(() => {
      // Gracefully fall back to locally derived stats when /leaderboard/me is unavailable.
      if (!controller.signal.aborted && rev === sessionRevRef.current) {
        setPersonalRank(null);
      }
    }).finally(() => {
      if (rankAbortRef.current === controller) rankAbortRef.current = null;
    });
  }, [base, session, match.matchCycle, revision]);

  async function loadPreviousBoard() {
    const prevCycle = match.matchCycle - 1;
    if (prevCycle < 1) return;
    prevBoardAbortRef.current?.abort();
    const controller = new AbortController();
    prevBoardAbortRef.current = controller;
    setPrevBoardState((prev) => ({ ...prev, status: "loading", error: "" }));
    try {
      const board = await request(`${base}/leaderboard?cycle=${prevCycle}`, LeaderboardResponseSchema, {
        signal: controller.signal,
      });
      if (!controller.signal.aborted) {
        setPreviousLeaders(board);
        setPrevBoardState({ status: "loaded", error: "", lastLoadedAt: Date.now() });
      }
    } catch (failure) {
      if (!controller.signal.aborted) {
        setPrevBoardState({ status: "error", error: errorText(failure), lastLoadedAt: null });
      }
    } finally {
      if (prevBoardAbortRef.current === controller) prevBoardAbortRef.current = null;
    }
  }

  const overRunsMap = useMemo(() => {
    const map = new Map<string, number>();
    for (const ball of balls) {
      const key = `${ball.matchCycle}/${ball.innings}/${ball.overNumber}`;
      map.set(key, (map.get(key) ?? 0) + ball.totalRuns);
    }
    return map;
  }, [balls]);

  const localStats = useMemo(() => {
    const cycleScored = predictions
      .filter((p) => p.matchCycle === match.matchCycle && p.status === "scored")
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt));
    const points = cycleScored.reduce((sum, p) => sum + (p.pointsAwarded ?? 0), 0);
    const exactHits = cycleScored.filter((p) => p.pointsAwarded === 10).length;
    const accuracyPct = cycleScored.length ? Math.round((exactHits / cycleScored.length) * 100) : 0;
    let streak = 0;
    for (let i = cycleScored.length - 1; i >= 0; i--) {
      if ((cycleScored[i]!.pointsAwarded ?? 0) > 0) streak += 1;
      else break;
    }
    return { points, count: cycleScored.length, exactHits, accuracyPct, streak };
  }, [predictions, match.matchCycle]);

  const existing = slot ? predictions.find((pick) => same(slot, pick)) : undefined;

  async function submit() {
    if (!selection || !same(slot, selection.slot) || !writable || busy || existing) return;
    if (!session) { onAuth(); return; }
    const { slot: chosen, bucket } = selection;
    const rev = sessionRevRef.current;
    postAbortRef.current?.abort();
    const controller = new AbortController();
    postAbortRef.current = controller;
    setBusy(true);
    setNotice("");
    try {
      const { prediction } = await request(base + "/predictions", PredictionResponseSchema, {
        token: session.token,
        method: "POST",
        cycle: chosen.matchCycle,
        body: { innings: chosen.innings, over: chosen.over, bucket },
        signal: controller.signal,
      });
      if (controller.signal.aborted || rev !== sessionRevRef.current) return;
      mutationRevRef.current += 1;
      setPredictions((prior) => [...new Map([...prior, prediction].map((item) => [item.id, item])).values()]);
      setNotice(`Prediction saved for over ${chosen.over}.`);
      setSelection(null);
    } catch (failure) {
      if (controller.signal.aborted || rev !== sessionRevRef.current) return;
      setNotice(failure instanceof ApiError && failure.status === 409 ? failure.message : errorText(failure));
      refresh();
    } finally {
      if (rev === sessionRevRef.current && postAbortRef.current === controller) {
        postAbortRef.current = null;
        setBusy(false);
      }
    }
  }

  const activeBoard = boardCycle === "current" ? leaders : previousLeaders;
  const activeBoardState = boardCycle === "current" ? leadersState : prevBoardState;
  const activeBoardCycleNum = boardCycle === "current" ? match.matchCycle : match.matchCycle - 1;
  const retryActiveBoard = () => {
    if (boardCycle === "current") onRetryLeaders?.();
    else void loadPreviousBoard();
  };

  return (
    <div className="interaction-body">
      <section aria-labelledby="predict-title">
        <div className="section-heading">
          <div className="feature-icon feature-icon--green"><TrendingUp size={20} aria-hidden="true" /></div>
          <div>
            <h2 id="predict-title">Predict the next over</h2>
            <p>How many runs will be scored?</p>
          </div>
        </div>
        {slot ? (
          <div className="open-slot">
            <span className="open-slot-label">
              <Flag size={14} aria-hidden="true" /> Game {slot.matchCycle} · Innings {slot.innings} · Over {slot.over}
            </span>
            <span className="status-open"><span className="live-dot" aria-hidden="true" /> Open</span>
          </div>
        ) : (
          <p className="availability"><LockKeyhole size={16} aria-hidden="true" /> Locked — waiting for the next open over.</p>
        )}
        <fieldset className="bucket-grid" disabled={!slot || busy || !!existing || !writable}>
          <legend className="sr-only">Expected runs in the over</legend>
          {buckets.map((bucket, index) => (
            <label
              key={bucket}
              className={`bucket ${(selection?.bucket ?? existing?.bucket) === bucket ? "bucket-selected" : ""}`}
            >
              <input
                type="radio"
                name="bucket"
                value={bucket}
                checked={selection?.bucket === bucket || existing?.bucket === bucket}
                onChange={() => { if (slot) setSelection({ slot, bucket }); setNotice(""); }}
              />
              <span className="bucket-main">{bucket}</span>
              <small>{descriptions[index]}</small>
            </label>
          ))}
        </fieldset>
        <button
          type="button"
          className="primary-button full-button"
          disabled={!slot || !!existing || busy || !writable || !selection}
          onClick={() => void submit()}
        >
          {existing ? <><Check size={17} aria-hidden="true" /> Prediction saved</> : busy ? "Submitting…" : !session ? "Log in to predict" : "Submit prediction"}
        </button>
        <div className="scoring-rule">
          <span><b>10</b> exact</span>
          <span><b>3</b> adjacent</span>
          <span><b>0</b> miss</span>
        </div>
        {notice && <p className="inline-notice" role="status">{notice}</p>}
        {!writable && <p className="availability">Predictions reopen after the match synchronizes.</p>}
      </section>

      {session && (personalRank || localStats.count > 0) && (
        <section className="subsection personal-stats" aria-label="Your season stats">
          <div className="stats-strip">
            <div>
              <span>Rank</span>
              <strong>{personalRank?.rank ? `#${personalRank.rank}` : "—"}</strong>
              {personalRank && personalRank.totalRanked > 0 && <small>of {personalRank.totalRanked}</small>}
            </div>
            <div>
              <span>Points</span>
              <strong>{personalRank ? personalRank.points : localStats.points}</strong>
            </div>
            <div>
              <span>Accuracy</span>
              <strong>{personalRank ? `${Math.round(personalRank.accuracyPct)}%` : `${localStats.accuracyPct}%`}</strong>
            </div>
            <div>
              <span>Streak</span>
              <strong>{personalRank ? personalRank.currentStreak : localStats.streak}</strong>
            </div>
          </div>
        </section>
      )}

      <section className="subsection" aria-labelledby="recent-picks">
        <div className="subsection-header">
          <h3 id="recent-picks">Your predictions</h3>
          {session && (historyState.status === "error" || historyState.status === "stale") && (
            <button type="button" className="text-retry" onClick={loadHistory}>
              <RefreshCw size={13} aria-hidden="true" /> Retry
            </button>
          )}
        </div>
        {!session ? (
          <p className="empty-inline">Sign in to keep a record of your picks and points.</p>
        ) : historyState.status === "error" && !predictions.length ? (
          <div className="panel-error-box" role="alert">
            <p>{historyState.error || "Could not load your predictions."}</p>
            <button type="button" className="outline-button" onClick={loadHistory}>
              <RefreshCw size={14} aria-hidden="true" /> Retry
            </button>
          </div>
        ) : historyState.status === "loading" && !predictions.length ? (
          <p className="empty-inline">Loading predictions…</p>
        ) : !predictions.length ? (
          <p className="empty-inline">Your first pick will appear here.</p>
        ) : (
          <>
            {historyState.status === "stale" && (
              <p className="stale-note" role="status">Showing cached picks — refresh failed.</p>
            )}
            <ul className="pick-list">
              {[...predictions].sort((a, b) => b.createdAt.localeCompare(a.createdAt)).slice(0, 6).map((pick) => {
                const actualRuns = overRunsMap.get(`${pick.matchCycle}/${pick.innings}/${pick.over}`);
                return (
                  <li key={pick.id}>
                    <span>
                      Over {pick.over} · Innings {pick.innings}
                      <small>
                        Game {pick.matchCycle}
                        {pick.status === "scored" && actualRuns !== undefined ? ` · Actual ${actualRuns} runs` : ""}
                        {pick.status === "void" ? " · Over never started" : ""}
                      </small>
                    </span>
                    <strong>{pick.bucket}</strong>
                    <span
                      className={
                        pick.status === "scored"
                          ? (pick.pointsAwarded === 10 ? "points-chip points-chip--exact" : pick.pointsAwarded === 3 ? "points-chip" : "muted")
                          : "muted"
                      }
                      title={pointsLabel(pick)}
                    >
                      {pick.status === "scored"
                        ? (pick.pointsAwarded && pick.pointsAwarded > 0 ? `+${pick.pointsAwarded}` : "0")
                        : pick.status === "void"
                          ? "Void"
                          : "Pending"}
                    </span>
                  </li>
                );
              })}
            </ul>
          </>
        )}
      </section>

      <section className="subsection board" aria-labelledby="board-title">
        <div className="section-heading">
          <div className="feature-icon feature-icon--gold"><Trophy size={19} aria-hidden="true" /></div>
          <div className="board-heading-text">
            <h3 id="board-title">Fan leaderboard</h3>
            <p>Game {activeBoardCycleNum} · {boardCycle === "current" ? "Live standings" : "Final standings"}</p>
          </div>
          {match.matchCycle > 1 && (
            <div className="segmented board-toggle" aria-label="Leaderboard game">
              <button
                type="button"
                className={boardCycle === "current" ? "selected" : ""}
                aria-pressed={boardCycle === "current"}
                onClick={() => setBoardCycle("current")}
              >
                Now
              </button>
              <button
                type="button"
                className={boardCycle === "previous" ? "selected" : ""}
                aria-pressed={boardCycle === "previous"}
                onClick={() => {
                  setBoardCycle("previous");
                  if (!previousLeaders.length) void loadPreviousBoard();
                }}
              >
                G{match.matchCycle - 1}
              </button>
            </div>
          )}
        </div>

        {activeBoardState?.status === "error" && !activeBoard.length ? (
          <div className="panel-error-box" role="alert">
            <p>{activeBoardState.error || "Could not load leaderboard standings."}</p>
            <button type="button" className="outline-button" onClick={retryActiveBoard}>
              <RefreshCw size={14} aria-hidden="true" /> Retry
            </button>
          </div>
        ) : activeBoardState?.status === "loading" && !activeBoard.length ? (
          <p className="empty-inline">Loading leaderboard…</p>
        ) : !activeBoard.length ? (
          <div className="empty-inline with-icon">
            <Medal size={20} aria-hidden="true" /> No points yet. Make the first winning pick.
          </div>
        ) : (
          <>
            {activeBoardState?.status === "stale" && (
              <div className="panel-alert" role="status">
                <span>Standings may be stale.</span>
                <button type="button" className="outline-button" onClick={retryActiveBoard}>
                  <RefreshCw size={13} aria-hidden="true" /> Retry
                </button>
              </div>
            )}
            <div className="table-wrapper" tabIndex={0} role="region" aria-labelledby="board-title">
              <table>
                <caption className="sr-only">Game {activeBoardCycleNum} match leaderboard</caption>
                <thead>
                  <tr>
                    <th scope="col">Rank</th>
                    <th scope="col">Fan</th>
                    <th scope="col">Exact</th>
                    <th scope="col">Pts</th>
                  </tr>
                </thead>
                <tbody>
                  {activeBoard.map((leader, index) => (
                    <tr key={leader.userId} className={leader.userId === session?.user.id ? "row-self" : undefined}>
                      <td>
                        <span className={`rank ${index === 0 ? "rank-first" : index === 1 ? "rank-second" : index === 2 ? "rank-third" : ""}`}>
                          {index < 3 ? <Award size={12} aria-hidden="true" /> : null}
                          {index + 1}
                        </span>
                      </td>
                      <th scope="row">{leader.name}{leader.userId === session?.user.id && <small> (you)</small>}</th>
                      <td>{leader.exactHits}</td>
                      <td><b>{leader.points}</b></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </>
        )}
      </section>
    </div>
  );
}
