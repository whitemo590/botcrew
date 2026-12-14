import { Delegations } from "./components/Delegations.tsx";
import { Today } from "./components/Today.tsx";
import { useEffect, useState } from "react";
import { ArtifactViewer } from "./components/ArtifactViewer.tsx";
import { BotDialog } from "./components/BotDialog.tsx";
import { ChatStream } from "./components/ChatStream.tsx";
import { NewChatDialog } from "./components/NewChatDialog.tsx";
import { NewJobDialog } from "./components/NewJobDialog.tsx";
import { ReceiptViewer } from "./components/ReceiptViewer.tsx";
import { RightPanel } from "./components/RightPanel.tsx";
import { SettingsDialog } from "./components/SettingsDialog.tsx";
import { Sidebar } from "./components/Sidebar.tsx";
import { dismissError, closeMobileDrawers, openNewChat, openSettings, start, useStore } from "./store.ts";

export function App() {
  const [today, showToday] = useState(location.hash === "#today");
  const projects = useStore(state => state.projects);
  const jobs = useStore(state => state.jobs);
  useEffect(() => {
    const sync = () => showToday(location.hash === "#today");
    window.addEventListener("hashchange", sync);
    return () => window.removeEventListener("hashchange", sync);
  }, []);
  const exitToday = () => { location.hash = ""; closeMobileDrawers(); };
  const error = useStore((state) => state.error);
  const mobileSidebarOpen = useStore((state) => state.mobileSidebarOpen);
  const mobilePanelOpen = useStore((state) => state.mobilePanelOpen);

  useEffect(() => {
    function handleKeys(event: KeyboardEvent) {
      if (event.isComposing || event.defaultPrevented) return;
      const dialog = document.querySelector<HTMLElement>('.modal[role="dialog"]');
      if (event.key === "Escape" && !dialog && !today && (mobileSidebarOpen || mobilePanelOpen)) {
        closeMobileDrawers();
        return;
      }
      if (event.key !== "Tab") return;
      const overlay = dialog ?? document.querySelector<HTMLElement>(".bc-today") ??
        (document.querySelector<HTMLElement>(".mobile-scrim")?.offsetWidth
          ? document.querySelector<HTMLElement>(".is-mobile-open") : null);
      if (!overlay) return;
      const fields = Array.from(overlay.querySelectorAll<HTMLElement>(
        'button, input, textarea, select, a[href], summary, iframe, [tabindex]'
      )).filter(el => el.tabIndex >= 0 && !el.matches(":disabled") && el.getClientRects().length);
      const first = fields[0], last = fields.at(-1);
      if (!first || !last) return;
      if (!overlay.contains(document.activeElement) || document.activeElement === (event.shiftKey ? first : last)) {
        event.preventDefault();
        (event.shiftKey ? last : first).focus();
      }
    }
    window.addEventListener("keydown", handleKeys);
    return () => window.removeEventListener("keydown", handleKeys);
  }, [mobileSidebarOpen, mobilePanelOpen, today]);

  // One bootstrap for the whole app; the store de-duplicates it and re-runs it on reconnect.
  useEffect(() => {
    start();
    // Hash deep links: `#settings` / `#new` open a dialog, `#audit` / `#grants` a right-panel tab.
    const hash = window.location.hash;
    if (hash === "#settings") openSettings();
    if (hash === "#new") openNewChat();
  }, []);

  return (
    <div className="app">
      {mobileSidebarOpen || mobilePanelOpen ? (
        <button
          type="button"
          className="mobile-scrim"
          aria-label="关闭面板"
          onClick={closeMobileDrawers}
        />
      ) : null}
      {today && <Today jobs={jobs} projects={projects} close={exitToday} panel={<Delegations close={exitToday}/>} />}
      <Sidebar />
      <ChatStream />
      <RightPanel />
      <NewChatDialog />
      <NewJobDialog />
      <SettingsDialog />
      <BotDialog />
      <ArtifactViewer />
      <ReceiptViewer />
      {error !== null ? (
        <div className="toast" role="alert">
          <span>{error}</span>
          <button type="button" className="toast-close" aria-label="关闭提示" onClick={dismissError}>
            ×
          </button>
        </div>
      ) : null}
    </div>
  );
}
