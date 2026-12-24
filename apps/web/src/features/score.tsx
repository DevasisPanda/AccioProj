import { Activity, ChevronDown, ChevronUp, Flag, Radio, WifiOff, Zap } from "lucide-react";
import type { Ball, Match, Summary } from "@krikbuzz/contracts";
import { useState } from "react";
import type { Connection } from "../data/matchStore.js";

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
  return <span className={`outcome outcome--${tone}`} aria-label={
    ball.isWicket ? "Wicket" : ball.extrasType !== "none" ? `${ball.extrasType.replaceAll("_", " ")}, ${ball.totalRuns} total runs` : `${ball.totalRuns} runs`
  }>{label}</span>;
}

const connectionLabels: Record<Connection, string> = {
  live: "Live", loading: "Connecting", reconnecting: "Reconnecting", syncing: "Syncing missed balls",
  offline: "Offline snapshot", error: "Connection interrupted",
};

export function StatusBadge({ connection }: { connection: Connection }) {
  return <span className={`status-badge ${connection === "live" ? "is-live" : ""}`}>
    {connection === "live" ? <span className="live-dot" aria-hidden="true" /> :
      connection === "offline" ? <WifiOff size={14} /> : <Radio size={14} />}
    {connectionLabels[connection]}
  </span>;
}

export function ScoreHeader({ match, connection, updatedAt }: {
  match: Match; connection: Connection; updatedAt: number | null;
}) {
  const score = match.scoreboard;
  const [expanded, setExpanded] = useState(false);
  const target = score.target;
  const cycleLabel = score.cycleComplete ? "Match complete" : score.inningsComplete ? "Innings complete" : `Innings ${score.innings} of 2`;
  return <section className="score-card" aria-label="Live scoreboard">
    <div className="score-main">
      <div className="score-meta"><span className="match-context"><Flag size={14} aria-hidden="true" /> T20 · Demo match · Game {match.matchCycle}</span>
        <StatusBadge connection={connection} />
      </div>
      <div className="score-grid">
        <div className="score-team">
          <div className={`team-mark team-mark--${score.battingTeam.toLowerCase()}`} aria-hidden="true">{initials(score.battingTeam)}</div>
          <div><p className="team-name">{score.battingTeam} <span>batting</span></p>
            <div className="scoreline">
              <strong className="score-value" aria-label={`${score.runs} runs for ${score.wickets} wickets`}>{score.runs}<span>/</span>{score.wickets}</strong>
              <span className="score-overs"><b>{score.overs}</b> / {match.oversLimit} ov</span>
            </div>
          </div>
        </div>
        <div className="score-versus"><span className="versus-mark">vs</span><div className={`team-mark team-mark--${score.bowlingTeam.toLowerCase()}`} aria-hidden="true">{initials(score.bowlingTeam)}</div><span>{score.bowlingTeam}</span></div>
        <div className="score-stat"><span>Current run rate</span><strong>{score.crr.toFixed(2)}</strong><small>{cycleLabel}</small></div>
      </div>
      <div className="progress-row">
        <div className="over-progress"><div style={{ width: `${Math.min(100, score.legalBalls / (match.oversLimit * 6) * 100)}%` }} /></div>
        <span>{score.legalBalls} / {match.oversLimit * 6} legal balls</span>
      </div>
      {target !== null && <div className="chase-line"><Zap size={16} aria-hidden="true" /><b>Target {target}</b>
        <span>{score.runs >= target ? "Target reached" : `Need ${target - score.runs} from ${Math.max(0, match.oversLimit * 6 - score.legalBalls)} balls`}</span>
        {score.requiredRate !== null && <span>RRR {score.requiredRate.toFixed(2)}</span>}
      </div>}
      <div className="recent-strip">
        <span><Activity size={15} aria-hidden="true" /> Last 6</span>
        <div className="outcomes">{match.recentBalls.slice(-6).map((ball) => <Outcome key={ball.seq} ball={ball} />)}
          {!match.recentBalls.length && <span>First ball pending</span>}</div>
        <button type="button" className="score-toggle" aria-expanded={expanded} aria-controls="scorecard-details" onClick={() => setExpanded((show) => !show)}>
          Scorecard {expanded ? <ChevronUp size={16} /> : <ChevronDown size={16} />}
        </button>
      </div>
      {connection !== "live" && updatedAt && <p className="freshness">Last updated {new Date(updatedAt).toLocaleTimeString()}</p>}
    </div>
    <div id="scorecard-details" className="score-details" hidden={!expanded}>
      <table><caption>Batting · {score.battingTeam}</caption>
        <thead><tr><th scope="col">Batter</th><th scope="col">R</th><th scope="col">B</th><th scope="col">4s</th><th scope="col">6s</th><th scope="col">SR</th></tr></thead>
        <tbody>{score.batters.map((batter) => <tr key={batter.name}><th scope="row">{batter.name}{batter.isOut ? "" : " *"}</th>
          <td>{batter.runs}</td><td>{batter.balls}</td><td>{batter.fours}</td><td>{batter.sixes}</td><td>{batter.strikeRate.toFixed(1)}</td></tr>)}</tbody>
      </table>
      <table><caption>Bowling · {score.bowlingTeam}</caption>
        <thead><tr><th scope="col">Bowler</th><th scope="col">O</th><th scope="col">R</th><th scope="col">W</th><th scope="col">Econ</th></tr></thead>
        <tbody>{score.bowlers.map((bowler) => <tr key={bowler.name}><th scope="row">{bowler.name}</th>
          <td>{bowler.overs}</td><td>{bowler.runsConceded}</td><td>{bowler.wickets}</td><td>{bowler.economy.toFixed(2)}</td></tr>)}</tbody>
      </table>
    </div>
  </section>;
}

function line(ball: Ball) {
  if (ball.isWicket) return `${ball.dismissedBatter} is out — ${ball.wicketType?.replaceAll("_", " ")}.`;
  const extras = ball.extrasRuns ? ` + ${ball.extrasRuns} ${ball.extrasType.replaceAll("_", " ")} extras` : "";
  return `${ball.bowlerName} to ${ball.strikerName}, ${ball.runsOffBat} off the bat${extras}.`;
}

export function Feed({ balls, summaries, match, older, loadingOlder, olderError }: {
  balls: Ball[]; summaries: Summary[]; match: Match; older: () => void; loadingOlder: boolean; olderError: string;
}) {
  const [filter, setFilter] = useState<"all" | "key">("all");
  const visible = [...balls].reverse().filter((ball) => filter === "all" || ball.isWicket || ball.runsOffBat >= 4);
  const header = (ball: Ball) => `Game ${ball.matchCycle} · Innings ${ball.innings} · Over ${ball.overNumber}`;
  return <section className="panel feed-panel" aria-labelledby="feed-heading">
    <div className="panel-heading">
      <div><p className="eyebrow">Ball by ball</p><h2 id="feed-heading">Match commentary</h2></div>
      <span className="live-small"><span className="live-dot" /> Latest first</span>
    </div>
    <div className="feed-controls"><div className="segmented" aria-label="Delivery filter">
      <button className={filter === "all" ? "selected" : ""} aria-pressed={filter === "all"} onClick={() => setFilter("all")}>All balls</button>
      <button className={filter === "key" ? "selected" : ""} aria-pressed={filter === "key"} onClick={() => setFilter("key")}>Highlights</button>
    </div><span>{match.scoreboard.battingTeam} innings</span></div>
    {summaries.filter((summary) => summary.matchCycle === match.matchCycle).map((summary) => <details className="innings-summary" key={summary.throughSeq}>
      <summary className="summary-title"><Zap size={16} aria-hidden="true" /> Innings {summary.innings} recap <ChevronDown size={16} aria-hidden="true" /></summary>
      <p>{summary.summaryText}</p><ul>{summary.highlights.map((highlight) => <li key={highlight}>{highlight}</li>)}</ul>
    </details>)}
    {!visible.length && <div className="empty-state"><Activity size={27} /><h3>{filter === "key" ? "No highlights yet" : "The first ball is coming"}</h3><p>{filter === "key" ? "Boundaries and wickets will appear here." : "New deliveries will be shown automatically."}</p></div>}
    <ol className="delivery-feed">
      {visible.map((ball, index) => {
        const previous = visible[index - 1];
        const showGroup = !previous || header(ball) !== header(previous);
        const label = `${ball.overNumber - 1}.${ball.isLegal ? ball.ballInOver : ball.ballInOver + 1}`;
        return <li key={ball.seq}>
          {showGroup && <p className="over-heading">{header(ball)}</p>}
          <article className={`delivery ${ball.isWicket ? "delivery--wicket" : ""}`} aria-label={`Delivery ${ball.seq}, ball ${label}`}>
            <span className="ball-time">{label}<small>{!ball.isLegal ? "Extra" : "Ball"}</small></span>
            <Outcome ball={ball} />
            <div className="delivery-text">
              <div className="delivery-players">{ball.bowlerName} <span>to</span> {ball.strikerName}
                {ball.isWicket && <b className="wicket-label">WICKET</b>}</div>
              <p>{ball.commentary || line(ball)}</p>
              {!ball.commentary && <small className="pending-commentary">Commentary updating…</small>}
            </div>
          </article>
        </li>;
      })}
    </ol>
    {olderError && <p className="inline-error" role="alert">{olderError}</p>}
    {balls[0]?.seq > 1 && <div className="feed-footer"><button className="outline-button" disabled={loadingOlder} onClick={older}>
      {loadingOlder ? "Loading…" : "Load older deliveries"} <ChevronDown size={16} />
    </button></div>}
  </section>;
}
