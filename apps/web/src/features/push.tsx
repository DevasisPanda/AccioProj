import { Bell, BellOff } from "lucide-react";
import { useEffect, useState } from "react";
import { PushSubscribeResponseSchema, type AuthResponse } from "@krikbuzz/contracts";
import { z } from "zod";
import { errorText, request } from "../data/http.js";

function decodeKey(key: string): Uint8Array<ArrayBuffer> {
  const padded = key.replace(/-/g, "+").replace(/_/g, "/") + "=".repeat((4 - key.length % 4) % 4);
  return Uint8Array.from(atob(padded), (character) => character.charCodeAt(0));
}

export async function removePush(matchId: string, token: string): Promise<void> {
  if (!("serviceWorker" in navigator) || !("PushManager" in window)) return;
  const registration = await navigator.serviceWorker.getRegistration();
  const subscription = await registration?.pushManager.getSubscription();
  if (!subscription) return;
  await request("/api/push/subscribe", z.undefined(), {
    method: "DELETE", token, body: { matchId, endpoint: subscription.endpoint },
  });
  await subscription.unsubscribe();
}

export function PushButton({ session, matchId, onAuth }: { session: AuthResponse | null; matchId: string; onAuth: () => void }) {
  const [enabled, setEnabled] = useState(false);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");
  const supported = window.isSecureContext && "Notification" in window && "serviceWorker" in navigator && "PushManager" in window;
  useEffect(() => {
    if (supported) {
      void navigator.serviceWorker.getRegistration().then(async (registration) => {
        setEnabled(!!(await registration?.pushManager.getSubscription()));
      }).catch(() => undefined);
    }
  }, [supported, session]);
  async function toggle() {
    if (!supported || busy) return;
    if (!session) { onAuth(); return; }
    setBusy(true); setNotice("");
    try {
      if (enabled) {
        await removePush(matchId, session.token); setEnabled(false); setNotice("Wicket alerts disabled."); return;
      }
      const registration = await navigator.serviceWorker.getRegistration();
      if (!registration) throw new Error("Install the app from the built web version to use wicket alerts.");
      const { publicKey } = await request("/api/push/key", z.object({ publicKey: z.string().nullable() }));
      if (!publicKey) throw new Error("Wicket alerts are not configured on this server.");
      if (await Notification.requestPermission() !== "granted") throw new Error("Notification permission was declined.");
      const subscription = await registration.pushManager.getSubscription()
        ?? await registration.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: decodeKey(publicKey) });
      const json = subscription.toJSON();
      if (!json.keys?.p256dh || !json.keys.auth) throw new Error("The browser returned an incomplete subscription.");
      await request("/api/push/subscribe", PushSubscribeResponseSchema, {
        token: session.token, method: "POST",
        body: { matchId, subscription: { endpoint: subscription.endpoint, keys: { p256dh: json.keys.p256dh, auth: json.keys.auth } } },
      });
      setEnabled(true); setNotice("Wicket alerts are on.");
    } catch (failure) { setNotice(errorText(failure)); }
    finally { setBusy(false); }
  }
  return <div className="push-control"><button type="button" className="outline-button" disabled={busy || !supported} aria-pressed={enabled} onClick={() => void toggle()}>
    {enabled ? <BellOff size={16} /> : <Bell size={16} />} {busy ? "Working…" : enabled ? "Disable alerts" : "Wicket alerts"}
  </button>{notice && <p role="status" className="push-status">{notice}</p>}{!supported && <small>Alerts unavailable in this browser.</small>}</div>;
}
