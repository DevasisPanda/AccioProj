import { ArrowUpRight, Mic, MicOff, Send, Sparkles, Volume2, VolumeX } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { AiStatusResponseSchema, AskResponseSchema, type AiStatusResponse, type Match } from "@krikbuzz/contracts";
import { getMatchResult } from "@krikbuzz/cricket";
import { errorText, request } from "../data/http.js";

interface RecognitionResult {
  results: ArrayLike<ArrayLike<{ transcript: string }>>;
}
interface Recognition {
  lang: string;
  interimResults: boolean;
  continuous: boolean;
  onresult: ((event: RecognitionResult) => void) | null;
  onerror: (() => void) | null;
  onend: (() => void) | null;
  start(): void;
  abort(): void;
}
type VoiceWindow = Window & {
  SpeechRecognition?: new () => Recognition;
  webkitSpeechRecognition?: new () => Recognition;
};

type VoiceLang = "en-IN" | "hi-IN";

export function AskPanel({
  matchId,
  match,
  online,
  visible,
}: {
  matchId: string;
  match?: Match;
  online: boolean;
  visible: boolean;
}) {
  const [question, setQuestion] = useState("");
  const [history, setHistory] = useState<{ question: string; answer: string }[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [listening, setListening] = useState(false);
  const [reading, setReading] = useState<number | null>(null);
  const [voiceLang, setVoiceLang] = useState<VoiceLang>("en-IN");
  const [aiStatus, setAiStatus] = useState<AiStatusResponse>({
    mode: "degraded",
    status: "limited",
    label: "Limited AI",
  });

  const speech = useRef<Recognition | null>(null);
  const currentUtterance = useRef<SpeechSynthesisUtterance | null>(null);
  const input = useRef<HTMLInputElement>(null);
  const abort = useRef<AbortController | null>(null);
  const voice = (window as VoiceWindow).SpeechRecognition ?? (window as VoiceWindow).webkitSpeechRecognition;
  const canRead = !!window.speechSynthesis && typeof window.SpeechSynthesisUtterance === "function";

  const suggestions = useMemo(() => {
    if (!match) {
      return ["Who is the top scorer?", "Who is the best bowler so far?", "How many extras have there been?"];
    }
    const result = getMatchResult(match.scoreboard, match.oversLimit);
    if (result.status === "chasing_win" || result.status === "defending_win" || result.status === "tie") {
      return ["What was the match result?", "Who is the top scorer?", "Who is the best bowler so far?"];
    }
    if (match.scoreboard.target !== null && result.status === "in_progress") {
      return ["What is the target and required rate?", "How many balls remain?", "Who is the top scorer?"];
    }
    return ["Who is the top scorer?", "Who is the best bowler so far?", "How many extras have there been?"];
  }, [match]);

  useEffect(() => {
    const controller = new AbortController();
    void request("/api/ai/status", AiStatusResponseSchema, { signal: controller.signal })
      .then((status) => {
        if (!controller.signal.aborted) setAiStatus(status);
      })
      .catch(() => {
        if (!controller.signal.aborted) {
          setAiStatus({ mode: "degraded", status: "limited", label: "Limited AI" });
        }
      });
    return () => controller.abort();
  }, [online]);

  function stopReading() {
    if (currentUtterance.current) {
      currentUtterance.current = null;
      window.speechSynthesis?.cancel();
    }
    setReading(null);
  }

  function stopListening() {
    const active = speech.current;
    speech.current = null;
    active?.abort();
    setListening(false);
  }

  useEffect(() => {
    if (!visible) { stopListening(); stopReading(); }
    function whenHidden() {
      if (document.hidden) { stopListening(); stopReading(); }
    }
    document.addEventListener("visibilitychange", whenHidden);
    return () => document.removeEventListener("visibilitychange", whenHidden);
  }, [visible]);

  useEffect(() => () => {
    const active = speech.current;
    speech.current = null;
    active?.abort();
    abort.current?.abort();
    if (currentUtterance.current) {
      currentUtterance.current = null;
      window.speechSynthesis?.cancel();
    }
  }, []);

  function dictate() {
    if (listening) { stopListening(); return; }
    if (!voice || busy) return;
    stopReading();
    try {
      const recognition = new voice();
      recognition.lang = voiceLang;
      recognition.interimResults = false;
      recognition.continuous = false;
      recognition.onresult = (event) => {
        if (speech.current !== recognition) return;
        const result = event.results[0]?.[0]?.transcript?.trim();
        if (result) setQuestion(result);
        else setError("No speech detected. Try again or type your question.");
        input.current?.focus();
      };
      recognition.onerror = () => {
        if (speech.current !== recognition) return;
        speech.current = null;
        setError("Voice input is unavailable. You can still type your question.");
        setListening(false);
      };
      recognition.onend = () => {
        if (speech.current !== recognition) return;
        speech.current = null;
        setListening(false);
      };
      speech.current = recognition;
      setError("");
      setListening(true);
      recognition.start();
    } catch {
      speech.current = null;
      setListening(false);
      setError("Could not start voice input. You can still type your question.");
    }
  }

  async function ask() {
    const submitted = question.trim();
    if (!submitted || submitted.length > 500 || busy || !online) return;
    stopListening();
    stopReading();
    const controller = new AbortController();
    abort.current = controller;
    setBusy(true);
    setError("");
    try {
      const { answer } = await request(`/api/matches/${encodeURIComponent(matchId)}/ask`, AskResponseSchema, {
        method: "POST",
        body: { question: submitted },
        signal: controller.signal,
      });
      if (!controller.signal.aborted) {
        setHistory((prior) => [...prior, { question: submitted, answer }].slice(-10));
        setQuestion((draft) => (draft.trim() === submitted ? "" : draft));
      }
    } catch (failure) {
      if (!controller.signal.aborted) setError(errorText(failure));
    } finally {
      if (!controller.signal.aborted) setBusy(false);
    }
  }

  function read(answer: string, index: number) {
    if (!canRead) return;
    stopListening();
    stopReading();
    if (reading === index) return;
    const utterance = new SpeechSynthesisUtterance(answer);
    utterance.lang = voiceLang;
    const finish = () => {
      if (currentUtterance.current !== utterance) return;
      currentUtterance.current = null;
      setReading(null);
    };
    utterance.onend = finish;
    utterance.onerror = finish;
    currentUtterance.current = utterance;
    setReading(index);
    try {
      window.speechSynthesis.speak(utterance);
    } catch {
      finish();
      setError("Readback is unavailable. The answer is shown above.");
    }
  }

  return (
    <div className="interaction-body ask-body">
      <div className="section-heading ask-heading">
        <div className="feature-icon feature-icon--green"><Sparkles size={21} aria-hidden="true" /></div>
        <div className="ask-heading-text">
          <h2>Ask the Match</h2>
          <p>Answers grounded in recorded match data. Supports English, Hinglish, and common Hindi score questions.</p>
        </div>
        <span className={`ai-badge ai-badge--${aiStatus.status}`} title={`AI mode: ${aiStatus.mode}`}>
          <span className="ai-dot" aria-hidden="true" />
          {aiStatus.label}
        </span>
      </div>

      <div className="question-suggestions">
        {suggestions.map((suggestion) => (
          <button
            type="button"
            key={suggestion}
            onClick={() => { setQuestion(suggestion); input.current?.focus(); }}
          >
            <span>{suggestion}</span>
            <ArrowUpRight size={16} aria-hidden="true" />
          </button>
        ))}
      </div>

      {history.map(({ question: previous, answer }, index) => (
        <article className="qa-pair" key={index}>
          <p className="question-bubble">{previous}</p>
          <div className="answer-bubble">
            <div className="answer-label">
              <Sparkles size={14} aria-hidden="true" /> Match assistant
              {canRead && (
                <button
                  type="button"
                  className="icon-button read-button"
                  aria-label={reading === index ? "Stop reading" : "Read answer aloud"}
                  onClick={() => read(answer, index)}
                >
                  {reading === index ? <VolumeX size={17} aria-hidden="true" /> : <Volume2 size={17} aria-hidden="true" />}
                </button>
              )}
            </div>
            <p>{answer}</p>
          </div>
        </article>
      ))}

      {busy && <p role="status" className="inline-notice">Looking up the match facts…</p>}

      <form className="composer" onSubmit={(event) => { event.preventDefault(); void ask(); }}>
        <div className="ask-label-row">
          <label htmlFor="match-question">Your question</label>
          {voice && (
            <label className="voice-lang-select">
              <span className="sr-only">Voice language</span>
              <select
                aria-label="Voice language"
                value={voiceLang}
                disabled={busy || listening}
                onChange={(event) => setVoiceLang(event.target.value as VoiceLang)}
              >
                <option value="en-IN">English (IN)</option>
                <option value="hi-IN">हिन्दी (HI)</option>
              </select>
            </label>
          )}
        </div>
        <div className="ask-input">
          <input
            id="match-question"
            ref={input}
            placeholder="Ask about this match…"
            value={question}
            maxLength={500}
            onChange={(event) => setQuestion(event.target.value)}
          />
          {voice && (
            <button
              type="button"
              className="icon-button"
              disabled={busy}
              aria-label={listening ? "Stop listening" : "Dictate question"}
              onClick={dictate}
            >
              {listening ? <MicOff size={18} aria-hidden="true" /> : <Mic size={18} aria-hidden="true" />}
            </button>
          )}
        </div>
        {voice && (
          <small role="status">
            {listening ? "Listening… Your transcript will be editable." : "Voice input may be processed by your browser’s speech service."}
          </small>
        )}
        {question.length > 500 && <p role="alert">Shorten the question to 500 characters to send it.</p>}
        <button
          type="submit"
          disabled={busy || !question.trim() || question.length > 500 || !online}
          className="primary-button full-button"
        >
          {busy ? "Asking…" : "Ask the match"} <Send size={16} aria-hidden="true" />
        </button>
        {error && <p className="inline-error" role="alert">{error}</p>}
        {!online && <p className="availability">Connect to ask questions about the live match.</p>}
      </form>
    </div>
  );
}
