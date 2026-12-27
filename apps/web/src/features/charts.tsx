import type { Batter, Innings, InningsScorecardResponse, Match, ScoringMix } from "@krikbuzz/contracts";
import type { OverTotal } from "@krikbuzz/cricket";

function toMixItems(scoringMix: ScoringMix) {
  return [
    { label: "Dots", value: scoringMix.dots, className: "mix-dot" },
    { label: "1s–3s", value: scoringMix.onesTwosThrees, className: "mix-single" },
    { label: "4s", value: scoringMix.fours, className: "mix-four" },
    { label: "6s", value: scoringMix.sixes, className: "mix-six" },
    { label: "Extras", value: scoringMix.extras, className: "mix-extra" },
  ];
}

function niceMax(value: number, floor = 6): number {
  if (value <= floor) return floor;
  if (value <= 12) return Math.ceil(value / 2) * 2;
  if (value <= 30) return Math.ceil(value / 5) * 5;
  return Math.ceil(value / 10) * 10;
}

function RunsPerOverChart({ overs, label }: { overs: OverTotal[]; label: string }) {
  const width = 440;
  const height = 210;
  const pad = { top: 34, right: 16, bottom: 32, left: 34 };
  const plotW = width - pad.left - pad.right;
  const plotH = height - pad.top - pad.bottom;
  const maxRuns = niceMax(Math.max(...overs.map((o) => o.runs), 6));
  const count = Math.max(overs.length, 1);
  const slotW = plotW / count;
  const barW = Math.max(10, Math.min(34, slotW * 0.68));
  const ticks = [0, Math.round(maxRuns / 2), maxRuns];

  return (
    <figure className="chart-card">
      <div className="chart-head">
        <h4>Runs per over</h4>
        <span>{label}</span>
      </div>
      <svg className="chart-svg" viewBox={`0 0 ${width} ${height}`} role="img" aria-label={`Runs per over bar chart for ${label}`}>
        <title>Runs per over — {label}</title>
        <desc>Each bar shows total runs scored in an over, with red dots indicating wickets and dashed outlines for an over in progress.</desc>
        {ticks.map((tick) => {
          const y = pad.top + plotH - (tick / maxRuns) * plotH;
          return (
            <g key={tick}>
              <line x1={pad.left} x2={width - pad.right} y1={y} y2={y} className="chart-grid" />
              <text x={pad.left - 8} y={y + 4} textAnchor="end" className="chart-axis">{tick}</text>
            </g>
          );
        })}
        {overs.map((over, index) => {
          const cx = pad.left + index * slotW + slotW / 2;
          const barH = (over.runs / maxRuns) * plotH;
          const y = pad.top + plotH - barH;
          const wicketDots = Math.min(over.wickets, 4);
          return (
            <g key={`${over.innings}-${over.over}`}>
              <title>
                Over {over.over}: {over.runs} run{over.runs === 1 ? "" : "s"}, {over.wickets} wicket{over.wickets === 1 ? "" : "s"}
                {over.complete ? "" : " (in progress)"}
              </title>
              <rect
                x={cx - barW / 2}
                y={barH > 0 ? y : pad.top + plotH - 2}
                width={barW}
                height={barH > 0 ? barH : 2}
                rx={4}
                className={over.complete ? "chart-bar" : "chart-bar chart-bar--partial"}
              />
              {over.runs > 0 && (
                <text x={cx} y={Math.max(20, y - 6)} textAnchor="middle" className="chart-value">{over.runs}</text>
              )}
              {Array.from({ length: wicketDots }).map((_, dotIndex) => (
                <circle
                  key={dotIndex}
                  cx={cx + (dotIndex - (wicketDots - 1) / 2) * 8}
                  cy={Math.max(7, y - (over.runs > 0 ? 22 : 10))}
                  r={3.5}
                  className="chart-wicket"
                />
              ))}
              <text x={cx} y={height - 10} textAnchor="middle" className="chart-axis">
                {over.over}{over.complete ? "" : "*"}
              </text>
            </g>
          );
        })}
      </svg>
      <figcaption>
        <span>Red dot = wicket</span>
        <span>* = over in progress</span>
      </figcaption>
      <details className="chart-data-details">
        <summary>View data table</summary>
        <div className="table-wrapper" tabIndex={0} role="region" aria-label={`Runs per over data for ${label}`}>
          <table>
            <thead><tr><th scope="col">Over</th><th scope="col">Runs</th><th scope="col">Wkts</th><th scope="col">Total</th></tr></thead>
            <tbody>
              {overs.map((over) => (
                <tr key={over.over}>
                  <th scope="row">Over {over.over}{over.complete ? "" : " *"}</th>
                  <td>{over.runs}</td>
                  <td>{over.wickets}</td>
                  <td>{over.cumulativeRuns}/{over.cumulativeWickets}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </details>
    </figure>
  );
}

function CumulativeRunsChart({
  innings1Overs,
  innings2Overs,
  teamA,
  teamB,
  oversLimit,
  target,
  missingInnings1Note,
}: {
  innings1Overs: OverTotal[];
  innings2Overs: OverTotal[];
  teamA: string;
  teamB: string;
  oversLimit: number;
  target: number | null;
  missingInnings1Note?: boolean;
}) {
  const width = 440;
  const height = 210;
  const pad = { top: 22, right: 18, bottom: 32, left: 38 };
  const plotW = width - pad.left - pad.right;
  const plotH = height - pad.top - pad.bottom;
  const maxOverObserved = Math.max(
    oversLimit,
    ...innings1Overs.map((o) => o.over),
    ...innings2Overs.map((o) => o.over),
    1,
  );
  const maxRuns = niceMax(Math.max(
    target ?? 0,
    ...innings1Overs.map((o) => o.cumulativeRuns),
    ...innings2Overs.map((o) => o.cumulativeRuns),
    10,
  ), 10);

  const xFor = (over: number) => pad.left + (over / maxOverObserved) * plotW;
  const yFor = (runs: number) => pad.top + plotH - (runs / maxRuns) * plotH;

  const toPath = (overs: OverTotal[]) => {
    if (!overs.length) return "";
    const pts = [{ x: xFor(Math.max(0, overs[0]!.over - 1)), y: yFor(0) }];
    for (const o of overs) {
      const frac = o.complete ? o.over : o.over - 1 + o.legalBalls / 6;
      pts.push({ x: xFor(frac), y: yFor(o.cumulativeRuns) });
    }
    return pts.map((p, i) => `${i === 0 ? "M" : "L"} ${p.x.toFixed(1)} ${p.y.toFixed(1)}`).join(" ");
  };

  const yTicks = [0, Math.round(maxRuns / 2), maxRuns];
  const xStep = maxOverObserved <= 6 ? 1 : maxOverObserved <= 12 ? 2 : 5;
  const xTicks: number[] = [];
  for (let i = 0; i <= maxOverObserved; i += xStep) xTicks.push(i);
  if (xTicks.at(-1) !== maxOverObserved) xTicks.push(maxOverObserved);

  const renderWickets = (overs: OverTotal[], cls: string) =>
    overs.filter((o) => o.wickets > 0).map((o) => {
      const frac = o.complete ? o.over : o.over - 1 + o.legalBalls / 6;
      return (
        <circle key={`${o.innings}-${o.over}`} cx={xFor(frac)} cy={yFor(o.cumulativeRuns)} r={4} className={cls}>
          <title>Innings {o.innings}, Over {o.over}: {o.cumulativeRuns}/{o.cumulativeWickets} ({o.wickets} wkt)</title>
        </circle>
      );
    });

  return (
    <figure className="chart-card">
      <div className="chart-head">
        <h4>Cumulative progression</h4>
        <span>{innings2Overs.length && innings1Overs.length ? "Chase comparison" : "Match worm"}</span>
      </div>
      <svg className="chart-svg" viewBox={`0 0 ${width} ${height}`} role="img" aria-label="Cumulative runs progression line chart">
        <title>Cumulative runs progression</title>
        <desc>Line chart tracking total score by over across innings, with wicket markers and target reference line during a chase.</desc>
        {yTicks.map((tick) => {
          const y = yFor(tick);
          return (
            <g key={tick}>
              <line x1={pad.left} x2={width - pad.right} y1={y} y2={y} className="chart-grid" />
              <text x={pad.left - 8} y={y + 4} textAnchor="end" className="chart-axis">{tick}</text>
            </g>
          );
        })}
        {xTicks.map((tick) => (
          <text key={tick} x={xFor(tick)} y={height - 10} textAnchor="middle" className="chart-axis">{tick}</text>
        ))}
        {target !== null && (
          <g>
            <line x1={pad.left} x2={width - pad.right} y1={yFor(target)} y2={yFor(target)} className="chart-target-line" />
            <text x={width - pad.right} y={Math.max(12, yFor(target) - 5)} textAnchor="end" className="chart-target-label">Target {target}</text>
          </g>
        )}
        {innings1Overs.length > 0 && <path d={toPath(innings1Overs)} className="chart-line chart-line--one" />}
        {innings2Overs.length > 0 && <path d={toPath(innings2Overs)} className="chart-line chart-line--two" />}
        {renderWickets(innings1Overs, "chart-wicket")}
        {renderWickets(innings2Overs, "chart-wicket")}
      </svg>
      <figcaption className="chart-legend">
        {innings1Overs.length > 0 && <span><i className="swatch swatch--one" />{teamA}</span>}
        {innings2Overs.length > 0 && <span><i className="swatch swatch--two" />{teamB}</span>}
        <span><i className="swatch swatch--wicket" />Wicket</span>
        {missingInnings1Note && <span>Switch to Innings 1 above to load chase comparison.</span>}
      </figcaption>
    </figure>
  );
}

function RunRateChart({
  overs,
  label,
  targetRate,
}: {
  overs: OverTotal[];
  label: string;
  targetRate: number | null;
}) {
  const width = 440;
  const height = 190;
  const pad = { top: 20, right: 18, bottom: 30, left: 36 };
  const plotW = width - pad.left - pad.right;
  const plotH = height - pad.top - pad.bottom;
  const maxRate = niceMax(Math.max(targetRate ?? 0, ...overs.map((o) => o.runRate), 6), 6);
  const count = Math.max(overs.length, 1);
  const xFor = (idx: number) => count === 1 ? pad.left + plotW / 2 : pad.left + (idx / (count - 1)) * plotW;
  const yFor = (rate: number) => pad.top + plotH - (rate / maxRate) * plotH;
  const path = overs.map((o, i) => `${i === 0 ? "M" : "L"} ${xFor(i).toFixed(1)} ${yFor(o.runRate).toFixed(1)}`).join(" ");
  const yTicks = [0, Number((maxRate / 2).toFixed(1)), maxRate];

  return (
    <figure className="chart-card">
      <div className="chart-head">
        <h4>Run rate progression</h4>
        <span>{label}</span>
      </div>
      <svg className="chart-svg" viewBox={`0 0 ${width} ${height}`} role="img" aria-label={`Run rate progression for ${label}`}>
        <title>Run rate progression — {label}</title>
        <desc>Current run rate plotted after each over{targetRate !== null ? ` against target rate ${targetRate.toFixed(2)}` : ""}.</desc>
        {yTicks.map((tick) => (
          <g key={tick}>
            <line x1={pad.left} x2={width - pad.right} y1={yFor(tick)} y2={yFor(tick)} className="chart-grid" />
            <text x={pad.left - 8} y={yFor(tick) + 4} textAnchor="end" className="chart-axis">{tick}</text>
          </g>
        ))}
        {targetRate !== null && (() => {
          const ty = yFor(targetRate);
          const nearLast = overs.slice(-3).some((o) => Math.abs(yFor(o.runRate) - ty) < 18);
          const labelY = nearLast ? Math.min(pad.top + plotH - 6, ty + 14) : Math.max(15, ty - 6);
          const pillY = labelY - 11;
          return (
            <g>
              <line x1={pad.left} x2={width - pad.right} y1={ty} y2={ty} className="chart-target-line" />
              <rect x={width - pad.right - 56} y={pillY} width={56} height={15} rx={4} className="chart-target-bg" />
              <text x={width - pad.right - 4} y={labelY} textAnchor="end" className="chart-target-label">
                Par {targetRate.toFixed(2)}
              </text>
            </g>
          );
        })()}
        {overs.length > 0 && <path d={path} className="chart-line chart-line--one" />}
        {overs.map((o, i) => (
          <g key={o.over}>
            <circle cx={xFor(i)} cy={yFor(o.runRate)} r={3.5} className="chart-point">
              <title>Over {o.over}: CRR {o.runRate.toFixed(2)}</title>
            </circle>
            <text x={xFor(i)} y={height - 8} textAnchor="middle" className="chart-axis">{o.over}</text>
          </g>
        ))}
      </svg>
      <figcaption>
        <span>{targetRate !== null ? `Dashed line: innings par rate (${targetRate.toFixed(2)}/ov)` : "Runs per over cumulative average"}</span>
      </figcaption>
    </figure>
  );
}

function MixAndBattersCard({
  scoringMix,
  batters,
  label,
}: {
  scoringMix: ScoringMix;
  batters: readonly Batter[];
  label: string;
}) {
  const mix = toMixItems(scoringMix);
  const totalEvents = Math.max(1, mix.reduce((sum, item) => sum + item.value, 0));
  const topBatters = [...batters].sort((a, b) => b.runs - a.runs || a.balls - b.balls).slice(0, 6);
  const maxBatterRuns = Math.max(1, ...topBatters.map((b) => b.runs));

  return (
    <figure className="chart-card">
      <div className="chart-head">
        <h4>Scoring mix &amp; batters</h4>
        <span>{label}</span>
      </div>
      <div className="mix-bar" role="img" aria-label={mix.map((item) => `${item.label}: ${item.value}`).join(", ")}>
        {mix.filter((item) => item.value > 0).map((item) => (
          <span
            key={item.label}
            className={`mix-seg ${item.className}`}
            style={{ width: `${(item.value / totalEvents) * 100}%` }}
            title={`${item.label}: ${item.value}`}
          />
        ))}
      </div>
      <ul className="mix-legend">
        {mix.map((item) => (
          <li key={item.label}>
            <span className={`mix-dot-key ${item.className}`} aria-hidden="true" />
            <span>{item.label}</span>
            <b>{item.value}</b>
          </li>
        ))}
      </ul>
      {topBatters.length > 0 && (
        <ul className="batter-bars" aria-label={`Top batter contributions for ${label}`}>
          {topBatters.map((batter) => (
            <li key={batter.name}>
              <span className="batter-bar-name">{batter.name}{batter.isOut ? "" : " *"}</span>
              <span className="batter-bar-track" aria-hidden="true">
                <span className="batter-bar-fill" style={{ width: `${Math.max(4, (batter.runs / maxBatterRuns) * 100)}%` }} />
              </span>
              <span className="batter-bar-val">{batter.runs} <small>({batter.balls})</small></span>
            </li>
          ))}
        </ul>
      )}
    </figure>
  );
}

export function MatchCharts({
  match,
  selectedInnings,
  scorecard,
  innings1Scorecard,
  label,
  unavailableMessage,
}: {
  match: Match;
  selectedInnings: Innings;
  scorecard?: InningsScorecardResponse | null;
  innings1Scorecard?: InningsScorecardResponse | null;
  label: string;
  unavailableMessage?: string;
}) {
  if (!scorecard || !scorecard.available || !scorecard.scoreboard || !scorecard.overTotals.length) {
    return (
      <p className="empty-inline">
        {unavailableMessage ?? `Complete scorecard unavailable for ${label} charts.`}
      </p>
    );
  }

  const innings1Overs = selectedInnings === 1
    ? scorecard.overTotals
    : (innings1Scorecard?.available && innings1Scorecard.scoreboard?.inningsComplete ? innings1Scorecard.overTotals : []);
  const innings2Overs = selectedInnings === 2 ? scorecard.overTotals : [];
  const selectedOvers = scorecard.overTotals;
  const targetRate = selectedInnings === 2 && match.scoreboard.target !== null
    ? Number((match.scoreboard.target / match.oversLimit).toFixed(2))
    : null;

  return (
    <div className="charts-grid">
      <RunsPerOverChart overs={selectedOvers} label={label} />
      <CumulativeRunsChart
        innings1Overs={innings1Overs}
        innings2Overs={innings2Overs}
        teamA={match.teamA}
        teamB={match.teamB}
        oversLimit={match.oversLimit}
        target={match.scoreboard.target}
        missingInnings1Note={selectedInnings === 2 && innings1Overs.length === 0}
      />
      <RunRateChart overs={selectedOvers} label={label} targetRate={targetRate} />
      <MixAndBattersCard scoringMix={scorecard.scoringMix} batters={scorecard.scoreboard.batters} label={label} />
    </div>
  );
}
