import { useEffect } from "react";
import { ChatStream } from "./components/ChatStream.tsx";
import { NewChatDialog } from "./components/NewChatDialog.tsx";
import { RightPanel } from "./components/RightPanel.tsx";
import { SettingsDialog } from "./components/SettingsDialog.tsx";
import { Sidebar } from "./components/Sidebar.tsx";
import { dismissError, openNewChat, openSettings, start, useStore } from "./store.ts";

export function App() {
  const error = useStore((state) => state.error);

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
      <Sidebar />
      <ChatStream />
      <RightPanel />
      <NewChatDialog />
      <SettingsDialog />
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
