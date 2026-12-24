import { Activity, ChevronRight, CircleUserRound, LogOut, MessageCircle, Radio, Sparkles, TrendingUp, Volume2, VolumeX, Zap } from "lucide-react";
import { useEffect, useState, type KeyboardEvent } from "react";
import { SimulateResponseSchema } from "@krikbuzz/contracts";
import { useMatch } from "../data/matchStore.js";
import { useSession } from "../data/session.js";
import { errorText, request } from "../data/http.js";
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

function TabBar({ tab, select, wide }: { tab: Tab; select: (tab: Tab) => void; wide: boolean }) {
  const shown = wide ? tabs.slice(1) : tabs;
  function keyDown(event: KeyboardEvent<HTMLButtonElement>, index: number) {
    const next = event.key === "ArrowRight" ? (index + 1) % shown.length :
      event.key === "ArrowLeft" ? (index + shown.length - 1) % shown.length :
        event.key === "Home" ? 0 : event.key === "End" ? shown.length - 1 : -1;
    if (next >= 0) {
      event.preventDefault(); select(shown[next].id);
      document.getElementById(`tab-${shown[next].id}`)?.focus();
    }
  }
  return <nav className="tabbar" aria-label="Match views" role="tablist">
    {shown.map(({ id, title, icon: Icon }, index) => <button type="button" key={id} id={`tab-${id}`} role="tab"
      aria-selected={tab === id} aria-controls={`panel-${id}`} tabIndex={tab === id ? 0 : -1}
      onKeyDown={(event) => keyDown(event, index)} onClick={() => select(id)}><Icon size={18} aria-hidden="true" />{title}</button>)}
  </nav>;
}

export function MatchCentre() {
  const params = new URLSearchParams(location.search);
  const matchId = params.get("match") || "demo";
  const initialTab = params.get("tab");
  const [tab, setTab] = useState<Tab>(tabs.some((item) => item.id === initialTab) ? initialTab as Tab : "live");
  const wide = useWide();
  const activeTab = wide && tab === "live" ? "predict" : tab;
  const store = useMatch(matchId);
  const { session, update } = useSession();
  const [auth, setAuth] = useState(false);
  const [quiet, setQuiet] = useState(false);
  const [adminBusy, setAdminBusy] = useState(false);
  const [adminError, setAdminError] = useState("");
  const writable = store.connection === "live";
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
    setAdminBusy(true); setAdminError("");
    try { await request(`/api/matches/${encodeURIComponent(matchId)}/simulate`, SimulateResponseSchema, { token: session.token, method: "POST", body: {} }); }
    catch (failure) { setAdminError(errorText(failure)); }
    finally { setAdminBusy(false); }
  }
  return <>
    <a href="#main-content" className="skip-link">Skip to match content</a>
    <header className="topbar">
      <div className="width-limit topbar-inner">
        <a href="/" className="brand"><span className="brand-symbol" aria-hidden="true"><Zap size={21} fill="currentColor" /></span><span>Krikbuzz<span className="brand-live">Live</span></span></a>
        <span className="topbar-context"><Radio size={16} /> MATCH CENTRE</span>
        <div className="header-actions">
          <button className="icon-button quiet" aria-label={quiet ? "Enable announcements" : "Mute announcements"} title={quiet ? "Enable announcements" : "Mute announcements"} onClick={() => setQuiet((value) => !value)}>{quiet ? <VolumeX size={20} /> : <Volume2 size={20} />}</button>
          {session ? <div className="account"><CircleUserRound size={21} /><span>{session.user.name}</span><button className="icon-button" onClick={() => void logout()} aria-label="Log out"><LogOut size={19} /></button></div> :
            <button className="login-button" onClick={() => setAuth(true)}><CircleUserRound size={18} /> Log in <ChevronRight size={15} /></button>}
        </div>
      </div>
    </header>
    <main className="width-limit match-layout" id="main-content">
      <div className="match-title"><div className="title-context"><Radio size={15} /><span>Live cricket</span><span className="breadcrumb">/</span><span>T20 international</span></div>
        <h1>{store.match?.title ?? "Match centre"}</h1></div>
      {store.match ? <>
        <ScoreHeader match={store.match} connection={store.connection} updatedAt={store.updatedAt} />
        {!writable && <div className="connection-banner" role="status">
          <StatusBadge connection={store.connection} /><span>{store.error || "Showing the latest committed score."}</span>
          <button className="outline-button" onClick={store.retry}>Retry</button>
        </div>}
        {session?.user.role === "admin" && <div className="admin-strip"><span>Administrator controls</span>
          <button disabled={adminBusy || !writable} className="outline-button" onClick={() => void simulate()}>{adminBusy ? "Simulating…" : "Simulate next ball"}</button>{adminError && <span role="alert">{adminError}</span>}</div>}
        <div className="match-toolbar"><span><span className="tag-dot" /> Updates automatically every few seconds</span>
          <PushButton session={session} matchId={matchId} onAuth={() => setAuth(true)} /></div>
        <div className="workspace-grid">
          {!wide && <TabBar tab={activeTab} select={select} wide={false} />}
          <div id="panel-live" className="left-column" role={wide ? undefined : "tabpanel"} aria-labelledby={wide ? "feed-heading" : "tab-live"} hidden={!wide && activeTab !== "live"}>
            <Feed balls={store.feed} summaries={store.summaries} match={store.match} loadingOlder={store.loadingOlder} older={store.older} olderError={store.olderError} />
          </div>
          <aside className="panel interaction-panel" aria-label="Match interactions" hidden={!wide && activeTab === "live"}>
            {wide && <TabBar tab={activeTab} select={select} wide />}
            <div id="panel-predict" role="tabpanel" aria-labelledby="tab-predict" hidden={activeTab !== "predict"}>
              <PredictionPanel match={store.match} leaders={store.leaders} session={session} writable={writable}
                revision={store.syncRevision + store.boardRevision} onAuth={() => setAuth(true)} refresh={store.refreshSide} />
            </div>
            <div id="panel-chat" role="tabpanel" aria-labelledby="tab-chat" hidden={activeTab !== "chat"}>
              <ChatPanel matchId={matchId} messages={store.messages} writable={writable} session={session} onAuth={() => setAuth(true)} acceptMessage={store.acceptMessage} />
            </div>
            <div id="panel-ask" role="tabpanel" aria-labelledby="tab-ask" hidden={activeTab !== "ask"}>
              <AskPanel matchId={matchId} online={writable} visible={activeTab === "ask" && !auth} />
            </div>
          </aside>
        </div>
      </> : <section className="panel loading-panel">
        <StatusBadge connection={store.connection} />
        {store.connection === "loading" && !store.error ? <><div className="skeleton skeleton-heading" /><div className="skeleton" /><p>Fetching the live scoreboard…</p></> :
          <><h2>{store.connection === "offline" ? "No saved score yet" : "Unable to open the match"}</h2><p>{store.error || "Reconnect to receive the first scoreboard."}</p>
            <button className="primary-button" onClick={store.retry}>Try again</button>{matchId !== "demo" && <a className="outline-button" href="/?match=demo">Back to demo</a>}</>}
      </section>}
      <footer className="footer"><span>Krikbuzz Live</span><span>Simulated match · Real-time cricket experience</span></footer>
    </main>
    {!quiet && <><div className="sr-only" aria-live="polite">{store.announcement}</div><div className="sr-only" aria-live="assertive">{store.wicket}</div></>}
    {auth && <AuthDrawer onClose={() => setAuth(false)} onSuccess={update} />}
  </>;
}
