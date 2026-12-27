import {
  Activity, ArrowUp, BarChart3, ChevronDown, ChevronUp, Flag, History, Radio, RefreshCw, Trophy, WifiOff, Zap,
} from "lucide-react";
import type { Ball, Innings, InningsScorecardResponse, Match, Summary } from "@krikbuzz/contracts";
import { computeOverTotals, getMatchResult, predictNextCrease } from "@krikbuzz/cricket";
import { useEffect, useMemo, useRef, useState } from "react";
import type { Connection, PanelState } from "../data/matchStore.js";
import type { ScorecardsMap } from "../data/offlineStore.js";
import { MatchCharts } from "./charts.js";

export function initials(team: string): string {
  return ({ India: "IND", Australia: "AUS" } as Record<string, string>)[team] ?? team.slice(0, 3).toUpperCase();
}

export function Outcome({ ball }: { ball: Ball }) {
  const label = ball.isWicket ? "W" : ball.extrasType === "wide" ? "Wd" :
    ball.extrasType === "no_ball" ? (ball.runsOffBat ? `Nb+${ball.runsOffBat}` : "Nb") :
      ball.extrasType === "bye" ? `B${ball.extrasRuns}` :
        ball.extrasType === "leg_bye" ? `Lb${ball.extrasRuns}` :
          ball.totalRuns === 0 ? "·" : String(ball.totalRuns);
  const tone = ball.isWicket ? "wicket" : ball.extrasType !== "none" ? "extra" :
    ball.runsOffBat === 4 ? "four" : ball.runsOffBat === 6 ? "six" : "normal";
  const isDot = !ball.isWicket && ball.extrasType === "none" && ball.totalRuns === 0;
  return (
    <span
      className={`outcome outcome--${tone}${isDot ? " outcome--dot" : ""}`}
      aria-label={
        ball.isWicket
          ? "Wicket"
          : ball.extrasType !== "none"
            ? `${ball.extrasType.replaceAll("_", " ")}, ${ball.totalRuns} total runs`
            : `${ball.totalRuns} runs`
      }
    >
      {label}
    </span>
  );
}

const connectionLabels: Record<Connection, string> = {
  live: "Live",
  loading: "Connecting",
  reconnecting: "Reconnecting",
  syncing: "Syncing missed balls",
  offline: "Offline snapshot",
  error: "Connection interrupted",
};

export function StatusBadge({ connection }: { connection: Connection }) {
  return (
    <span className={`status-badge ${connection === "live" ? "is-live" : ""}`}>
      {connection === "live"
        ? <span className="live-dot" aria-hidden="true" />
        : connection === "offline"
          ? <WifiOff size={14} aria-hidden="true" />
          : <Radio size={14} aria-hidden="true" />}
      {connectionLabels[connection]}
    </span>
  );
}

function relativeAge(timestamp: number, now: number): string {
  const seconds = Math.max(0, Math.floor((now - timestamp) / 1000));
  if (seconds < 5) return "just now";
  if (seconds < 60) return `${seconds}s ago`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.floor(minutes / 60);
  return `${hours}h ago`;
}

function isCurrentScorecardFresh(
  card: InningsScorecardResponse | undefined,
  match: Match,
): card is InningsScorecardResponse {
  if (!card || !card.available || !card.scoreboard) return false;
  return (
    card.matchId === match.id
    && card.matchCycle === match.matchCycle
    && card.innings === match.scoreboard.innings
    && card.throughSeq === match.scoreboard.throughSeq
  );
}

function isInnings1ScorecardComplete(
  card: InningsScorecardResponse | undefined,
  match: Match,
): card is InningsScorecardResponse {
  if (!card || !card.available || !card.scoreboard) return false;
  return (
    card.matchId === match.id
    && card.matchCycle === match.matchCycle
    && card.innings === 1
    && card.scoreboard.inningsComplete
  );
}

export function ScoreHeader({
  match,
  balls = [],
  scorecards = {},
  scorecardStates = {},
  onLoadScorecard,
  onRetryScorecard,
  connection,
  updatedAt,
}: {
  match: Match;
  balls?: Ball[];
  scorecards?: ScorecardsMap;
  scorecardStates?: Partial<Record<Innings, PanelState>>;
  onLoadScorecard?: (innings: Innings) => void;
  onRetryScorecard?: (innings: Innings) => void;
  connection: Connection;
  updatedAt: number | null;
}) {
  const score = match.scoreboard;
  const [expanded, setExpanded] = useState(false);
  const [detailView, setDetailView] = useState<"tables" | "charts">("tables");
  const [selectedInnings, setSelectedInnings] = useState<Innings>(score.innings);
  const [now, setNow] = useState(() => Date.now());

  useEffect(() => {
    setSelectedInnings(score.innings);
  }, [match.matchCycle, score.innings]);

  useEffect(() => {
    if (connection === "live" || !updatedAt) return;
    setNow(Date.now());
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [connection, updatedAt]);

  const result = getMatchResult(score, match.oversLimit);
  const isTerminal = result.status === "chasing_win" || result.status === "defending_win" || result.status === "tie";
  const isInningsBreak = result.status === "innings_complete" && score.innings === 1;

  const sourceBalls = balls.length ? balls : match.recentBalls;
  const lastSix = useMemo(
    () => match.recentBalls.filter((b) => b.matchCycle === match.matchCycle && b.innings === score.innings).slice(-6),
    [match.recentBalls, match.matchCycle, score.innings],
  );
  const lastCurrentBall = useMemo(() => {
    const candidate = sourceBalls
      .filter((b) => b.matchCycle === match.matchCycle && b.innings === score.innings)
      .at(-1);
    return candidate && candidate.seq === score.throughSeq ? candidate : null;
  }, [sourceBalls, match.matchCycle, score.innings, score.throughSeq]);

  const currentScorecard = isCurrentScorecardFresh(scorecards[score.innings], match)
    ? scorecards[score.innings]
    : null;
  const innings1Scorecard = score.innings === 2 && isInnings1ScorecardComplete(scorecards[1], match)
    ? scorecards[1]
    : null;

  const activeCrease = useMemo(() => {
    if (score.inningsComplete || score.cycleComplete) return null;
    const raw = currentScorecard
      ? currentScorecard.activeCrease
      : lastCurrentBall
        ? predictNextCrease(lastCurrentBall, score)
        : null;
    if (!raw) return null;
    const safeBatter = (name: string | null) => {
      if (!name) return null;
      const found = score.batters.find((b) => b.name === name);
      if (found?.isOut) return null;
      return found ?? { name, runs: 0, balls: 0, fours: 0, sixes: 0, strikeRate: 0, isOut: false };
    };
    const striker = safeBatter(raw.strikerName);
    const nonStriker = safeBatter(raw.nonStrikerName);
    const currentBowler = raw.bowlerName
      ? score.bowlers.find((b) => b.name === raw.bowlerName) ?? {
        name: raw.bowlerName, legalBalls: 0, overs: "0.0", runsConceded: 0, wickets: 0, economy: 0,
      }
      : null;
    return { striker, nonStriker, currentBowler };
  }, [score, currentScorecard, lastCurrentBall]);

  const livePartnership = currentScorecard ? currentScorecard.partnerships.at(-1) ?? null : null;
  const liveExtrasTotal = currentScorecard ? currentScorecard.extras.total : null;

  const viewInnings: Innings = selectedInnings === 1 && score.innings === 2 ? 1 : score.innings;
  const isViewingPrevInnings = viewInnings === 1 && score.innings === 2;
  const viewScorecardRaw = scorecards[viewInnings];
  const viewState = scorecardStates[viewInnings];
  const viewScorecard = isViewingPrevInnings
    ? innings1Scorecard
    : isCurrentScorecardFresh(viewScorecardRaw, match)
      ? viewScorecardRaw
      : null;

  useEffect(() => {
    if (!expanded || !onLoadScorecard || viewScorecard || match.latestSeq === 0 || connection === "offline") return;
    if (!viewState || viewState.status === "idle") {
      onLoadScorecard(viewInnings);
    }
  }, [expanded, onLoadScorecard, viewScorecard, viewState, viewInnings, match.latestSeq, connection]);

  const viewTeam = viewScorecard?.scoreboard?.battingTeam ?? (isViewingPrevInnings ? score.bowlingTeam : score.battingTeam);
  const viewBowlTeam = viewScorecard?.scoreboard?.bowlingTeam ?? (isViewingPrevInnings ? score.battingTeam : score.bowlingTeam);
  const viewBatters = viewScorecard?.scoreboard?.batters ?? [];
  const viewBowlers = viewScorecard?.scoreboard?.bowlers ?? [];
  const viewExtras = viewScorecard?.extras ?? null;
  const viewFow = viewScorecard?.falls ?? [];
  const viewPartnerships = viewScorecard?.partnerships ?? [];
  const maxPartnershipRuns = Math.max(1, ...viewPartnerships.map((p) => p.runs));

  const awaitingFirstBall = !isViewingPrevInnings && score.throughSeq === 0;
  const hasMismatchedCard = Boolean(
    viewScorecardRaw
    && viewScorecardRaw.matchCycle === match.matchCycle
    && viewScorecardRaw.available
    && !viewScorecard,
  );
  const viewStatusMessage = awaitingFirstBall
    ? "First ball pending. Full scorecard details will appear once play starts."
    : viewState?.status === "loading" || viewState?.status === "retrying"
      ? "Loading full scorecard…"
      : connection === "offline"
        ? hasMismatchedCard && viewScorecardRaw
          ? `Complete scorecard unavailable offline (cached through seq ${viewScorecardRaw.throughSeq}, match at seq ${score.throughSeq}). Reconnect to refresh.`
          : "Complete scorecard unavailable offline. Reconnect to load full innings stats."
        : hasMismatchedCard || viewState?.status === "stale"
          ? "Complete scorecard is out of date."
          : viewState?.status === "error"
            ? "Complete scorecard unavailable."
            : "Complete scorecard unavailable.";

  const cycleLabel = isTerminal
    ? "Match complete"
    : isInningsBreak
      ? "Innings break"
      : `Innings ${score.innings} of 2`;

  return (
    <section className="score-card" aria-label="Live scoreboard">
      <div className="score-main">
        <div className="score-meta">
          <span className="match-context">
            <Flag size={14} aria-hidden="true" /> T20 · Demo match · Game {match.matchCycle}
          </span>
          <StatusBadge connection={connection} />
        </div>
        <div className="score-grid">
          <div className="score-team">
            <div className={`team-mark team-mark--${score.battingTeam.toLowerCase()}`} aria-hidden="true">
              {initials(score.battingTeam)}
            </div>
            <div>
              <p className="team-name">
                {score.battingTeam} <span>{isTerminal ? "final" : "batting"}</span>
              </p>
              <div className="scoreline">
                <strong className="score-value" aria-label={`${score.runs} runs for ${score.wickets} wickets`}>
                  {score.runs}<span>/</span>{score.wickets}
                </strong>
                <span className="score-overs"><b>{score.overs}</b> / {match.oversLimit} ov</span>
              </div>
              {score.innings === 2 && score.target !== null && (
                <p className="prev-innings-line">
                  {score.bowlingTeam} <b>{score.target - 1}</b>
                  {innings1Scorecard?.scoreboard
                    ? `/${innings1Scorecard.scoreboard.wickets} (${innings1Scorecard.scoreboard.overs} ov)`
                    : " (1st inn)"}
                </p>
              )}
            </div>
          </div>
          <div className="score-versus">
            <span className="versus-mark">vs</span>
            <div className={`team-mark team-mark--${score.bowlingTeam.toLowerCase()}`} aria-hidden="true">
              {initials(score.bowlingTeam)}
            </div>
            <span>{score.bowlingTeam}</span>
          </div>
          <div className="score-stat">
            <span>Current run rate</span>
            <strong>{score.crr.toFixed(2)}</strong>
            <small>{cycleLabel}</small>
          </div>
        </div>
        <div className="progress-row">
          <div className="over-progress" aria-hidden="true">
            <div style={{ transform: `scaleX(${Math.min(1, score.legalBalls / (match.oversLimit * 6))})` }} />
          </div>
          <span>{score.legalBalls} / {match.oversLimit * 6} legal balls</span>
        </div>

        {isTerminal ? (
          <div className="result-banner" role="status">
            <Trophy size={16} aria-hidden="true" />
            <strong>{result.text}</strong>
          </div>
        ) : isInningsBreak ? (
          <div className="result-banner result-banner--break" role="status">
            <Flag size={16} aria-hidden="true" />
            <span>{result.text}</span>
          </div>
        ) : score.target !== null && result.status === "in_progress" ? (
          <div className="chase-line">
            <Zap size={16} aria-hidden="true" />
            <b>Target {score.target}</b>
            <span>Need {result.runsNeeded} from {result.ballsRemaining} ball{result.ballsRemaining === 1 ? "" : "s"}</span>
            {score.requiredRate !== null && <span>RRR {score.requiredRate.toFixed(2)}</span>}
          </div>
        ) : null}

        {!isTerminal && !isInningsBreak && ((activeCrease && (activeCrease.striker || activeCrease.nonStriker || activeCrease.currentBowler)) || currentScorecard) && (
          <div className="crease-strip" aria-label="Current players at the crease">
            {activeCrease?.striker && (
              <span className="crease-item crease-item--striker">
                <b>{activeCrease.striker.name}*</b> {activeCrease.striker.runs}({activeCrease.striker.balls})
              </span>
            )}
            {activeCrease?.nonStriker && (
              <span className="crease-item">
                {activeCrease.nonStriker.name} {activeCrease.nonStriker.runs}({activeCrease.nonStriker.balls})
              </span>
            )}
            {activeCrease?.currentBowler && (
              <span className="crease-item crease-item--bowler">
                Bowl: <b>{activeCrease.currentBowler.name}</b> {activeCrease.currentBowler.wickets}-{activeCrease.currentBowler.runsConceded} ({activeCrease.currentBowler.overs})
              </span>
            )}
            {livePartnership && livePartnership.isActive && (
              <span className="crease-item">
                P&apos;ship: <b>{livePartnership.runs}</b>({livePartnership.balls})
              </span>
            )}
            <span className="crease-item">
              Extras: <b>{liveExtrasTotal !== null ? liveExtrasTotal : "—"}</b>
            </span>
          </div>
        )}

        <div className="recent-strip">
          <span><Activity size={15} aria-hidden="true" /> Last 6</span>
          <div className="outcomes">
            {lastSix.map((ball) => <Outcome key={ball.seq} ball={ball} />)}
            {!lastSix.length && <span>{score.innings === 2 ? "Innings 2 ready" : "First ball pending"}</span>}
          </div>
          <button
            type="button"
            className="score-toggle"
            aria-expanded={expanded}
            aria-controls="scorecard-details"
            onClick={() => setExpanded((show) => !show)}
          >
            Scorecard {expanded ? <ChevronUp size={16} aria-hidden="true" /> : <ChevronDown size={16} aria-hidden="true" />}
          </button>
        </div>
        {connection !== "live" && updatedAt && (
          <p className="freshness">
            Last updated {new Date(updatedAt).toLocaleTimeString()} · {relativeAge(updatedAt, now)}
          </p>
        )}
      </div>

      <div id="scorecard-details" className="score-details" hidden={!expanded}>
        <div className="score-details-toolbar">
          <div className="segmented" aria-label="Scorecard view">
            <button
              type="button"
              className={detailView === "tables" ? "selected" : ""}
              aria-pressed={detailView === "tables"}
              onClick={() => setDetailView("tables")}
            >
              Tables
            </button>
            <button
              type="button"
              className={detailView === "charts" ? "selected" : ""}
              aria-pressed={detailView === "charts"}
              onClick={() => setDetailView("charts")}
            >
              <BarChart3 size={14} aria-hidden="true" /> Charts
            </button>
          </div>
          {score.innings === 2 && (
            <div className="segmented" aria-label="Select innings">
              <button
                type="button"
                className={viewInnings === 1 ? "selected" : ""}
                aria-pressed={viewInnings === 1}
                onClick={() => setSelectedInnings(1)}
              >
                Innings 1
              </button>
              <button
                type="button"
                className={viewInnings === 2 ? "selected" : ""}
                aria-pressed={viewInnings === 2}
                onClick={() => setSelectedInnings(2)}
              >
                Innings 2
              </button>
            </div>
          )}
        </div>

        {viewScorecard && viewState?.status === "stale" && (
          <div className="panel-alert" role="status">
            <span>Scorecard refresh failed. Showing the last verified complete innings snapshot.</span>
            {onRetryScorecard && (
              <button type="button" className="outline-button" onClick={() => onRetryScorecard(viewInnings)}>
                <RefreshCw size={14} aria-hidden="true" /> Retry
              </button>
            )}
          </div>
        )}

        {detailView === "tables" ? (
          !viewScorecard || !viewExtras ? (
            awaitingFirstBall ? (
              <p className="empty-inline" role="status">{viewStatusMessage}</p>
            ) : viewState?.status === "loading" || viewState?.status === "retrying" ? (
              <p className="empty-inline" role="status">{viewStatusMessage}</p>
            ) : (
              <div className={viewState?.status === "error" ? "panel-error-box" : "panel-alert"} role="status">
                <span>
                  {viewStatusMessage}
                  {viewState?.status === "error" && viewState.error ? ` ${viewState.error}` : ""}
                </span>
                {onRetryScorecard && connection !== "offline" && (
                  <button type="button" className="outline-button" onClick={() => onRetryScorecard(viewInnings)}>
                    <RefreshCw size={14} aria-hidden="true" /> Retry
                  </button>
                )}
              </div>
            )
          ) : (
            <>
              <div className="score-tables-grid">
                <div className="table-wrapper" tabIndex={0} role="region" aria-labelledby="batting-table-caption">
                  <table>
                    <caption id="batting-table-caption">Batting · {viewTeam}</caption>
                    <thead>
                      <tr>
                        <th scope="col">Batter</th>
                        <th scope="col">R</th>
                        <th scope="col">B</th>
                        <th scope="col">4s</th>
                        <th scope="col">6s</th>
                        <th scope="col">SR</th>
                      </tr>
                    </thead>
                    <tbody>
                      {viewBatters.map((batter) => (
                        <tr key={batter.name}>
                          <th scope="row">{batter.name}{batter.isOut ? "" : " *"}</th>
                          <td>{batter.runs}</td>
                          <td>{batter.balls}</td>
                          <td>{batter.fours}</td>
                          <td>{batter.sixes}</td>
                          <td>{batter.strikeRate.toFixed(1)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>

                <div className="table-wrapper" tabIndex={0} role="region" aria-labelledby="bowling-table-caption">
                  <table>
                    <caption id="bowling-table-caption">Bowling · {viewBowlTeam}</caption>
                    <thead>
                      <tr>
                        <th scope="col">Bowler</th>
                        <th scope="col">O</th>
                        <th scope="col">R</th>
                        <th scope="col">W</th>
                        <th scope="col">Econ</th>
                      </tr>
                    </thead>
                    <tbody>
                      {viewBowlers.map((bowler) => (
                        <tr key={bowler.name}>
                          <th scope="row">{bowler.name}</th>
                          <td>{bowler.overs}</td>
                          <td>{bowler.runsConceded}</td>
                          <td>{bowler.wickets}</td>
                          <td>{bowler.economy.toFixed(2)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>

              <div className="score-extras-grid">
                <div className="extras-card">
                  <h4>Extras</h4>
                  <p>
                    <b>{viewExtras.total}</b>
                    <span>Wd {viewExtras.wide} · Nb {viewExtras.no_ball} · B {viewExtras.bye} · Lb {viewExtras.leg_bye}</span>
                  </p>
                </div>
                <div className="extras-card">
                  <h4>Fall of wickets</h4>
                  {viewFow.length ? (
                    <ol className="fow-list">
                      {viewFow.map((fall) => (
                        <li key={fall.seq}>
                          <b>{fall.runs}-{fall.wicketNumber}</b> ({fall.batter}, {fall.overs})
                        </li>
                      ))}
                    </ol>
                  ) : (
                    <p className="muted">No wickets fallen yet.</p>
                  )}
                </div>
              </div>

              {viewPartnerships.length > 0 && (
                <div className="partnerships-card">
                  <h4>Partnerships</h4>
                  <ul className="partnership-list">
                    {viewPartnerships.map((p) => (
                      <li key={`${p.innings}-${p.number}`}>
                        <div className="partnership-names">
                          <span>{p.batterA} ({p.batterARuns})</span>
                          <strong>{p.runs} ({p.balls}) {p.isActive ? "*" : ""}</strong>
                          <span>{p.batterB} ({p.batterBRuns})</span>
                        </div>
                        <div className="partnership-track" aria-hidden="true">
                          <div style={{ width: `${Math.max(4, (p.runs / maxPartnershipRuns) * 100)}%` }} />
                        </div>
                        {p.extras > 0 && <small>{p.extras} extra{p.extras === 1 ? "" : "s"}</small>}
                      </li>
                    ))}
                  </ul>
                </div>
              )}
            </>
          )
        ) : (
          <MatchCharts
            match={match}
            selectedInnings={viewInnings}
            scorecard={viewScorecard}
            innings1Scorecard={innings1Scorecard}
            label={`${viewTeam} · Innings ${viewInnings}`}
            unavailableMessage={viewStatusMessage}
          />
        )}
      </div>
    </section>
  );
}

function line(ball: Ball) {
  if (ball.isWicket) return `${ball.dismissedBatter} is out — ${ball.wicketType?.replaceAll("_", " ")}.`;
  const extras = ball.extrasRuns ? ` + ${ball.extrasRuns} ${ball.extrasType.replaceAll("_", " ")} extras` : "";
  return `${ball.bowlerName} to ${ball.strikerName}, ${ball.runsOffBat} off the bat${extras}.`;
}

export function Feed({
  balls,
  summaries,
  summariesState,
  onRetrySummaries,
  onLoadPreviousSummaries,
  match,
  older,
  loadingOlder,
  olderError,
  hasMoreOlder = true,
}: {
  balls: Ball[];
  summaries: Summary[];
  summariesState?: PanelState;
  onRetrySummaries?: () => void;
  onLoadPreviousSummaries?: (cycle: number) => Promise<void>;
  match: Match;
  older: () => void;
  loadingOlder: boolean;
  olderError: string;
  hasMoreOlder?: boolean;
}) {
  const [filter, setFilter] = useState<"all" | "key">("all");
  const [windowLimit, setWindowLimit] = useState(80);
  const [showPrevRecaps, setShowPrevRecaps] = useState(false);
  const [pendingNew, setPendingNew] = useState(0);
  const feedTopRef = useRef<HTMLElement>(null);
  const lastTopSeqRef = useRef(0);
  const scrolledAwayRef = useRef(false);

  useEffect(() => {
    const onScroll = () => {
      const rect = feedTopRef.current?.getBoundingClientRect();
      const away = rect ? rect.top < -240 : window.scrollY > 420;
      scrolledAwayRef.current = away;
      if (!away) setPendingNew(0);
    };
    window.addEventListener("scroll", onScroll, { passive: true });
    return () => window.removeEventListener("scroll", onScroll);
  }, []);

  useEffect(() => {
    const newest = balls.at(-1)?.seq ?? 0;
    if (lastTopSeqRef.current > 0 && newest > lastTopSeqRef.current && scrolledAwayRef.current) {
      setPendingNew((count) => count + (newest - lastTopSeqRef.current));
    }
    lastTopSeqRef.current = newest;
  }, [balls]);

  useEffect(() => {
    setWindowLimit(80);
    setPendingNew(0);
    lastTopSeqRef.current = balls.at(-1)?.seq ?? 0;
  }, [match.id]);

  const overTotalsMap = useMemo(() => {
    const map = new Map<string, { runs: number; wickets: number; complete: boolean }>();
    const byCycle = new Map<number, Ball[]>();
    for (const ball of balls) {
      const list = byCycle.get(ball.matchCycle) ?? [];
      list.push(ball);
      byCycle.set(ball.matchCycle, list);
    }
    for (const [cycle, list] of byCycle) {
      for (const over of computeOverTotals(list, match.oversLimit, cycle < match.matchCycle)) {
        map.set(`${cycle}/${over.innings}/${over.over}`, {
          runs: over.runs,
          wickets: over.wickets,
          complete: over.complete,
        });
      }
    }
    return map;
  }, [balls, match.oversLimit, match.matchCycle]);

  const reversed = useMemo(
    () => [...balls].reverse().filter((ball) => filter === "all" || ball.isWicket || ball.runsOffBat >= 4),
    [balls, filter],
  );
  const visible = reversed.slice(0, windowLimit);
  const hiddenLoaded = Math.max(0, reversed.length - visible.length);

  const currentSummaries = summaries.filter((summary) => summary.matchCycle === match.matchCycle);
  const previousSummaries = summaries.filter((summary) => summary.matchCycle < match.matchCycle)
    .sort((a, b) => b.matchCycle - a.matchCycle || b.innings - a.innings);

  const groupKey = (ball: Ball) => `${ball.matchCycle}/${ball.innings}/${ball.overNumber}`;
  const groupLabel = (ball: Ball) => `Game ${ball.matchCycle} · Innings ${ball.innings} · Over ${ball.overNumber}`;

  function jumpToLive() {
    setPendingNew(0);
    const reduce = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    feedTopRef.current?.scrollIntoView({ behavior: reduce ? "auto" : "smooth", block: "start" });
  }

  return (
    <section ref={feedTopRef} className="panel feed-panel" aria-labelledby="feed-heading">
      <div className="panel-heading">
        <div>
          <h2 id="feed-heading">Match commentary</h2>
        </div>
        <span className="live-small"><span className="live-dot" aria-hidden="true" /> Latest first</span>
      </div>

      <div className="feed-controls">
        <div className="segmented" aria-label="Delivery filter">
          <button type="button" className={filter === "all" ? "selected" : ""} aria-pressed={filter === "all"} onClick={() => setFilter("all")}>
            All balls
          </button>
          <button type="button" className={filter === "key" ? "selected" : ""} aria-pressed={filter === "key"} onClick={() => setFilter("key")}>
            Highlights
          </button>
        </div>
        <span>{match.scoreboard.battingTeam} innings</span>
      </div>

      {pendingNew > 0 && (
        <div className="jump-live-bar">
          <button type="button" className="jump-live-button" onClick={jumpToLive}>
            <ArrowUp size={15} aria-hidden="true" />
            {pendingNew} new ball{pendingNew === 1 ? "" : "s"} · Jump to live
          </button>
        </div>
      )}

      {summariesState && (summariesState.status === "error" || summariesState.status === "stale") && (
        <div className="panel-alert" role="status">
          <span>{summariesState.status === "stale" ? "Recaps may be out of date." : "Could not load innings recaps."}</span>
          {onRetrySummaries && (
            <button type="button" className="outline-button" onClick={onRetrySummaries}>
              <RefreshCw size={14} aria-hidden="true" /> Retry
            </button>
          )}
        </div>
      )}

      {currentSummaries.map((summary) => (
        <details className="innings-summary" key={`${summary.matchCycle}/${summary.innings}/${summary.throughSeq}`}>
          <summary className="summary-title">
            <Zap size={16} aria-hidden="true" /> Innings {summary.innings} recap
            <ChevronDown size={16} aria-hidden="true" />
          </summary>
          <p>{summary.summaryText}</p>
          <ul>{summary.highlights.map((highlight) => <li key={highlight}>{highlight}</li>)}</ul>
        </details>
      ))}

      {(previousSummaries.length > 0 || match.matchCycle > 1) && (
        <div className="prev-recaps-wrap">
          <button
            type="button"
            className="text-toggle"
            aria-expanded={showPrevRecaps}
            onClick={() => {
              const next = !showPrevRecaps;
              setShowPrevRecaps(next);
              if (next && match.matchCycle > 1 && onLoadPreviousSummaries) {
                void onLoadPreviousSummaries(match.matchCycle - 1);
              }
            }}
          >
            <History size={15} aria-hidden="true" />
            Previous game recaps {previousSummaries.length ? `(${previousSummaries.length})` : ""}
            {showPrevRecaps ? <ChevronUp size={15} aria-hidden="true" /> : <ChevronDown size={15} aria-hidden="true" />}
          </button>
          {showPrevRecaps && (
            previousSummaries.length ? (
              <div className="prev-recaps-list">
                {previousSummaries.map((summary) => (
                  <details className="innings-summary innings-summary--prev" key={`${summary.matchCycle}/${summary.innings}/${summary.throughSeq}`}>
                    <summary className="summary-title">
                      Game {summary.matchCycle} · Innings {summary.innings} recap
                      <ChevronDown size={16} aria-hidden="true" />
                    </summary>
                    <p>{summary.summaryText}</p>
                    <ul>{summary.highlights.map((highlight) => <li key={highlight}>{highlight}</li>)}</ul>
                  </details>
                ))}
              </div>
            ) : (
              <p className="empty-inline">No archived recaps available yet for Game {match.matchCycle - 1}.</p>
            )
          )}
        </div>
      )}

      {!visible.length && (
        <div className="empty-state">
          <Activity size={27} aria-hidden="true" />
          <h3>{filter === "key" ? "No highlights yet" : "The first ball is coming"}</h3>
          <p>{filter === "key" ? "Boundaries and wickets will appear here." : "New deliveries will be shown automatically."}</p>
        </div>
      )}

      <ol className="delivery-feed">
        {visible.map((ball, index) => {
          const previous = visible[index - 1];
          const showGroup = !previous || groupKey(ball) !== groupKey(previous);
          const overStat = overTotalsMap.get(groupKey(ball));
          const label = `${ball.overNumber - 1}.${ball.isLegal ? ball.ballInOver : ball.ballInOver + 1}`;
          const toneClass = ball.isWicket
            ? "delivery--wicket"
            : ball.runsOffBat === 6
              ? "delivery--six"
              : ball.runsOffBat === 4
                ? "delivery--four"
                : ball.extrasType !== "none"
                  ? "delivery--extra"
                  : "";
          return (
            <li key={ball.seq}>
              {showGroup && (
                <div className="over-heading">
                  <span>{groupLabel(ball)}</span>
                  {overStat && (
                    <span className="over-heading-stat">
                      {overStat.runs} run{overStat.runs === 1 ? "" : "s"}
                      {overStat.wickets > 0 ? ` · ${overStat.wickets}W` : ""}
                      {overStat.complete ? "" : " · live"}
                    </span>
                  )}
                </div>
              )}
              <article className={`delivery ${toneClass}`} aria-label={`Delivery ${ball.seq}, ball ${label}`}>
                <span className="ball-time">
                  {label}
                  <small>{!ball.isLegal ? "Extra" : "Ball"}</small>
                </span>
                <Outcome ball={ball} />
                <div className="delivery-text">
                  <div className="delivery-players">
                    {ball.bowlerName} <span>to</span> {ball.strikerName}
                    {ball.isWicket && <b className="wicket-label">Wicket</b>}
                    {!ball.isWicket && ball.runsOffBat === 6 && <b className="six-label">Six</b>}
                    {!ball.isWicket && ball.runsOffBat === 4 && <b className="four-label">Four</b>}
                  </div>
                  <p>{ball.commentary || line(ball)}</p>
                  {!ball.commentary && <small className="pending-commentary">Commentary updating…</small>}
                </div>
              </article>
            </li>
          );
        })}
      </ol>

      {olderError && <p className="inline-error feed-error" role="alert">{olderError}</p>}
      {(hiddenLoaded > 0 || (hasMoreOlder && (balls[0]?.seq ?? 0) > 1)) && (
        <div className="feed-footer">
          {hiddenLoaded > 0 && (
            <button type="button" className="outline-button" onClick={() => setWindowLimit((n) => n + 80)}>
              Show more ({hiddenLoaded} loaded) <ChevronDown size={16} aria-hidden="true" />
            </button>
          )}
          {hasMoreOlder && (balls[0]?.seq ?? 0) > 1 && (
            <button type="button" className="outline-button" disabled={loadingOlder} onClick={older}>
              {loadingOlder ? "Loading…" : "Load older deliveries"} <ChevronDown size={16} aria-hidden="true" />
            </button>
          )}
        </div>
      )}
    </section>
  );
}
