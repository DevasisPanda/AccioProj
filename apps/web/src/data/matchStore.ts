import {
  BallsResponseSchema, ChatHistoryResponseSchema, LeaderboardResponseSchema, MatchesResponseSchema,
  MatchEventSchema, SummariesResponseSchema,
  type Ball, type Leader, type Match, type Message, type Summary,
} from "@krikbuzz/contracts";
import { useCallback, useEffect, useRef, useState } from "react";
import { request } from "./http.js";
import { readSaved, savePublic } from "./offlineStore.js";

export type Connection = "loading" | "reconnecting" | "syncing" | "live" | "offline" | "error";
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
  ])).values()].sort((a, b) => a.throughSeq - b.throughSeq).slice(-8);
}

export function useMatch(matchId: string) {
  const [match, setMatch] = useState<Match | null>(null);
  const [feed, setFeed] = useState<Ball[]>([]);
  const [messages, setMessages] = useState<Message[]>([]);
  const [leaders, setLeaders] = useState<Leader[]>([]);
  const [summaries, setSummaries] = useState<Summary[]>([]);
  const [connection, setConnection] = useState<Connection>("loading");
  const [error, setError] = useState("");
  const [updatedAt, setUpdatedAt] = useState<number | null>(null);
  const [announcement, setAnnouncement] = useState("");
  const [wicket, setWicket] = useState("");
  const [syncRevision, setSyncRevision] = useState(0);
  const [boardRevision, setBoardRevision] = useState(0);
  const [loadingOlder, setLoadingOlder] = useState(false);
  const [olderError, setOlderError] = useState("");
  const matchRef = useRef<Match | null>(null);
  const feedRef = useRef<Ball[]>([]);
  const retryRef = useRef<() => void>(() => undefined);
  const activeId = useRef(matchId);
  activeId.current = matchId;
  const refreshRef = useRef<() => void>(() => undefined);
  const acceptMessage = useCallback((message: Message) => {
    if (message.matchId === activeId.current) setMessages((current) => mergeMessages(current, [message]));
  }, []);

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
    const patchMap = new Map<number, string>();
    const abort = new AbortController();
    const base = `/api/matches/${encodeURIComponent(matchId)}`;
    const options = { signal: abort.signal };

    matchRef.current = null;
    feedRef.current = [];
    setMatch(null); setFeed([]); setMessages([]); setLeaders([]); setSummaries([]);
    setConnection("loading"); setError(""); setAnnouncement(""); setWicket("");
    setUpdatedAt(null); setOlderError("");

    function applyFeed(incoming: Ball[], replace = false) {
      const patched = incoming.map((ball) => ({ ...ball, commentary: patchMap.get(ball.seq) ?? ball.commentary }));
      const prior = replace ? [] : feedRef.current;
      feedRef.current = mergeBalls(prior, patched).slice(-Math.max(600, prior.length));
      setFeed(feedRef.current);
    }

    function applyMatch(next: Match, freshness = next.recentBalls.at(-1)?.serverTimestamp ?? Date.now(), cache = true) {
      matchRef.current = next;
      setMatch(next); setUpdatedAt(freshness);
      if (cache) savePublic(next, freshness);
    }

    async function getSnapshot() {
      const all = await request("/api/matches", MatchesResponseSchema, options);
      return all.find((entry) => entry.id === matchId) ?? null;
    }

    async function refreshSide() {
      const scope = matchRef.current;
      if (!scope || !active) return;
      const cycle = scope.matchCycle;
      const generation = ++boardGeneration;
      const revision = boardThrough;
      const previousSync = syncedAt;
      const jobs = [
        request(base + "/leaderboard", LeaderboardResponseSchema, options).then((board) => {
          if (active && generation === boardGeneration && boardThrough === revision && matchRef.current?.matchCycle === cycle) {
            setLeaders(board); setBoardRevision((value) => value + 1);
          }
        }),
        request(base + "/chat?limit=50", ChatHistoryResponseSchema, options).then(({ messages: incoming }) => {
          if (active) setMessages((current) => mergeMessages(current, incoming));
        }),
        request(base + "/summaries?cycle=" + cycle, SummariesResponseSchema, options).then(({ summaries: incoming }) => {
          if (active) setSummaries((current) => mergeSummaries(current, incoming));
        }),
        getSnapshot().then((snapshot) => {
          if (!snapshot || !active || previousSync !== syncedAt) return;
          const current = matchRef.current;
          if (!current) return;
          const arrived = snapshot.recentBalls.filter((ball) => ball.seq <= current.latestSeq);
          applyFeed(arrived);
          const recentBalls = mergeBalls(current.recentBalls, arrived).slice(-24);
          if (recentBalls.at(-1)?.seq === current.latestSeq) applyMatch({ ...current, recentBalls });
        }),
      ];
      await Promise.allSettled(jobs);
    }
    refreshRef.current = () => void refreshSide();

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
            if (changedCycle) { boardThrough = -1; boardGeneration++; setLeaders([]); }
            applyFeed([event.ball]);
            const latest = feedRef.current.filter((ball) => ball.seq <= event.seq).slice(-24);
            applyMatch({ ...state, latestSeq: event.seq, matchCycle: event.ball.matchCycle,
              currentInnings: event.ball.innings, scoreboard: event.scoreboard, recentBalls: latest,
              nextPrediction: event.nextPrediction });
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
              setLeaders(event.leaderboard); setBoardRevision((value) => value + 1);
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
                applyFeed(fresh.recentBalls, true); applyMatch(fresh);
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
      if (saved) { applyFeed(saved.match.recentBalls, true); applyMatch(saved.match, saved.savedAt, false); }
      void connect();
    });
    return () => {
      active = false; abort.abort(); disposeSocket(); window.clearTimeout(retryTimer);
      window.removeEventListener("online", retry); window.removeEventListener("offline", offline);
    };
  }, [matchId, acceptMessage]);

  async function older() {
    if (loadingOlder || !feedRef.current.length) return;
    setLoadingOlder(true); setOlderError("");
    const first = feedRef.current[0].seq;
    try {
      const { balls } = await request(`/api/matches/${encodeURIComponent(matchId)}/balls?since=${Math.max(0, first - 101)}`, BallsResponseSchema);
      if (activeId.current !== matchId) return;
      feedRef.current = mergeBalls(feedRef.current, balls.filter((ball) => ball.seq < first));
      setFeed(feedRef.current);
    } catch (failure) {
      setOlderError(failure instanceof Error ? failure.message : "Cannot load older deliveries.");
    } finally { setLoadingOlder(false); }
  }

  return { match, feed, messages, leaders, summaries, connection, error, updatedAt,
    announcement, wicket, syncRevision, boardRevision, retry: () => retryRef.current(),
    refreshSide: () => refreshRef.current(), acceptMessage, older, loadingOlder, olderError };
}
