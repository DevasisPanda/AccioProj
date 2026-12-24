import { Check, Flag, LockKeyhole, Medal, Trophy, TrendingUp } from "lucide-react";
import { useEffect, useState } from "react";
import {
  PredictionHistoryResponseSchema, PredictionResponseSchema,
  type AuthResponse, type Bucket, type Leader, type Match, type Prediction, type Slot,
} from "@krikbuzz/contracts";
import { ApiError, errorText, request } from "../data/http.js";

const buckets: Bucket[] = ["0-5", "6-10", "11+"];
const descriptions = ["Quiet over", "Steady runs", "Big over"];
function same(slot: Slot | null, pick: Prediction | Slot): boolean {
  return !!slot && slot.matchCycle === pick.matchCycle && slot.innings === pick.innings && slot.over === pick.over;
}

export function PredictionPanel({ match, leaders, session, writable, revision, onAuth, refresh }: {
  match: Match; leaders: Leader[]; session: AuthResponse | null; writable: boolean;
  revision: number; onAuth: () => void; refresh: () => void;
}) {
  const slot = match.nextPrediction;
  const [selection, setSelection] = useState<{ slot: Slot; bucket: Bucket } | null>(null);
  const [predictions, setPredictions] = useState<Prediction[]>([]);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");
  const [historyError, setHistoryError] = useState("");
  const [historyLoading, setHistoryLoading] = useState(false);
  const base = `/api/matches/${encodeURIComponent(match.id)}`;
  useEffect(() => {
    if (selection && !same(slot, selection.slot)) {
      setSelection(null); setNotice("That over has started. Choose the next available over.");
    }
  }, [slot, selection]);

  useEffect(() => {
    setPredictions([]); setHistoryError("");
  }, [session?.token, match.id]);
  useEffect(() => {
    if (!session) return;
    const controller = new AbortController();
    setHistoryLoading(true);
    void request(base + "/predictions/me", PredictionHistoryResponseSchema,
      { token: session.token, signal: controller.signal }).then(({ predictions: history }) => {
      if (!controller.signal.aborted) { setPredictions(history); setHistoryError(""); }
    }).catch((failure) => {
      if (!controller.signal.aborted) setHistoryError(errorText(failure));
    }).finally(() => { if (!controller.signal.aborted) setHistoryLoading(false); });
    return () => controller.abort();
  }, [base, session, revision]);
  const existing = slot ? predictions.find((pick) => same(slot, pick)) : undefined;

  async function submit() {
    if (!selection || !same(slot, selection.slot) || !writable || busy || existing) return;
    if (!session) { onAuth(); return; }
    const { slot: chosen, bucket } = selection;
    setBusy(true); setNotice("");
    try {
      const { prediction } = await request(base + "/predictions", PredictionResponseSchema, {
        token: session.token, method: "POST", cycle: chosen.matchCycle,
        body: { innings: chosen.innings, over: chosen.over, bucket },
      });
      setPredictions((prior) => [...new Map([...prior, prediction].map((item) => [item.id, item])).values()]);
      setNotice(`Prediction saved for over ${chosen.over}.`); setSelection(null);
    } catch (failure) {
      setNotice(failure instanceof ApiError && failure.status === 409 ? failure.message : errorText(failure));
      refresh();
    } finally { setBusy(false); }
  }
  return <div className="interaction-body">
    <section aria-labelledby="predict-title">
      <div className="section-heading"><div className="feature-icon feature-icon--green"><TrendingUp size={20} /></div>
        <div><h2 id="predict-title">Predict the next over</h2><p>How many runs will be scored?</p></div>
      </div>
      {slot ? <div className="open-slot"><span className="open-slot-label"><Flag size={14} /> Game {slot.matchCycle} · Innings {slot.innings} · Over {slot.over}</span>
        <span className="status-open"><span className="live-dot" /> Open</span></div> :
        <p className="availability"><LockKeyhole size={16} /> Waiting for the next open over.</p>}
      <fieldset className="bucket-grid" disabled={!slot || busy || !!existing || !writable}>
        <legend className="sr-only">Expected runs in the over</legend>
        {buckets.map((bucket, index) => <label key={bucket} className={`bucket ${(selection?.bucket ?? existing?.bucket) === bucket ? "bucket-selected" : ""}`}>
          <input type="radio" name="bucket" value={bucket} checked={selection?.bucket === bucket || existing?.bucket === bucket}
            onChange={() => { if (slot) setSelection({ slot, bucket }); setNotice(""); }} />
          <span className="bucket-main">{bucket}</span><small>{descriptions[index]}</small>
        </label>)}
      </fieldset>
      <button className="primary-button full-button" disabled={!slot || !!existing || busy || !writable || !selection} onClick={() => void submit()}>
        {existing ? <><Check size={17} /> Prediction saved</> : busy ? "Submitting…" : !session ? "Log in to predict" : "Submit prediction"}
      </button>
      <div className="scoring-rule"><span><b>10</b> exact</span><span><b>3</b> adjacent</span><span><b>0</b> miss</span></div>
      {notice && <p className="inline-notice" role="status">{notice}</p>}
      {!writable && <p className="availability">Predictions reopen after the match synchronizes.</p>}
    </section>
    <section className="subsection" aria-labelledby="recent-picks">
      <h3 id="recent-picks">Your predictions</h3>
      {!session ? <p className="empty-inline">Sign in to keep a record of your picks and points.</p> :
        historyError ? <p className="inline-error">{historyError}</p> :
          historyLoading && !predictions.length ? <p className="empty-inline">Loading predictions…</p> :
            !predictions.length ? <p className="empty-inline">Your first pick will appear here.</p> :
              <ul className="pick-list">{[...predictions].sort((a, b) => b.createdAt.localeCompare(a.createdAt)).slice(0, 5).map((pick) => <li key={pick.id}>
                <span>Over {pick.over} · Innings {pick.innings} <small>Game {pick.matchCycle}</small></span>
                <strong>{pick.bucket}</strong><span className={pick.status === "scored" ? "points-chip" : "muted"}>{pick.status === "scored" ? `+${pick.pointsAwarded}` : pick.status === "void" ? "Void" : "Pending"}</span>
              </li>)}</ul>}
    </section>
    <section className="subsection board" aria-labelledby="board-title">
      <div className="section-heading"><div className="feature-icon feature-icon--gold"><Trophy size={19} /></div>
        <div><h3 id="board-title">Fan leaderboard</h3><p>Game {match.matchCycle} · Live standings</p></div>
      </div>
      {!leaders.length ? <div className="empty-inline with-icon"><Medal size={20} /> No points yet. Make the first winning pick.</div> :
        <table><caption className="sr-only">Current match leaderboard</caption><thead><tr><th scope="col">Rank</th><th scope="col">Fan</th><th scope="col">Exact</th><th scope="col">Pts</th></tr></thead>
          <tbody>{leaders.map((leader, index) => <tr key={leader.userId}><td><span className={`rank ${index === 0 ? "rank-first" : ""}`}>{index + 1}</span></td>
            <th scope="row">{leader.name}{leader.userId === session?.user.id && <small> (you)</small>}</th><td>{leader.exactHits}</td><td><b>{leader.points}</b></td></tr>)}</tbody></table>}
    </section>
  </div>;
}
