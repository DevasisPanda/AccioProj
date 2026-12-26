import { MessageCircle, RefreshCw, Send } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { ChatResponseSchema, type AuthResponse, type Message } from "@krikbuzz/contracts";
import { ApiError, errorText, request } from "../data/http.js";
import type { PanelState } from "../data/matchStore.js";

function avatarTone(name: string): number {
  let hash = 0;
  for (let i = 0; i < name.length; i++) hash = (hash * 31 + name.charCodeAt(i)) >>> 0;
  return hash % 5;
}

function userInitials(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (parts.length >= 2) return `${parts[0]![0]}${parts[1]![0]}`.toUpperCase();
  return name.slice(0, 2).toUpperCase();
}

export function ChatPanel({
  matchId,
  messages,
  messagesState,
  onRetryMessages,
  session,
  writable,
  visible,
  onAuth,
  acceptMessage,
  onUnreadChange,
}: {
  matchId: string;
  messages: Message[];
  messagesState?: PanelState;
  onRetryMessages?: () => void;
  session: AuthResponse | null;
  writable: boolean;
  visible: boolean;
  onAuth: () => void;
  acceptMessage: (message: Message) => void;
  onUnreadChange?: (count: number) => void;
}) {
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [deadline, setDeadline] = useState(0);
  const [remaining, setRemaining] = useState(0);
  const [unreadCount, setUnreadCount] = useState(0);

  const scroller = useRef<HTMLDivElement>(null);
  const pinned = useRef(true);
  const didInitialScrollRef = useRef(false);
  const seenIdsRef = useRef<Set<string>>(new Set());
  const wasVisibleRef = useRef(false);
  const sessionRevRef = useRef(0);
  const postAbortRef = useRef<AbortController | null>(null);
  const prevMatchIdRef = useRef(matchId);

  // BUG-10: Clear draft, error, countdown, busy and abort pending POST on logout, account switch, expiry, or match change.
  useEffect(() => {
    sessionRevRef.current += 1;
    postAbortRef.current?.abort();
    postAbortRef.current = null;
    setText("");
    setError("");
    setDeadline(0);
    setRemaining(0);
    setBusy(false);
    if (prevMatchIdRef.current !== matchId) {
      prevMatchIdRef.current = matchId;
      seenIdsRef.current = new Set();
      didInitialScrollRef.current = false;
      pinned.current = true;
      setUnreadCount(0);
    }
  }, [session?.token, matchId]);

  useEffect(() => () => {
    sessionRevRef.current += 1;
    postAbortRef.current?.abort();
  }, []);

  useEffect(() => {
    onUnreadChange?.(visible ? 0 : unreadCount);
  }, [unreadCount, visible, onUnreadChange]);

  // BUG-11: Scroll to bottom after layout when panel becomes visible (if pinned), else track unread count.
  useEffect(() => {
    const justOpened = visible && !wasVisibleRef.current;
    wasVisibleRef.current = visible;

    const newIds = messages.filter((m) => !seenIdsRef.current.has(m.id));
    for (const m of newIds) seenIdsRef.current.add(m.id);

    if (justOpened) {
      if (pinned.current || !didInitialScrollRef.current) {
        const frame = requestAnimationFrame(() => {
          if (scroller.current) {
            scroller.current.scrollTop = scroller.current.scrollHeight;
          }
          didInitialScrollRef.current = true;
          pinned.current = true;
          setUnreadCount(0);
        });
        return () => cancelAnimationFrame(frame);
      }
      return;
    }

    if (visible && pinned.current) {
      const frame = requestAnimationFrame(() => {
        if (scroller.current) {
          scroller.current.scrollTop = scroller.current.scrollHeight;
        }
        if (messages.length > 0) didInitialScrollRef.current = true;
        setUnreadCount(0);
      });
      return () => cancelAnimationFrame(frame);
    }

    if (didInitialScrollRef.current && newIds.length > 0) {
      setUnreadCount((count) => count + newIds.length);
    }
  }, [messages, visible]);

  useEffect(() => {
    const update = () => setRemaining(Math.max(0, Math.ceil((deadline - performance.now()) / 1000)));
    update();
    if (!deadline) return;
    const timer = window.setInterval(update, 200);
    return () => clearInterval(timer);
  }, [deadline]);

  function jump() {
    if (scroller.current) scroller.current.scrollTop = scroller.current.scrollHeight;
    pinned.current = true;
    setUnreadCount(0);
  }

  async function send() {
    if (!session) { onAuth(); return; }
    const rawSubmitted = text;
    const submitted = rawSubmitted.trim();
    if (!submitted || Array.from(submitted).length > 300 || busy || remaining || !writable) return;
    const rev = sessionRevRef.current;
    postAbortRef.current?.abort();
    const controller = new AbortController();
    postAbortRef.current = controller;
    setBusy(true);
    setError("");
    try {
      const { message } = await request(`/api/matches/${encodeURIComponent(matchId)}/chat`, ChatResponseSchema, {
        method: "POST",
        token: session.token,
        body: { text: submitted },
        signal: controller.signal,
      });
      if (controller.signal.aborted || rev !== sessionRevRef.current) return;
      seenIdsRef.current.add(message.id);
      acceptMessage(message);
      // BUG-10: Never clear text if the user kept typing while the request was in flight.
      setText((draft) => (draft.trim() === submitted || draft === rawSubmitted ? "" : draft));
      requestAnimationFrame(jump);
    } catch (failure) {
      if (controller.signal.aborted || rev !== sessionRevRef.current) return;
      if (failure instanceof ApiError && failure.status === 429) {
        setDeadline(performance.now() + 1000 * (failure.retryAfter ?? 10));
        setError(failure.reason ? `${failure.message}. ${failure.reason}` : `Please wait before sending again. Your draft is saved.`);
      } else if (failure instanceof ApiError && failure.status === 422) {
        setError(failure.reason ? `${failure.message}. ${failure.reason}` : failure.message);
      } else if (failure instanceof ApiError && failure.status === 503) {
        setError(`${failure.message} Your draft is saved — please retry.`);
      } else {
        setError(errorText(failure));
      }
    } finally {
      if (rev === sessionRevRef.current && postAbortRef.current === controller) {
        postAbortRef.current = null;
        setBusy(false);
      }
    }
  }

  const charCount = Array.from(text.trim()).length;
  const overLimit = charCount > 300;
  const showJump = (!pinned.current && messages.length > 0) || unreadCount > 0;

  return (
    <div className="interaction-body chat-body">
      <div className="section-heading">
        <div className="feature-icon"><MessageCircle size={20} aria-hidden="true" /></div>
        <div>
          <h2>Fan conversation</h2>
          <p>Talk cricket with the crowd.</p>
        </div>
      </div>

      {messagesState?.status === "stale" && messages.length > 0 && (
        <div className="panel-alert" role="status">
          <span>Chat history may be out of date.</span>
          {onRetryMessages && (
            <button type="button" className="outline-button" onClick={onRetryMessages}>
              <RefreshCw size={13} aria-hidden="true" /> Retry
            </button>
          )}
        </div>
      )}

      <div
        ref={scroller}
        className="chat-stream"
        onScroll={() => {
          const element = scroller.current;
          if (!element) return;
          const nearBottom = element.scrollHeight - element.scrollTop - element.clientHeight < 35;
          pinned.current = nearBottom;
          if (nearBottom) setUnreadCount(0);
        }}
      >
        {messagesState?.status === "error" && !messages.length ? (
          <div className="panel-error-box" role="alert">
            <p>{messagesState.error || "Could not load chat messages."}</p>
            {onRetryMessages && (
              <button type="button" className="outline-button" onClick={onRetryMessages}>
                <RefreshCw size={14} aria-hidden="true" /> Retry
              </button>
            )}
          </div>
        ) : messagesState?.status === "loading" && !messages.length ? (
          <p className="empty-inline">Loading messages…</p>
        ) : !messages.length ? (
          <div className="empty-state">
            <MessageCircle size={28} aria-hidden="true" />
            <h3>Start the conversation</h3>
            <p>Be the first to comment on this match.</p>
          </div>
        ) : (
          messages.map((message) => (
            <article className="chat-message" key={message.id}>
              <span className={`avatar avatar--tone-${avatarTone(message.userName)}`} aria-hidden="true">
                {userInitials(message.userName)}
              </span>
              <div>
                <div className="chat-meta">
                  <b>{message.userName}</b>
                  <time dateTime={message.createdAt}>
                    {new Date(message.createdAt).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}
                  </time>
                </div>
                <p>{message.text}</p>
              </div>
            </article>
          ))
        )}
      </div>

      {showJump && (
        <button type="button" className="outline-button jump-chat-button" onClick={jump}>
          {unreadCount > 0 ? `Jump to latest (${unreadCount} new)` : "Jump to latest"}
        </button>
      )}

      <form className="composer" onSubmit={(event) => { event.preventDefault(); void send(); }}>
        <label htmlFor="fan-message">Your message</label>
        <textarea
          id="fan-message"
          placeholder="What did you think of that over?"
          value={text}
          maxLength={600}
          onChange={(event) => setText(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) {
              event.preventDefault();
              void send();
            }
          }}
        />
        <div className="composer-bottom">
          <small className={overLimit ? "counter-over" : charCount > 260 ? "counter-warn" : undefined}>
            {charCount}/300 · Keep it respectful
          </small>
          <button
            type="submit"
            className="primary-button"
            disabled={busy || !!remaining || !writable || !text.trim() || overLimit}
          >
            {busy ? "Sending…" : remaining ? `Wait ${remaining}s` : session ? "Send" : "Sign in"} <Send size={15} aria-hidden="true" />
          </button>
        </div>
        {error && <p className="inline-error" role="alert">{error}</p>}
        {!writable && <p className="availability">Chat will resume when connected.</p>}
      </form>
    </div>
  );
}
