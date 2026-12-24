import { X, Eye, EyeOff } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { AuthResponseSchema, type AuthResponse } from "@krikbuzz/contracts";
import { errorText, request } from "../data/http.js";

export function AuthDrawer({ onClose, onSuccess }: { onClose: () => void; onSuccess: (session: AuthResponse) => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [mode, setMode] = useState<"login" | "signup">("login");
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  useEffect(() => {
    const trigger = document.activeElement as HTMLElement | null;
    const element = dialog.current;
    element?.showModal();
    return () => { element?.close(); trigger?.focus(); };
  }, []);
  async function submit() {
    setBusy(true); setError("");
    try {
      const session = await request(`/api/auth/${mode}`, AuthResponseSchema, {
        method: "POST", body: mode === "signup" ? { name, email, password } : { email, password },
      });
      onSuccess(session); onClose();
    } catch (failure) { setError(errorText(failure)); }
    finally { setBusy(false); }
  }
  return <dialog ref={dialog} className="auth-dialog" onCancel={(event) => { event.preventDefault(); onClose(); }} aria-labelledby="auth-title">
    <div className="drawer-header"><div><span className="eyebrow">Krikbuzz Live</span><h2 id="auth-title">{mode === "login" ? "Welcome back" : "Join the match"}</h2></div>
      <button aria-label="Close account dialog" className="icon-button" onClick={onClose}><X size={22} /></button></div>
    <p>{mode === "login" ? "Log in to make predictions and join fan chat." : "Create a fan account to pick the next over and join the conversation."}</p>
    <div className="segmented auth-modes" aria-label="Account action">
      <button aria-pressed={mode === "login"} className={mode === "login" ? "selected" : ""} onClick={() => { setMode("login"); setError(""); }}>Log in</button>
      <button aria-pressed={mode === "signup"} className={mode === "signup" ? "selected" : ""} onClick={() => { setMode("signup"); setError(""); }}>Sign up</button>
    </div>
    <form className="auth-form" onSubmit={(event) => { event.preventDefault(); if (!busy) void submit(); }}>
      {mode === "signup" && <label>Name<input autoComplete="name" required maxLength={60} value={name} onChange={(event) => setName(event.target.value)} /></label>}
      <label>Email<input type="email" autoComplete="email" required value={email} onChange={(event) => setEmail(event.target.value)} /></label>
      <label>Password<div className="ask-input"><input type={showPassword ? "text" : "password"} autoComplete={mode === "signup" ? "new-password" : "current-password"}
        required minLength={mode === "signup" ? 8 : 1} maxLength={128} value={password} onChange={(event) => setPassword(event.target.value)} />
        <button type="button" aria-label={showPassword ? "Hide password" : "Show password"} className="icon-button" onClick={() => setShowPassword((previous) => !previous)}>{showPassword ? <EyeOff size={18} /> : <Eye size={18} />}</button>
      </div></label>
      {error && <p className="inline-error" role="alert">{error}</p>}
      <button type="submit" className="primary-button full-button" disabled={busy}>{busy ? "Please wait…" : mode === "login" ? "Log in" : "Create account"}</button>
    </form>
  </dialog>;
}
