import { performance } from "node:perf_hooks";
import WebSocket from "ws";
import { jsonObject, type JsonObject, type Listener } from "./harness.js";

export class SocketObserver {
  readonly frames: JsonObject[] = [];
  readonly socket: WebSocket;
  invalidFrames = 0;

  constructor(listener: Listener, query: string) {
    const url = new URL(`/ws?${query}`, listener.origin);
    url.protocol = "ws:";
    this.socket = new WebSocket(url);
    this.socket.on("message", raw => {
      try { this.frames.push(jsonObject(JSON.parse(raw.toString()))); }
      catch { this.invalidFrames++; }
    });
    this.socket.on("error", () => { this.invalidFrames++; });
  }

  async until(predicate: () => boolean, timeoutMs = 4000): Promise<void> {
    const start = performance.now();
    while (!predicate()) {
      if (performance.now() - start > timeoutMs || this.socket.readyState === WebSocket.CLOSED) {
        throw new Error("Expected socket event was not received");
      }
      await new Promise(resolve => setTimeout(resolve, 25));
    }
    if (this.invalidFrames) throw new Error("Invalid socket frame or transport error");
  }

  async sync(): Promise<void> {
    await this.until(() => this.frames.some(frame => frame.type === "synced"));
  }

  balls(): JsonObject[] {
    return this.frames.filter(frame => frame.type === "ball");
  }

  async close(): Promise<void> {
    if (this.socket.readyState === WebSocket.CLOSED) return;
    const socket = this.socket;
    await new Promise<void>(resolve => {
      const deadline = setTimeout(() => { socket.terminate(); resolve(); }, 1000);
      socket.once("close", () => { clearTimeout(deadline); resolve(); });
      socket.close();
    });
  }
}
