import { Component, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { MatchCentre } from "./shell/MatchCentre.js";
import "./styles/index.css";

class ErrorBoundary extends Component<{ children: ReactNode }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() { return { failed: true }; }
  render() {
    return this.state.failed ? <main className="loading-panel panel"><h1>Something went wrong</h1><p>The match centre could not be displayed.</p><button className="primary-button" onClick={() => location.reload()}>Reload match</button></main> : this.props.children;
  }
}

createRoot(document.getElementById("root")!).render(<ErrorBoundary><MatchCentre /></ErrorBoundary>);
if ("serviceWorker" in navigator && import.meta.env.PROD) {
  void navigator.serviceWorker.register("/sw.js").catch(() => undefined);
}
