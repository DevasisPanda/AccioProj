import { AuthResponseSchema, type AuthResponse } from "@krikbuzz/contracts";
import { useEffect, useState } from "react";
const key = "krikbuzz-session";

function validSession(session: AuthResponse): boolean {
  try {
    const body = session.token.split(".")[1].replace(/-/g, "+").replace(/_/g, "/");
    const data = JSON.parse(atob(body)) as { exp?: number };
    return typeof data.exp === "number" && data.exp * 1000 > Date.now();
  } catch { return false; }
}

function restore(): AuthResponse | null {
  try {
    const session = AuthResponseSchema.safeParse(JSON.parse(sessionStorage.getItem(key) ?? "null"));
    return session.success && validSession(session.data) ? session.data : null;
  } catch { return null; }
}

export function useSession() {
  const [session, setSession] = useState(restore);
  function update(next: AuthResponse | null) {
    setSession(next);
    try {
      if (next) sessionStorage.setItem(key, JSON.stringify(next));
      else sessionStorage.removeItem(key);
    } catch { /* session remains available in memory */ }
  }
  useEffect(() => {
    const handle = (event: Event) => {
      if ((event as CustomEvent<string>).detail === session?.token) update(null);
    };
    const timer = window.setInterval(() => { if (session && !validSession(session)) update(null); }, 5000);
    window.addEventListener("krikbuzz-expired", handle);
    return () => { clearInterval(timer); window.removeEventListener("krikbuzz-expired", handle); };
  }, [session]);
  return { session, update };
}
