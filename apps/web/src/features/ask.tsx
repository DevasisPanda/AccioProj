import { Mic, MicOff, Send, Sparkles, Volume2, VolumeX } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { AskResponseSchema } from "@krikbuzz/contracts";
import { errorText, request } from "../data/http.js";

interface RecognitionResult {
  results: ArrayLike<ArrayLike<{ transcript: string }>>;
}
interface Recognition {
  lang: string; interimResults: boolean; continuous: boolean;
  onresult: ((event: RecognitionResult) => void) | null;
  onerror: (() => void) | null;
  onend: (() => void) | null;
  start(): void; abort(): void;
}
type VoiceWindow = Window & {
  SpeechRecognition?: new () => Recognition;
  webkitSpeechRecognition?: new () => Recognition;
};

const suggestions = ["Who is the top scorer?", "Who is the best bowler so far?", "How many extras have there been?"];

export function AskPanel({ matchId, online }: { matchId: string; online: boolean }) {
  const [question, setQuestion] = useState("");
  const [history, setHistory] = useState<{ question: string; answer: string }[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [listening, setListening] = useState(false);
  const [reading, setReading] = useState(false);
  const speech = useRef<Recognition | null>(null);
  const input = useRef<HTMLInputElement>(null);
  const abort = useRef<AbortController | null>(null);
  const voice = (window as VoiceWindow).SpeechRecognition ?? (window as VoiceWindow).webkitSpeechRecognition;
  useEffect(() => () => {
    speech.current?.abort(); abort.current?.abort(); window.speechSynthesis?.cancel();
  }, []);
  function dictate() {
    if (listening) { speech.current?.abort(); setListening(false); return; }
    if (!voice) return;
    try {
      const recognition = new voice();
      recognition.lang = "en-IN"; recognition.interimResults = false; recognition.continuous = false;
      recognition.onresult = (event) => {
        setQuestion(event.results[0]?.[0]?.transcript ?? ""); input.current?.focus();
      };
      recognition.onerror = () => { setError("Voice input is unavailable. You can still type your question."); setListening(false); };
      recognition.onend = () => setListening(false);
      speech.current = recognition; recognition.start(); setError(""); setListening(true);
    } catch { setError("Could not start voice input."); }
  }
  async function ask() {
    const submitted = question.trim();
    if (!submitted || submitted.length > 500 || busy || !online) return;
    window.speechSynthesis?.cancel(); setReading(false);
    const controller = new AbortController(); abort.current = controller;
    setBusy(true); setError("");
    try {
      const { answer } = await request(`/api/matches/${encodeURIComponent(matchId)}/ask`, AskResponseSchema,
        { method: "POST", body: { question: submitted }, signal: controller.signal });
      if (!controller.signal.aborted) { setHistory((prior) => [...prior, { question: submitted, answer }].slice(-10)); setQuestion(""); }
    } catch (failure) { if (!controller.signal.aborted) setError(errorText(failure)); }
    finally { if (!controller.signal.aborted) setBusy(false); }
  }
  function read(answer: string) {
    if (!("speechSynthesis" in window)) return;
    window.speechSynthesis.cancel();
    if (reading) { setReading(false); return; }
    const utterance = new SpeechSynthesisUtterance(answer);
    utterance.onend = utterance.onerror = () => setReading(false);
    window.speechSynthesis.speak(utterance); setReading(true);
  }
  return <div className="interaction-body ask-body">
    <div className="section-heading"><div className="feature-icon feature-icon--green"><Sparkles size={21} /></div>
      <div><h2>Ask the Match</h2><p>Answers grounded in recorded match data.</p></div></div>
    <div className="question-suggestions">{suggestions.map((suggestion) => <button key={suggestion} onClick={() => { setQuestion(suggestion); input.current?.focus(); }}>{suggestion} <span aria-hidden="true">↗</span></button>)}</div>
    {history.map(({ question: previous, answer }, index) => <article className="qa-pair" key={index}>
      <p className="question-bubble">{previous}</p><div className="answer-bubble"><div className="answer-label"><Sparkles size={14} /> Match assistant
        {"speechSynthesis" in window && <button className="icon-button read-button" aria-label={reading ? "Stop reading" : "Read answer aloud"} onClick={() => read(answer)}>{reading ? <VolumeX size={17} /> : <Volume2 size={17} />}</button>}</div><p>{answer}</p></div>
    </article>)}
    {busy && <p role="status" className="inline-notice">Looking up the match facts…</p>}
    <form className="composer" onSubmit={(event) => { event.preventDefault(); void ask(); }}>
      <label htmlFor="match-question">Your question</label>
      <div className="ask-input"><input id="match-question" ref={input} placeholder="Ask about this match…" value={question} maxLength={500} onChange={(event) => setQuestion(event.target.value)} />
        {voice && <button type="button" className="icon-button" aria-label={listening ? "Stop listening" : "Dictate question"} onClick={dictate}>{listening ? <MicOff size={18} /> : <Mic size={18} />}</button>}
      </div>
      {voice && <small>{listening ? "Listening… Your transcript will be editable." : "Voice input may be processed by your browser’s speech service."}</small>}
      <button disabled={busy || !question.trim() || !online} className="primary-button full-button">{busy ? "Asking…" : "Ask the match"} <Send size={16} /></button>
      {error && <p className="inline-error" role="alert">{error}</p>}
      {!online && <p className="availability">Connect to ask questions about the live match.</p>}
    </form>
  </div>;
}
