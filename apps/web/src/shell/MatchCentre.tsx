import {
  Activity, ChevronRight, CircleUserRound, LogOut, MessageCircle, Monitor, Moon, Radio, Sparkles, Sun,
  TrendingUp, Volume2, VolumeX, Zap,
} from "lucide-react";
import { useEffect, useState, type KeyboardEvent } from "react";
import { SimulateResponseSchema } from "@krikbuzz/contracts";
import { useMatch } from "../data/matchStore.js";
import { useSession } from "../data/session.js";
import { nextThemeMode, useTheme, type ThemeMode } from "../data/theme.js";
import { ApiError, errorText, request } from "../data/http.js";
import { AuthDrawer } from "./AuthDrawer.js";
import { Feed, ScoreHeader, StatusBadge } from "../features/score.js";
import { PredictionPanel } from "../features/predict.js";
import { ChatPanel } from "../features/chat.js";
import { AskPanel } from "../features/ask.js";
import { PushButton, removePush } from "../features/push.js";

type Tab = "live" | "predict" | "chat" | "ask";
const tabs = [
  { id: "live", title: "Live feed", icon: Activity },
  { id: "predict", title: "Predict", icon: TrendingUp },
  { id: "chat", title: "Fan chat", icon: MessageCircle },
  { id: "ask", title: "Ask AI", icon: Sparkles },
] as const;

const themeLabels: Record<ThemeMode, string> = {
  system: "System",
  light: "Light",
  dark: "Dark",
};

function useWide() {
  const [wide, setWide] = useState(() => matchMedia("(min-width: 900px)").matches);
  useEffect(() => {
    const query = matchMedia("(min-width: 900px)");
    const update = () => setWide(query.matches);
    query.addEventListener("change", update);
    return () => query.removeEventListener("change", update);
  }, []);
  return wide;
}

function useShortViewport() {
  const [short, setShort] = useState(() => {
    const vh = window.visualViewport?.height ?? window.innerHeight;
    return vh <= 540;
  });
  useEffect(() => {
    const update = () => {
      const vh = window.visualViewport?.height ?? window.innerHeight;
      setShort(vh <= 540);
    };
    update();
    window.addEventListener("resize", update);
    window.visualViewport?.addEventListener("resize", update);
    return () => {
      window.removeEventListener("resize", update);
      window.visualViewport?.removeEventListener("resize", update);
    };
  }, []);
  return short;
}

function TabBar({
  tab,
  select,
  wide,
  chatUnread,
}: {
  tab: Tab;
  select: (tab: Tab) => void;
  wide: boolean;
  chatUnread: number;
}) {
  const shown = wide ? tabs.slice(1) : tabs;
  function keyDown(event: KeyboardEvent<HTMLButtonElement>, index: number) {
    const next = event.key === "ArrowRight" ? (index + 1) % shown.length :
      event.key === "ArrowLeft" ? (index + shown.length - 1) % shown.length :
        event.key === "Home" ? 0 : event.key === "End" ? shown.length - 1 : -1;
    if (next >= 0) {
      event.preventDefault();
      select(shown[next].id);
      document.getElementById(`tab-${shown[next].id}`)?.focus();
    }
  }
  return (
    <nav className="tabbar" aria-label="Match views" role="tablist">
      {shown.map(({ id, title, icon: Icon }, index) => (
        <button
          type="button"
          key={id}
          id={`tab-${id}`}
          role="tab"
          aria-selected={tab === id}
          aria-controls={`panel-${id}`}
          tabIndex={tab === id ? 0 : -1}
          onKeyDown={(event) => keyDown(event, index)}
          onClick={() => select(id)}
        >
          <Icon size={18} aria-hidden="true" />
          <span>{title}</span>
          {id === "chat" && chatUnread > 0 && tab !== "chat" && (
            <span className="tab-unread" aria-hidden="true">{chatUnread > 9 ? "9+" : chatUnread}</span>
          )}
        </button>
      ))}
    </nav>
  );
}

export function MatchCentre() {
  const params = new URLSearchParams(location.search);
  const matchId = params.get("match") || "demo";
  const initialTab = params.get("tab");
  const [tab, setTab] = useState<Tab>(tabs.some((item) => item.id === initialTab) ? initialTab as Tab : "live");
  const wide = useWide();
  const shortViewport = useShortViewport();
  const activeTab = wide && tab === "live" ? "predict" : tab;
  const store = useMatch(matchId);
  const { session, update } = useSession();
  const { mode: themeMode, cycleTheme } = useTheme();
  const [auth, setAuth] = useState(false);
  const [quiet, setQuiet] = useState(false);
  const [adminBusy, setAdminBusy] = useState(false);
  const [adminError, setAdminError] = useState("");
  const [chatUnread, setChatUnread] = useState(0);
  const writable = store.connection === "live";

  useEffect(() => {
    setAdminError("");
  }, [session?.token]);

  function select(next: Tab) {
    setTab(next);
    const url = new URL(location.href);
    url.searchParams.set("tab", next);
    history.replaceState(null, "", url);
  }

  async function logout() {
    if (session) {
      try { await removePush(matchId, session.token); } catch { /* session is still cleared */ }
    }
    update(null);
  }

  async function simulate() {
    if (!session || session.user.role !== "admin" || adminBusy) return;
    setAdminBusy(true);
    setAdminError("");
    try {
      await request(`/api/matches/${encodeURIComponent(matchId)}/simulate`, SimulateResponseSchema, {
        token: session.token,
        method: "POST",
        body: {},
      });
    } catch (failure) {
      if (failure instanceof ApiError && failure.status === 403) {
        update({ ...session, user: { ...session.user, role: "fan" } });
        setAdminError("Admin privileges are no longer active for this account.");
      } else {
        setAdminError(errorText(failure));
      }
    } finally {
      setAdminBusy(false);
    }
  }

  const nextTheme = nextThemeMode(themeMode);
  const ThemeIcon = themeMode === "dark" ? Moon : themeMode === "light" ? Sun : Monitor;

  return (
    <>
      <a href="#main-content" className="skip-link">Skip to match content</a>
      <header className="topbar">
        <div className="width-limit topbar-inner">
          <a href="/" className="brand">
            <span className="brand-symbol" aria-hidden="true"><Zap size={21} fill="currentColor" /></span>
            <span>Krikbuzz<span className="brand-live">Live</span></span>
          </a>
          <span className="topbar-context"><Radio size={15} aria-hidden="true" /> Match centre</span>
          <div className="header-actions">
            <button
              type="button"
              className="icon-button theme-button"
              onClick={cycleTheme}
              aria-label={`Theme: ${themeLabels[themeMode]}. Switch to ${themeLabels[nextTheme]}`}
              title={`Theme: ${themeLabels[themeMode]} (click for ${themeLabels[nextTheme]})`}
            >
              <ThemeIcon size={19} aria-hidden="true" />
            </button>
            <button
              type="button"
              className="icon-button quiet"
              aria-label={quiet ? "Enable announcements" : "Mute announcements"}
              title={quiet ? "Enable announcements" : "Mute announcements"}
              onClick={() => setQuiet((value) => !value)}
            >
              {quiet ? <VolumeX size={20} aria-hidden="true" /> : <Volume2 size={20} aria-hidden="true" />}
            </button>
            {session ? (
              <div className="account">
                <CircleUserRound size={21} aria-hidden="true" />
                <span>{session.user.name}</span>
                <button type="button" className="icon-button" onClick={() => void logout()} aria-label="Log out">
                  <LogOut size={19} aria-hidden="true" />
                </button>
              </div>
            ) : (
              <button type="button" className="login-button" onClick={() => setAuth(true)}>
                <CircleUserRound size={18} aria-hidden="true" /> Log in <ChevronRight size={15} aria-hidden="true" />
              </button>
            )}
          </div>
        </div>
      </header>
      <main className="width-limit match-layout" id="main-content" tabIndex={-1} data-short-viewport={shortViewport ? "true" : undefined}>
        <div className="match-title">
          <div className="title-context">
            <Radio size={15} aria-hidden="true" />
            <span>Live cricket</span>
            <span className="breadcrumb">/</span>
            <span>T20 international</span>
          </div>
          <h1>{store.match?.title ?? "Match centre"}</h1>
        </div>
        {store.match ? (
          <>
            <ScoreHeader
              match={store.match}
              balls={store.feed}
              scorecards={store.scorecards}
              scorecardStates={store.scorecardStates}
              onLoadScorecard={store.loadScorecard}
              onRetryScorecard={store.retryScorecard}
              connection={store.connection}
              updatedAt={store.updatedAt}
            />
            {!writable && (
              <div className="connection-banner" role="status">
                <StatusBadge connection={store.connection} />
                <span>{store.error || "Showing the latest committed score."}</span>
                <button type="button" className="outline-button" onClick={store.retry}>Retry</button>
              </div>
            )}
            {session?.user.role === "admin" && (
              <div className="admin-strip">
                <span>Administrator controls</span>
                <button type="button" disabled={adminBusy || !writable} className="outline-button" onClick={() => void simulate()}>
                  {adminBusy ? "Simulating…" : "Simulate next ball"}
                </button>
                {adminError && <span role="alert">{adminError}</span>}
              </div>
            )}
            {session?.user.role !== "admin" && adminError && (
              <p className="inline-error admin-revoked" role="alert">{adminError}</p>
            )}
            <div className="match-toolbar">
              <span><span className="tag-dot" aria-hidden="true" /> Updates automatically every few seconds</span>
              <PushButton session={session} matchId={matchId} onAuth={() => setAuth(true)} />
            </div>
            <div className="workspace-grid">
              {!wide && <TabBar tab={activeTab} select={select} wide={false} chatUnread={chatUnread} />}
              <div
                id="panel-live"
                className="left-column"
                role={wide ? undefined : "tabpanel"}
                aria-labelledby={wide ? "feed-heading" : "tab-live"}
                hidden={!wide && activeTab !== "live"}
              >
                <Feed
                  balls={store.feed}
                  summaries={store.summaries}
                  summariesState={store.summariesState}
                  onRetrySummaries={store.retrySummaries}
                  onLoadPreviousSummaries={store.loadPreviousSummaries}
                  match={store.match}
                  loadingOlder={store.loadingOlder}
                  older={store.older}
                  olderError={store.olderError}
                  hasMoreOlder={store.hasMoreOlder}
                />
              </div>
              <aside className="panel interaction-panel" aria-label="Match interactions" hidden={!wide && activeTab === "live"}>
                {wide && <TabBar tab={activeTab} select={select} wide chatUnread={chatUnread} />}
                <div id="panel-predict" role="tabpanel" aria-labelledby="tab-predict" hidden={activeTab !== "predict"}>
                  <PredictionPanel
                    match={store.match}
                    balls={store.feed}
                    leaders={store.leaders}
                    leadersState={store.leadersState}
                    onRetryLeaders={store.retryLeaders}
                    session={session}
                    writable={writable}
                    revision={store.syncRevision + store.boardRevision}
                    onAuth={() => setAuth(true)}
                    refresh={store.refreshSide}
                  />
                </div>
                <div id="panel-chat" role="tabpanel" aria-labelledby="tab-chat" hidden={activeTab !== "chat"}>
                  <ChatPanel
                    matchId={matchId}
                    messages={store.messages}
                    messagesState={store.messagesState}
                    onRetryMessages={store.retryMessages}
                    writable={writable}
                    visible={activeTab === "chat"}
                    session={session}
                    onAuth={() => setAuth(true)}
                    acceptMessage={store.acceptMessage}
                    onUnreadChange={setChatUnread}
                  />
                </div>
                <div id="panel-ask" role="tabpanel" aria-labelledby="tab-ask" hidden={activeTab !== "ask"}>
                  <AskPanel
                    matchId={matchId}
                    match={store.match}
                    online={writable}
                    visible={activeTab === "ask" && !auth}
                  />
                </div>
              </aside>
            </div>
          </>
        ) : (
          <section className="panel loading-panel">
            <StatusBadge connection={store.connection} />
            {store.connection === "loading" && !store.error ? (
              <>
                <div className="skeleton skeleton-heading" />
                <div className="skeleton" />
                <p>Fetching the live scoreboard…</p>
              </>
            ) : (
              <>
                <h2>{store.connection === "offline" ? "No saved score yet" : "Unable to open the match"}</h2>
                <p>{store.error || "Reconnect to receive the first scoreboard."}</p>
                <button type="button" className="primary-button" onClick={store.retry}>Try again</button>
                {matchId !== "demo" && <a className="outline-button" href="/?match=demo">Back to demo</a>}
              </>
            )}
          </section>
        )}
        <footer className="footer">
          <span>Krikbuzz Live</span>
          <span>Simulated match · Real-time cricket experience</span>
        </footer>
      </main>
      {!quiet && (
        <>
          <div className="sr-only" aria-live="polite">{store.announcement}</div>
          <div className="sr-only" aria-live="assertive">{store.wicket}</div>
        </>
      )}
      {auth && <AuthDrawer onClose={() => setAuth(false)} onSuccess={update} />}
    </>
  );
}
