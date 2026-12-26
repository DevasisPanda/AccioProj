import {
  BallsPageResponseSchema, BallsResponseSchema, ChatHistoryResponseSchema, InningsScorecardResponseSchema,
  LeaderboardResponseSchema, MatchesResponseSchema, MatchEventSchema, SummariesResponseSchema,
  type Ball, type Innings, type InningsScorecardResponse, type Leader, type Match, type Message, type Summary,
} from "@krikbuzz/contracts";
import { advanceInningsScorecard } from "@krikbuzz/cricket";
import { useCallback, useEffect, useRef, useState } from "react";
import { ApiError, errorText, request } from "./http.js";
import { readSaved, savePublic, type ScorecardsMap } from "./offlineStore.js";

export type Connection = "loading" | "reconnecting" | "syncing" | "live" | "offline" | "error";
export type PanelStatus = "idle" | "loading" | "loaded" | "stale" | "retrying" | "error";
export interface PanelState {
  status: PanelStatus;
  error: string;
  lastLoadedAt: number | null;
}

const initialPanel: PanelState = { status: "idle", error: "", lastLoadedAt: null };
const bySeq = (a: Ball, b: Ball) => a.seq - b.seq;

export function mergeBalls(existing: Ball[], incoming: Ball[]): Ball[] {
  const merged = new Map(existing.map((ball) => [ball.seq, ball]));
  for (const ball of incoming) {
    const prior = merged.get(ball.seq);
    merged.set(ball.seq, { ...ball, commentary: ball.commentary ?? prior?.commentary ?? null });
  }
  return [...merged.values()].sort(bySeq);
}

export function mergeMessages(existing: Message[], incoming: Message[]): Message[] {
  return [...new Map([...existing, ...incoming].map((message) => [message.id, message])).values()]
    .sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id)).slice(-100);
}

function mergeSummaries(previous: Summary[], incoming: Summary[]): Summary[] {
  return [...new Map([...previous, ...incoming].map((summary) => [
    `${summary.matchCycle}/${summary.innings}`, summary,
  ])).values()].sort((a, b) => a.throughSeq - b.throughSeq).slice(-16);
}

function isScorecardFreshForMatch(
  scorecard: InningsScorecardResponse | undefined,
  match: Match,
  innings: Innings,
): boolean {
  if (!scorecard || scorecard.matchId !== match.id || scorecard.matchCycle !== match.matchCycle || scorecard.innings !== innings) {
    return false;
  }
  if (innings === 1 && match.currentInnings === 2) {
    return scorecard.available && scorecard.scoreboard !== null && scorecard.scoreboard.inningsComplete;
  }
  return scorecard.available
    ? scorecard.throughSeq === match.scoreboard.throughSeq
    : match.scoreboard.throughSeq === 0;
}

export function useMatch(matchId: string) {
  const [match, setMatch] = useState<Match | null>(null);
  const [feed, setFeed] = useState<Ball[]>([]);
  const [scorecards, setScorecards] = useState<ScorecardsMap>({});
  const [scorecardStates, setScorecardStates] = useState<Partial<Record<Innings, PanelState>>>({});
  const [messages, setMessages] = useState<Message[]>([]);
  const [leaders, setLeaders] = useState<Leader[]>([]);
  const [summaries, setSummaries] = useState<Summary[]>([]);
  const [leadersState, setLeadersState] = useState<PanelState>(initialPanel);
  const [messagesState, setMessagesState] = useState<PanelState>(initialPanel);
  const [summariesState, setSummariesState] = useState<PanelState>(initialPanel);
  const [connection, setConnection] = useState<Connection>("loading");
  const [error, setError] = useState("");
  const [updatedAt, setUpdatedAt] = useState<number | null>(null);
  const [announcement, setAnnouncement] = useState("");
  const [wicket, setWicket] = useState("");
  const [syncRevision, setSyncRevision] = useState(0);
  const [boardRevision, setBoardRevision] = useState(0);
  const [loadingOlder, setLoadingOlder] = useState(false);
  const [olderError, setOlderError] = useState("");
  const [hasMoreOlder, setHasMoreOlder] = useState(true);

  const matchRef = useRef<Match | null>(null);
  const feedRef = useRef<Ball[]>([]);
  const scorecardsRef = useRef<ScorecardsMap>({});
  const scorecardStatesRef = useRef<Partial<Record<Innings, PanelState>>>({});
  const updatedAtRef = useRef<number | null>(null);
  const leadersStateRef = useRef<PanelState>(initialPanel);
  const messagesStateRef = useRef<PanelState>(initialPanel);
  const summariesStateRef = useRef<PanelState>(initialPanel);
  const fetchedPrevCyclesRef = useRef<Set<number>>(new Set());
  const retryRef = useRef<() => void>(() => undefined);
  const activeId = useRef(matchId);
  activeId.current = matchId;
  const refreshRef = useRef<() => void>(() => undefined);
  const retryLeadersRef = useRef<() => void>(() => undefined);
  const retryMessagesRef = useRef<() => void>(() => undefined);
  const retrySummariesRef = useRef<() => void>(() => undefined);
  const loadPreviousSummariesRef = useRef<(cycle: number) => Promise<void>>(async () => undefined);
  const loadScorecardRef = useRef<(innings: Innings) => void>(() => undefined);
  const retryScorecardRef = useRef<(innings: Innings) => void>(() => undefined);
  const olderAbortRef = useRef<AbortController | null>(null);
  const olderBusyRef = useRef(false);

  const acceptMessage = useCallback((message: Message) => {
    if (message.matchId === activeId.current) {
      setMessages((current) => mergeMessages(current, [message]));
      setMessagesState((current) => {
        const next: PanelState = current.status === "error"
          ? { status: "stale", error: current.error, lastLoadedAt: Date.now() }
          : { status: "loaded", error: "", lastLoadedAt: Date.now() };
        messagesStateRef.current = next;
        return next;
      });
    }
  }, []);

  const loadScorecard = useCallback((innings: Innings) => loadScorecardRef.current(innings), []);
  const retryScorecard = useCallback((innings: Innings) => retryScorecardRef.current(innings), []);

  useEffect(() => {
    let active = true;
    let socket: WebSocket | null = null;
    let retryTimer = 0;
    let failures = 0;
    let live = false;
    let starting = false;
    let badCursorReset = false;
    let boardThrough = -1;
    let boardGeneration = 0;
    let syncedAt = 0;
    let scorecardNeedsRevalidate = false;
    const scorecardGen: Record<Innings, number> = { 1: 0, 2: 0 };
    const scorecardInFlightKey: Partial<Record<Innings, string>> = {};
    const patchMap = new Map<number, string>();
    const abort = new AbortController();
    const base = `/api/matches/${encodeURIComponent(matchId)}`;
    const options = { signal: abort.signal };

    olderAbortRef.current?.abort();
    olderAbortRef.current = null;
    olderBusyRef.current = false;
    fetchedPrevCyclesRef.current = new Set();

    matchRef.current = null;
    feedRef.current = [];
    scorecardsRef.current = {};
    scorecardStatesRef.current = {};
    updatedAtRef.current = null;
    leadersStateRef.current = initialPanel;
    messagesStateRef.current = initialPanel;
    summariesStateRef.current = initialPanel;

    setMatch(null); setFeed([]); setScorecards({}); setScorecardStates({});
    setMessages([]); setLeaders([]); setSummaries([]);
    setLeadersState(initialPanel); setMessagesState(initialPanel); setSummariesState(initialPanel);
    setConnection("loading"); setError(""); setAnnouncement(""); setWicket("");
    setUpdatedAt(null); setOlderError(""); setLoadingOlder(false); setHasMoreOlder(true);

    function setPanel(
      ref: { current: PanelState },
      setter: (next: PanelState) => void,
      next: PanelState,
    ) {
      ref.current = next;
      setter(next);
    }

    function setScorecardsMap(next: ScorecardsMap) {
      scorecardsRef.current = next;
      setScorecards(next);
    }

    function setScorecardState(innings: Innings, next: PanelState) {
      const updated = { ...scorecardStatesRef.current, [innings]: next };
      scorecardStatesRef.current = updated;
      setScorecardStates(updated);
    }

    function invalidateScorecards(targets: readonly Innings[]) {
      const nextCards: ScorecardsMap = { ...scorecardsRef.current };
      const nextStates: Partial<Record<Innings, PanelState>> = { ...scorecardStatesRef.current };
      for (const innings of targets) {
        scorecardGen[innings] += 1;
        delete scorecardInFlightKey[innings];
        delete nextCards[innings];
        delete nextStates[innings];
      }
      scorecardsRef.current = nextCards;
      scorecardStatesRef.current = nextStates;
      setScorecards(nextCards);
      setScorecardStates(nextStates);
    }

    function applyFeed(incoming: Ball[], replace = false) {
      const patched = incoming.map((ball) => ({ ...ball, commentary: patchMap.get(ball.seq) ?? ball.commentary }));
      const prior = replace ? [] : feedRef.current;
      feedRef.current = mergeBalls(prior, patched).slice(-Math.max(600, prior.length));
      setFeed(feedRef.current);
      if (feedRef.current[0]?.seq === 1) setHasMoreOlder(false);
    }

    function applyMatch(next: Match, freshness = next.recentBalls.at(-1)?.serverTimestamp ?? Date.now(), cache = true) {
      matchRef.current = next;
      updatedAtRef.current = freshness;
      setMatch(next); setUpdatedAt(freshness);
      if (cache) savePublic(next, freshness, scorecardsRef.current);
    }

    async function loadScorecard(
      innings: Innings,
      requestedCycle?: number,
      opts: { force?: boolean; allowCatchup?: boolean } = {},
    ) {
      const scope = matchRef.current;
      if (!scope || !active) return;
      const cycle = requestedCycle ?? scope.matchCycle;
      if (cycle !== scope.matchCycle || !navigator.onLine) return;
      const force = opts.force ?? false;
      const allowCatchup = opts.allowCatchup ?? true;
      const targetSeq = innings === scope.currentInnings ? scope.scoreboard.throughSeq : -1;
      const requestKey = `${cycle}:${innings}:${targetSeq}`;
      if (!force && scorecardInFlightKey[innings] === requestKey) return;
      if (!force && isScorecardFreshForMatch(scorecardsRef.current[innings], scope, innings)) return;

      const gen = ++scorecardGen[innings];
      scorecardInFlightKey[innings] = requestKey;
      const prev = scorecardStatesRef.current[innings] ?? initialPanel;
      const hasSameCycleCard = scorecardsRef.current[innings]?.matchCycle === cycle;
      setScorecardState(innings, {
        ...prev,
        status: (prev.lastLoadedAt && hasSameCycleCard) || prev.status === "error" ? "retrying" : "loading",
        error: "",
      });

      try {
        const incoming = await request(
          `${base}/scorecard?cycle=${cycle}&innings=${innings}`,
          InningsScorecardResponseSchema,
          options,
        );
        if (!active || abort.signal.aborted || gen !== scorecardGen[innings]) return;
        const current = matchRef.current;
        if (!current || current.matchCycle !== cycle) return;
        if (incoming.matchId !== matchId || incoming.matchCycle !== cycle || incoming.innings !== innings) return;

        const existing = scorecardsRef.current[innings];
        const sameScope = existing && existing.matchCycle === cycle && existing.innings === innings ? existing : undefined;
        if (sameScope?.available) {
          // Never regress a newer WS-advanced scorecard or replace it with an unavailable response.
          if ((!incoming.available && sameScope.throughSeq > 0) || incoming.throughSeq < sameScope.throughSeq) {
            setScorecardState(innings, {
              status: isScorecardFreshForMatch(sameScope, current, innings) ? "loaded" : "stale",
              error: "",
              lastLoadedAt: scorecardStatesRef.current[innings]?.lastLoadedAt ?? Date.now(),
            });
            return;
          }
        }

        const nextCards: ScorecardsMap = { ...scorecardsRef.current, [innings]: incoming };
        setScorecardsMap(nextCards);
        savePublic(current, updatedAtRef.current ?? Date.now(), nextCards);

        if (isScorecardFreshForMatch(incoming, current, innings)) {
          setScorecardState(innings, { status: "loaded", error: "", lastLoadedAt: Date.now() });
        } else if (innings === current.currentInnings && incoming.available && incoming.throughSeq < current.scoreboard.throughSeq) {
          setScorecardState(innings, { status: "stale", error: "", lastLoadedAt: Date.now() });
          // Bounded single follow-up fetch when WS advanced while the HTTP snapshot was in flight.
          if (allowCatchup) void loadScorecard(innings, cycle, { force: true, allowCatchup: false });
        } else if (!incoming.available) {
          setScorecardState(innings, {
            status: "error",
            error: "Complete scorecard is not available yet.",
            lastLoadedAt: scorecardStatesRef.current[innings]?.lastLoadedAt ?? null,
          });
        } else {
          setScorecardState(innings, { status: "stale", error: "", lastLoadedAt: Date.now() });
        }
      } catch (failure) {
        if (!active || abort.signal.aborted || gen !== scorecardGen[innings]) return;
        const current = matchRef.current;
        if (!current || current.matchCycle !== cycle) return;
        const existing = scorecardsRef.current[innings];
        const hasCurrentCycle = Boolean(existing && existing.matchCycle === cycle && existing.available);
        setScorecardState(innings, {
          status: hasCurrentCycle ? "stale" : "error",
          error: errorText(failure),
          lastLoadedAt: scorecardStatesRef.current[innings]?.lastLoadedAt ?? null,
        });
      } finally {
        if (gen === scorecardGen[innings]) delete scorecardInFlightKey[innings];
      }
    }

    async function getSnapshot() {
      const all = await request("/api/matches", MatchesResponseSchema, options);
      return all.find((entry) => entry.id === matchId) ?? null;
    }

    async function loadLeaders() {
      const scope = matchRef.current;
      if (!scope || !active) return;
      const cycle = scope.matchCycle;
      const generation = ++boardGeneration;
      const revision = boardThrough;
      const prev = leadersStateRef.current;
      setPanel(leadersStateRef, setLeadersState, {
        ...prev,
        status: prev.lastLoadedAt ? (prev.status === "stale" ? "retrying" : prev.status) : prev.status === "error" ? "retrying" : "loading",
        error: "",
      });
      try {
        const board = await request(base + "/leaderboard", LeaderboardResponseSchema, options);
        if (!active) return;
        if (generation === boardGeneration && boardThrough === revision && matchRef.current?.matchCycle === cycle) {
          setLeaders(board);
          setBoardRevision((value) => value + 1);
        }
        setPanel(leadersStateRef, setLeadersState, { status: "loaded", error: "", lastLoadedAt: Date.now() });
      } catch (failure) {
        if (!active || abort.signal.aborted) return;
        const message = errorText(failure);
        setPanel(leadersStateRef, setLeadersState, {
          status: leadersStateRef.current.lastLoadedAt ? "stale" : "error",
          error: message,
          lastLoadedAt: leadersStateRef.current.lastLoadedAt,
        });
      }
    }

    async function loadMessages() {
      if (!active) return;
      const prev = messagesStateRef.current;
      setPanel(messagesStateRef, setMessagesState, {
        ...prev,
        status: prev.lastLoadedAt ? (prev.status === "stale" ? "retrying" : prev.status) : prev.status === "error" ? "retrying" : "loading",
        error: "",
      });
      try {
        const { messages: incoming } = await request(base + "/chat?limit=50", ChatHistoryResponseSchema, options);
        if (!active) return;
        setMessages((current) => mergeMessages(current, incoming));
        setPanel(messagesStateRef, setMessagesState, { status: "loaded", error: "", lastLoadedAt: Date.now() });
      } catch (failure) {
        if (!active || abort.signal.aborted) return;
        const message = errorText(failure);
        setPanel(messagesStateRef, setMessagesState, {
          status: messagesStateRef.current.lastLoadedAt ? "stale" : "error",
          error: message,
          lastLoadedAt: messagesStateRef.current.lastLoadedAt,
        });
      }
    }

    async function loadPreviousSummaries(cycle: number) {
      if (!active || cycle < 1 || fetchedPrevCyclesRef.current.has(cycle)) return;
      fetchedPrevCyclesRef.current.add(cycle);
      try {
        const { summaries: incoming } = await request(base + "/summaries?cycle=" + cycle, SummariesResponseSchema, options);
        if (active && incoming.length) {
          setSummaries((current) => mergeSummaries(current, incoming));
        }
      } catch {
        // Prior cycle recap lookup is best-effort and must not disrupt the live view.
        fetchedPrevCyclesRef.current.delete(cycle);
      }
    }

    async function loadSummaries() {
      const scope = matchRef.current;
      if (!scope || !active) return;
      const cycle = scope.matchCycle;
      const prev = summariesStateRef.current;
      setPanel(summariesStateRef, setSummariesState, {
        ...prev,
        status: prev.lastLoadedAt ? (prev.status === "stale" ? "retrying" : prev.status) : prev.status === "error" ? "retrying" : "loading",
        error: "",
      });
      try {
        const { summaries: incoming } = await request(base + "/summaries?cycle=" + cycle, SummariesResponseSchema, options);
        if (!active) return;
        setSummaries((current) => mergeSummaries(current, incoming));
        setPanel(summariesStateRef, setSummariesState, { status: "loaded", error: "", lastLoadedAt: Date.now() });
        if (cycle > 1) void loadPreviousSummaries(cycle - 1);
      } catch (failure) {
        if (!active || abort.signal.aborted) return;
        const message = errorText(failure);
        setPanel(summariesStateRef, setSummariesState, {
          status: summariesStateRef.current.lastLoadedAt ? "stale" : "error",
          error: message,
          lastLoadedAt: summariesStateRef.current.lastLoadedAt,
        });
      }
    }

    async function refreshSnapshotSlice() {
      const previousSync = syncedAt;
      try {
        const snapshot = await getSnapshot();
        if (!snapshot || !active || previousSync !== syncedAt) return;
        const current = matchRef.current;
        if (!current) return;
        const arrived = snapshot.recentBalls.filter((ball) => ball.seq <= current.latestSeq);
        applyFeed(arrived);
        const recentBalls = mergeBalls(current.recentBalls, arrived).slice(-24);
        if (recentBalls.at(-1)?.seq === current.latestSeq) applyMatch({ ...current, recentBalls });
      } catch {
        // Snapshot fill is supplementary on synced; socket remains authoritative.
      }
    }

    async function refreshSide() {
      const scope = matchRef.current;
      if (!scope || !active) return;
      const curInnings = scope.currentInnings;
      const targetKey = `${scope.matchCycle}:${curInnings}:${scope.scoreboard.throughSeq}`;
      const forceScorecard = (syncedAt > 1 || scorecardNeedsRevalidate) && scorecardInFlightKey[curInnings] !== targetKey;
      scorecardNeedsRevalidate = false;
      await Promise.allSettled([
        loadLeaders(),
        loadMessages(),
        loadSummaries(),
        refreshSnapshotSlice(),
        loadScorecard(curInnings, scope.matchCycle, { force: forceScorecard }),
      ]);
    }

    refreshRef.current = () => void refreshSide();
    retryLeadersRef.current = () => void loadLeaders();
    retryMessagesRef.current = () => void loadMessages();
    retrySummariesRef.current = () => void loadSummaries();
    loadPreviousSummariesRef.current = loadPreviousSummaries;
    loadScorecardRef.current = (innings: Innings) => void loadScorecard(innings, matchRef.current?.matchCycle, { force: false });
    retryScorecardRef.current = (innings: Innings) => void loadScorecard(innings, matchRef.current?.matchCycle, { force: true });

    function schedule() {
      if (!active || retryTimer) return;
      if (!navigator.onLine) { setConnection("offline"); return; }
      setConnection(matchRef.current ? "reconnecting" : "loading");
      const delay = Math.min(500 * 2 ** Math.min(failures++, 4), 5000) * (0.85 + Math.random() * 0.3);
      retryTimer = window.setTimeout(() => { retryTimer = 0; void connect(); }, delay);
    }

    function disposeSocket() {
      const prior = socket;
      socket = null;
      live = false;
      prior?.close();
    }

    async function connect() {
      if (!active || starting || socket) return;
      if (!navigator.onLine) { setConnection("offline"); return; }
      starting = true;
      try {
        if (!matchRef.current) {
          const snapshot = await getSnapshot();
          if (!active) return;
          if (!snapshot) { setError("This match could not be found."); setConnection("error"); return; }
          applyFeed(snapshot.recentBalls, true);
          applyMatch(snapshot);
          setHasMoreOlder((snapshot.recentBalls[0]?.seq ?? 1) > 1);
          void loadScorecard(snapshot.currentInnings, snapshot.matchCycle, { force: false });
        } else if (!isScorecardFreshForMatch(scorecardsRef.current[matchRef.current.currentInnings], matchRef.current, matchRef.current.currentInnings)) {
          void loadScorecard(matchRef.current.currentInnings, matchRef.current.matchCycle, { force: false });
        }
        if (!active) return;
        const current = matchRef.current!;
        const scheme = location.protocol === "https:" ? "wss:" : "ws:";
        const endpoint = `${scheme}//${location.host}/ws?matchId=${encodeURIComponent(matchId)}&since=${current.latestSeq}`;
        setConnection("reconnecting"); setError("");
        const ws = new WebSocket(endpoint);
        socket = ws; live = false;
        ws.onopen = () => { if (active && socket === ws) setConnection("syncing"); };
        ws.onmessage = (frame) => {
          if (!active || socket !== ws) return;
          let decoded: unknown;
          try { decoded = JSON.parse(String(frame.data)); } catch { ws.close(); return; }
          const parsed = MatchEventSchema.safeParse(decoded);
          if (!parsed.success || parsed.data.matchId !== matchId) { ws.close(); return; }
          const event = parsed.data;
          const state = matchRef.current;
          if (!state) return;
          if (event.type === "ball") {
            if (event.seq <= state.latestSeq) return;
            if (event.seq !== state.latestSeq + 1) { ws.close(); return; }
            const changedCycle = event.ball.matchCycle !== state.matchCycle;
            const changedInnings = !changedCycle && event.ball.innings !== state.currentInnings;
            let needsScorecardFetch = false;
            if (changedCycle) {
              boardThrough = -1; boardGeneration++; setLeaders([]);
              void loadPreviousSummaries(state.matchCycle);
              invalidateScorecards([1, 2]);
              needsScorecardFetch = true;
            } else if (changedInnings) {
              const firstCard = scorecardsRef.current[1];
              const keepFirst = Boolean(
                firstCard
                && firstCard.matchCycle === event.ball.matchCycle
                && firstCard.available
                && firstCard.scoreboard?.inningsComplete,
              );
              invalidateScorecards(keepFirst ? [2] : [1, 2]);
              needsScorecardFetch = true;
            } else {
              const currentSc = scorecardsRef.current[event.ball.innings];
              if (currentSc && currentSc.matchCycle === event.ball.matchCycle && currentSc.available && currentSc.throughSeq === event.seq - 1) {
                const nextSc = advanceInningsScorecard(currentSc, event.ball, event.scoreboard, state.oversLimit);
                if (nextSc) {
                  setScorecardsMap({ ...scorecardsRef.current, [event.ball.innings]: nextSc });
                  setScorecardState(event.ball.innings, { status: "loaded", error: "", lastLoadedAt: Date.now() });
                } else {
                  setScorecardState(event.ball.innings, {
                    status: "stale",
                    error: "",
                    lastLoadedAt: scorecardStatesRef.current[event.ball.innings]?.lastLoadedAt ?? null,
                  });
                  needsScorecardFetch = true;
                }
              } else if (currentSc && currentSc.matchCycle === event.ball.matchCycle) {
                setScorecardState(event.ball.innings, {
                  status: "stale",
                  error: "",
                  lastLoadedAt: scorecardStatesRef.current[event.ball.innings]?.lastLoadedAt ?? null,
                });
                needsScorecardFetch = !scorecardInFlightKey[event.ball.innings];
              } else {
                needsScorecardFetch = !scorecardInFlightKey[event.ball.innings];
              }
            }
            applyFeed([event.ball]);
            applyMatch({ ...state, latestSeq: event.seq, matchCycle: event.ball.matchCycle,
              currentInnings: event.ball.innings, scoreboard: event.scoreboard,
              recentBalls: feedRef.current.filter((ball) => ball.seq <= event.seq).slice(-24),
              nextPrediction: event.nextPrediction });
            if (needsScorecardFetch) {
              void loadScorecard(event.ball.innings, event.ball.matchCycle, { force: false });
            }
            if (changedCycle || event.scoreboard.inningsComplete || event.ball.ballInOver === 6) {
              setBoardRevision((value) => value + 1);
            }
            if (live) {
              const outcome = event.ball.isWicket ? "Wicket" : `${event.ball.totalRuns} runs`;
              const line = `${outcome}. ${event.scoreboard.battingTeam} ${event.scoreboard.runs} for ${event.scoreboard.wickets}.`;
              if (event.ball.isWicket) setWicket(line);
              else setAnnouncement(line);
            }
          } else if (event.type === "commentary") {
            patchMap.set(event.seq, event.commentary);
            if (patchMap.size > 128) patchMap.delete(patchMap.keys().next().value!);
            const existing = feedRef.current.find((ball) => ball.seq === event.seq);
            if (existing) applyFeed([{ ...existing, commentary: event.commentary }]);
            if (state.recentBalls.some((ball) => ball.seq === event.seq)) {
              applyMatch({ ...state, recentBalls: state.recentBalls.map((ball) =>
                ball.seq === event.seq ? { ...ball, commentary: event.commentary } : ball) });
            }
          } else if (event.type === "chat") {
            acceptMessage(event.message);
          } else if (event.type === "leaderboard") {
            if (state.matchCycle === event.matchCycle && event.throughSeq >= boardThrough) {
              boardThrough = event.throughSeq; boardGeneration++;
              setLeaders(event.leaderboard);
              setPanel(leadersStateRef, setLeadersState, { status: "loaded", error: "", lastLoadedAt: Date.now() });
              setBoardRevision((value) => value + 1);
            }
          } else if (event.type === "innings_summary") {
            setSummaries((previous) => mergeSummaries(previous, [event.summary]));
          } else if (event.type === "synced") {
            if (event.throughSeq !== state.latestSeq) { ws.close(); return; }
            live = true; failures = 0; badCursorReset = false; syncedAt++;
            setConnection("live"); setSyncRevision((value) => value + 1);
            setAnnouncement("Match synchronized. Live updates resumed.");
            void refreshSide();
          }
        };
        ws.onerror = () => ws.close();
        ws.onclose = async (event) => {
          if (!active || socket !== ws) return;
          socket = null; live = false;
          if (event.code === 1008 && !badCursorReset) {
            badCursorReset = true;
            try {
              const fresh = await getSnapshot();
              if (!active) return;
              if (!fresh) { setConnection("error"); setError("This match is unavailable."); return; }
              if (fresh.latestSeq < (matchRef.current?.latestSeq ?? 0)) {
                invalidateScorecards([1, 2]);
                applyFeed(fresh.recentBalls, true); applyMatch(fresh);
                setHasMoreOlder((fresh.recentBalls[0]?.seq ?? 1) > 1);
                void loadScorecard(fresh.currentInnings, fresh.matchCycle, { force: false });
              }
            } catch { /* retry below */ }
          } else if (event.code === 1008) {
            setConnection("error"); setError("The live connection could not validate this match."); return;
          }
          schedule();
        };
      } catch (failure) {
        if (!active) return;
        setError(failure instanceof Error ? failure.message : "Could not reach the match.");
        schedule();
      } finally { starting = false; }
    }

    function retry() {
      window.clearTimeout(retryTimer); retryTimer = 0; failures = 0; badCursorReset = false;
      disposeSocket(); void connect();
    }
    retryRef.current = retry;
    function offline() {
      window.clearTimeout(retryTimer); retryTimer = 0;
      disposeSocket(); setConnection("offline");
    }
    window.addEventListener("online", retry);
    window.addEventListener("offline", offline);
    void readSaved(matchId).then((saved) => {
      if (!active) return;
      if (saved) {
        const restoredCards = saved.scorecards ?? {};
        const restoredStates: Partial<Record<Innings, PanelState>> = {};
        for (const innings of [1, 2] as const) {
          const card = restoredCards[innings];
          if (card) {
            restoredStates[innings] = {
              status: isScorecardFreshForMatch(card, saved.match, innings) ? "loaded" : "stale",
              error: "",
              lastLoadedAt: saved.savedAt,
            };
          }
        }
        setScorecardsMap(restoredCards);
        scorecardStatesRef.current = restoredStates;
        setScorecardStates(restoredStates);
        scorecardNeedsRevalidate = Boolean(restoredCards[saved.match.currentInnings]);
        applyFeed(saved.match.recentBalls, true);
        applyMatch(saved.match, saved.savedAt, false);
        setHasMoreOlder((saved.match.recentBalls[0]?.seq ?? 1) > 1);
      }
      void connect();
    });
    return () => {
      active = false; abort.abort(); olderAbortRef.current?.abort(); disposeSocket(); window.clearTimeout(retryTimer);
      window.removeEventListener("online", retry); window.removeEventListener("offline", offline);
    };
  }, [matchId, acceptMessage]);

  async function older() {
    if (olderBusyRef.current || !feedRef.current.length) return;
    const targetMatch = matchId;
    const first = feedRef.current[0].seq;
    if (first <= 1) { setHasMoreOlder(false); return; }
    const controller = new AbortController();
    olderAbortRef.current = controller;
    olderBusyRef.current = true;
    setLoadingOlder(true); setOlderError("");
    try {
      let incoming: Ball[];
      let more: boolean;
      try {
        const page = await request(
          `/api/matches/${encodeURIComponent(targetMatch)}/balls/page?before=${first}&limit=50`,
          BallsPageResponseSchema,
          { signal: controller.signal },
        );
        incoming = page.balls.filter((ball) => ball.seq < first);
        more = page.hasMore && (page.nextBefore === null ? incoming.length > 0 : page.nextBefore > 0);
      } catch (pageError) {
        if (controller.signal.aborted) return;
        // Gracefully fall back to the existing /balls?since=... endpoint if /balls/page is absent.
        if (pageError instanceof ApiError && (pageError.status === 404 || pageError.status === 501)) {
          const { balls } = await request(
            `/api/matches/${encodeURIComponent(targetMatch)}/balls?since=${Math.max(0, first - 101)}`,
            BallsResponseSchema,
            { signal: controller.signal },
          );
          incoming = balls.filter((ball) => ball.seq < first);
          const mergedFirst = incoming[0]?.seq ?? first;
          more = mergedFirst > 1 && incoming.length > 0;
        } else {
          throw pageError;
        }
      }
      if (controller.signal.aborted || activeId.current !== targetMatch) return;
      feedRef.current = mergeBalls(feedRef.current, incoming);
      setFeed(feedRef.current);
      setHasMoreOlder(more && (feedRef.current[0]?.seq ?? 0) > 1);
    } catch (failure) {
      if (!controller.signal.aborted && activeId.current === targetMatch) {
        setOlderError(failure instanceof Error ? failure.message : "Cannot load older deliveries.");
      }
    } finally {
      if (olderAbortRef.current === controller) {
        olderAbortRef.current = null;
        olderBusyRef.current = false;
        setLoadingOlder(false);
      }
    }
  }

  return {
    match, feed, scorecards, scorecardStates, messages, leaders, summaries,
    leadersState, messagesState, summariesState,
    connection, error, updatedAt, announcement, wicket, syncRevision, boardRevision,
    retry: () => retryRef.current(),
    refreshSide: () => refreshRef.current(),
    retryLeaders: () => retryLeadersRef.current(),
    retryMessages: () => retryMessagesRef.current(),
    retrySummaries: () => retrySummariesRef.current(),
    loadPreviousSummaries: (cycle: number) => loadPreviousSummariesRef.current(cycle),
    loadScorecard,
    retryScorecard,
    acceptMessage, older, loadingOlder, olderError, hasMoreOlder,
  };
}
