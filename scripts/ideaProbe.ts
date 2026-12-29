// Bundled in the isolated test WebView only. Never use the system clipboard.
import { getCurrentWebview } from "@tauri-apps/api/webview";
import { TauriEvent } from "@tauri-apps/api/event";

export async function ideaProbe(query: string) {
  const canvas = document.querySelector<HTMLElement>('.project-view[aria-hidden="false"] .ideas-canvas');
  if (!canvas) throw new Error("No foreground idea bank");
  const arg = query.slice("tabtest:ideas:".length);
  const rect = canvas.getBoundingClientRect();
  if (arg.startsWith("drop:")) {
    const position = { x: (rect.x + rect.width / 2) * devicePixelRatio, y: (rect.y + rect.height / 2) * devicePixelRatio };
    await getCurrentWebview().emit(TauriEvent.DRAG_DROP, { position, paths: [arg.slice(5)] });
    return true;
  }
  const data = new DataTransfer();
  const png = Uint8Array.from(atob(arg), char => char.charCodeAt(0));
  data.items.add(new File([png], "paste.png", { type: "image/png" }));
  const paste = new Event("paste", { bubbles: true, cancelable: true });
  Object.defineProperty(paste, "clipboardData", { value: data });
  canvas.dispatchEvent(paste);
  return paste.defaultPrevented;
}
