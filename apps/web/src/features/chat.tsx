import { MessageCircle, Send } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { ChatResponseSchema, type AuthResponse, type Message } from "@krikbuzz/contracts";
import { ApiError, errorText, request } from "../data/http.js";

export function ChatPanel({ matchId, messages, session, writable, onAuth, acceptMessage }: {
  matchId: string; messages: Message[]; session: AuthResponse | null; writable: boolean;
  onAuth: () => void; acceptMessage: (message: Message) => void;
}) {
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [deadline, setDeadline] = useState(0);
  const [remaining, setRemaining] = useState(0);
  const scroller = useRef<HTMLDivElement>(null);
  const pinned = useRef(true);
  const [showJump, setShowJump] = useState(false);
  useEffect(() => {
    if (pinned.current && scroller.current) scroller.current.scrollTop = scroller.current.scrollHeight;
    else if (messages.length) setShowJump(true);
  }, [messages]);
  useEffect(() => {
    const update = () => setRemaining(Math.max(0, Math.ceil((deadline - performance.now()) / 1000)));
    update();
    if (!deadline) return;
    const timer = window.setInterval(update, 200);
    return () => clearInterval(timer);
  }, [deadline]);
  function jump() {
    if (scroller.current) scroller.current.scrollTop = scroller.current.scrollHeight;
    pinned.current = true; setShowJump(false);
  }
  async function send() {
    if (!session) { onAuth(); return; }
    if (!text.trim() || Array.from(text.trim()).length > 300 || busy || remaining || !writable) return;
    setBusy(true); setError("");
    try {
      const { message } = await request(`/api/matches/${encodeURIComponent(matchId)}/chat`, ChatResponseSchema,
        { method: "POST", token: session.token, body: { text: text.trim() } });
      acceptMessage(message); setText(""); jump();
    } catch (failure) {
      if (failure instanceof ApiError && failure.status === 429) setDeadline(performance.now() + 1000 * (failure.retryAfter ?? 10));
      setError(failure instanceof ApiError && failure.reason ? `${failure.message}. ${failure.reason}` : errorText(failure));
    } finally { setBusy(false); }
  }
  return <div className="interaction-body chat-body">
    <div className="section-heading"><div className="feature-icon"><MessageCircle size={20} /></div><div><h2>Fan conversation</h2><p>Talk cricket with the crowd.</p></div></div>
    <div ref={scroller} className="chat-stream" onScroll={() => {
      const element = scroller.current;
      if (element) pinned.current = element.scrollHeight - element.scrollTop - element.clientHeight < 35;
      if (pinned.current) setShowJump(false);
    }}>
      {!messages.length && <div className="empty-state"><MessageCircle size={28} /><h3>Start the conversation</h3><p>Be the first to comment on this match.</p></div>}
      {messages.map((message) => <article className="chat-message" key={message.id}>
        <span className="avatar" aria-hidden="true">{message.userName.slice(0, 2).toUpperCase()}</span>
        <div><div className="chat-meta"><b>{message.userName}</b><time dateTime={message.createdAt}>{new Date(message.createdAt).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}</time></div><p>{message.text}</p></div>
      </article>)}
    </div>
    {showJump && <button className="outline-button" onClick={jump}>Jump to latest</button>}
    <form className="composer" onSubmit={(event) => { event.preventDefault(); void send(); }}>
      <label htmlFor="fan-message">Your message</label>
      <textarea id="fan-message" placeholder="What did you think of that over?" value={text} maxLength={600} onChange={(event) => setText(event.target.value)}
        onKeyDown={(event) => { if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) { event.preventDefault(); void send(); } }} />
      <div className="composer-bottom"><small>{Array.from(text.trim()).length}/300 · Keep it respectful</small>
        <button className="primary-button" disabled={busy || !!remaining || !writable || !text.trim() || Array.from(text.trim()).length > 300}>{busy ? "Sending…" : remaining ? `Wait ${remaining}s` : session ? "Send" : "Sign in"} <Send size={15} /></button></div>
      {error && <p className="inline-error" role="alert">{error}</p>}
      {!writable && <p className="availability">Chat will resume when connected.</p>}
    </form>
  </div>;
}
