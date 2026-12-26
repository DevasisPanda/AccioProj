import { Bell, BellOff } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { PushStatusResponseSchema, PushSubscribeResponseSchema, type AuthResponse } from "@krikbuzz/contracts";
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
  try {
    await request("/api/push/subscribe", z.undefined(), {
      method: "DELETE",
      token,
      body: { matchId, endpoint: subscription.endpoint },
    });
  } finally {
    await subscription.unsubscribe();
  }
}

export function PushButton({ session, matchId, onAuth }: { session: AuthResponse | null; matchId: string; onAuth: () => void }) {
  const [enabled, setEnabled] = useState(false);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");
  const sessionRevRef = useRef(0);
  const supported = window.isSecureContext && !!window.Notification && !!navigator.serviceWorker && !!window.PushManager;

  useEffect(() => {
    const rev = ++sessionRevRef.current;
    const controller = new AbortController();
    setEnabled(false);
    setNotice("");
    setBusy(false);

    if (supported && session) {
      void navigator.serviceWorker.getRegistration().then(async (registration) => {
        const subscription = await registration?.pushManager.getSubscription();
        if (controller.signal.aborted || rev !== sessionRevRef.current) return;
        if (!subscription) {
          setEnabled(false);
          return;
        }
        try {
          const query = new URLSearchParams({ matchId, endpoint: subscription.endpoint });
          const status = await request(`/api/push/status?${query.toString()}`, PushStatusResponseSchema, {
            token: session.token,
            signal: controller.signal,
          });
          if (!controller.signal.aborted && rev === sessionRevRef.current) {
            setEnabled(status.subscribed);
          }
        } catch {
          // Gracefully fall back to the local browser subscription state if /api/push/status is unavailable.
          if (!controller.signal.aborted && rev === sessionRevRef.current) {
            setEnabled(true);
          }
        }
      }).catch(() => undefined);
    }

    return () => { controller.abort(); };
  }, [supported, session?.token, matchId]);

  async function toggle() {
    if (!supported || busy) return;
    if (!session) { onAuth(); return; }
    const rev = sessionRevRef.current;
    setBusy(true);
    setNotice("");
    let provisional: PushSubscription | undefined;
    try {
      if (enabled) {
        await removePush(matchId, session.token);
        if (rev === sessionRevRef.current) {
          setEnabled(false);
          setNotice("Wicket alerts disabled.");
        }
        return;
      }
      const registration = await navigator.serviceWorker.getRegistration();
      if (!registration) throw new Error("Install the app from the built web version to use wicket alerts.");
      const { publicKey } = await request("/api/push/key", z.object({ publicKey: z.string().nullable() }));
      if (!publicKey) throw new Error("Wicket alerts are not configured on this server.");
      if (await Notification.requestPermission() !== "granted") throw new Error("Notification permission was declined.");
      const existing = await registration.pushManager.getSubscription();
      const subscription = existing ?? await registration.pushManager.subscribe({
        userVisibleOnly: true,
        applicationServerKey: decodeKey(publicKey),
      });
      if (!existing) provisional = subscription;
      const json = subscription.toJSON();
      if (!json.keys?.p256dh || !json.keys.auth) throw new Error("The browser returned an incomplete subscription.");
      await request("/api/push/subscribe", PushSubscribeResponseSchema, {
        token: session.token,
        method: "POST",
        body: {
          matchId,
          subscription: { endpoint: subscription.endpoint, keys: { p256dh: json.keys.p256dh, auth: json.keys.auth } },
        },
      });
      if (rev === sessionRevRef.current) {
        setEnabled(true);
        setNotice("Wicket alerts are on.");
      }
    } catch (failure) {
      if (provisional) await provisional.unsubscribe().catch(() => false);
      if (rev === sessionRevRef.current) {
        setEnabled(false);
        setNotice(errorText(failure));
      }
    } finally {
      if (rev === sessionRevRef.current) setBusy(false);
    }
  }

  return (
    <div className="push-control">
      <button
        type="button"
        className="outline-button"
        disabled={busy || !supported}
        aria-pressed={enabled}
        onClick={() => void toggle()}
      >
        {enabled ? <BellOff size={16} aria-hidden="true" /> : <Bell size={16} aria-hidden="true" />}
        {busy ? "Working…" : enabled ? "Disable alerts" : "Wicket alerts"}
      </button>
      {notice && <p role="status" className="push-status">{notice}</p>}
      {!supported && <small>Alerts unavailable in this browser.</small>}
    </div>
  );
}
