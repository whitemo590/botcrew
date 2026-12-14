import { useEffect } from "react";

export function useDismiss(open: boolean, busy: boolean, dirty: boolean, close: () => void) {
  function dismiss() {
    if (!busy && (!dirty || window.confirm("有未保存的改动，确定放弃吗？"))) close();
  }
  useEffect(() => {
    if (!open) return;
    const escape = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !event.isComposing && !event.defaultPrevented) {
        event.preventDefault();
        dismiss();
      }
    };
    window.addEventListener("keydown", escape);
    return () => window.removeEventListener("keydown", escape);
  }, [open, busy, dirty, close]);
  return dismiss;
}
