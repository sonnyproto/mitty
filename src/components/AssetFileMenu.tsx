import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent as ReactKeyEvent } from "react";
import { createPortal } from "react-dom";
import { Copy, ExternalLink, FolderSearch, X } from "lucide-react";
import { useProjectActive, useProjectScope } from "../workspace/ProjectScope";

const mac = /Mac/i.test(navigator.userAgent);
const reveal = mac ? "Reveal in Finder" : /Windows/i.test(navigator.userAgent)
  ? "Show in File Explorer" : "Show in File Manager";

type Target = { id: string; card: HTMLElement; trigger: HTMLElement; x: number; y: number; host: Element };
type Notice = { host: Element; text: string; error?: boolean; path?: string };

function cardFor(event: Event) {
  const el = event.target;
  if (!(el instanceof Element) || el.closest("input, textarea, select, [contenteditable], [role=textbox], .asset-file-menu, .asset-file-notice")) return;
  return el.closest<HTMLElement>("[data-asset-file]");
}

// Start the clipboard write in the click gesture. WebKit can expire user
// activation while Rust resolves the verified path to the original file.
async function copyPath(path: Promise<string>, host: Element) {
  if (navigator.clipboard?.write && typeof ClipboardItem !== "undefined") {
    const data = path.then(value => new Blob([value], { type: "text/plain" }));
    try {
      await navigator.clipboard.write([new ClipboardItem({ "text/plain": data })]);
      return;
    } catch {
      await data; // Surface a path lookup failure before trying the fallback.
    }
  }
  const value = await path;
  try {
    await navigator.clipboard.writeText(value);
  } catch {
    if (!host.isConnected || host.closest("[inert]")) return value;
    const previous = document.activeElement;
    const input = document.createElement("textarea");
    input.readOnly = true;
    input.value = value;
    input.style.cssText = "position: fixed; opacity: 0; pointer-events: none";
    host.append(input);
    input.select();
    try {
      if (document.execCommand?.("copy")) return;
    } catch {
      // Offer the path for manual copying below.
    } finally {
      input.remove();
      if (previous instanceof HTMLElement) previous.focus({ preventScroll: true });
    }
    return value;
  }
}

// One menu for all indexed media. Portal into the active modal or fullscreen
// element so the menu stays interactive and independent of canvas transforms.
export function AssetFileMenu() {
  const { api, element, portalHost } = useProjectScope();
  const foreground = useProjectActive();
  const [target, setTarget] = useState<Target | null>(null);
  const [notice, setNotice] = useState<Notice | null>(null);
  const menu = useRef<HTMLDivElement>(null);

  useLayoutEffect(() => {
    if (!foreground) { setTarget(null); return; }
    function open(event: MouseEvent | KeyboardEvent) {
      if (event.defaultPrevented) return;
      if ("key" in event && (event.isComposing ||
          !(event.key === "ContextMenu" || (event.key === "F10" && event.shiftKey)))) return;
      const card = cardFor(event);
      if (!card?.dataset.assetFile) return;
      event.preventDefault();
      event.stopPropagation();
      const trigger = event.target instanceof HTMLElement ? event.target : card;
      const rect = trigger.getBoundingClientRect();
      const pointer = "clientX" in event && (event.clientX || event.clientY);
      const fullscreen = document.fullscreenElement;
      setNotice(null);
      setTarget({
        card, trigger, id: card.dataset.assetFile,
        x: pointer ? event.clientX : rect.left + rect.width / 2,
        y: pointer ? event.clientY : rect.bottom,
        host: fullscreen && element.contains(fullscreen) ? fullscreen : card.closest("dialog[open]") ?? portalHost,
      });
    }
    function blockDrag(event: MouseEvent) {
      if ((event.button === 2 || (mac && event.ctrlKey && event.button === 0)) && cardFor(event))
        event.stopPropagation();
    }
    element.addEventListener("contextmenu", open, true);
    element.addEventListener("keydown", open, true);
    element.addEventListener("pointerdown", blockDrag, true);
    return () => {
      element.removeEventListener("contextmenu", open, true);
      element.removeEventListener("keydown", open, true);
      element.removeEventListener("pointerdown", blockDrag, true);
    };
  }, [foreground, element, portalHost]);

  useLayoutEffect(() => {
    if (!foreground || !target) return;
    const panel = menu.current!;
    panel.style.left = Math.max(6, Math.min(target.x, window.innerWidth - panel.offsetWidth - 6)) + "px";
    panel.style.top = Math.max(6, Math.min(target.y, window.innerHeight - panel.offsetHeight - 6)) + "px";
    panel.querySelector("button")!.focus({ preventScroll: true });
    const close = () => setTarget(null);
    const outside = (event: Event) => { if (!panel.contains(event.target as Node)) close(); };
    window.addEventListener("pointerdown", outside, true);
    window.addEventListener("focusin", outside, true);
    window.addEventListener("wheel", outside, true);
    window.addEventListener("resize", close);
    window.addEventListener("blur", close);
    document.addEventListener("fullscreenchange", close);
    return () => {
      window.removeEventListener("pointerdown", outside, true);
      window.removeEventListener("focusin", outside, true);
      window.removeEventListener("wheel", outside, true);
      window.removeEventListener("resize", close);
      window.removeEventListener("blur", close);
      document.removeEventListener("fullscreenchange", close);
    };
  }, [foreground, target]);

  useEffect(() => {
    if (!notice || notice.error) return;
    const timer = window.setTimeout(() => setNotice(null), 2400);
    return () => window.clearTimeout(timer);
  }, [notice]);

  function keydown(event: ReactKeyEvent<HTMLDivElement>) {
    event.stopPropagation();
    if (event.key === "Escape" || event.key === "Tab") {
      if (event.key === "Escape") event.preventDefault();
      setTarget(null);
      target?.trigger.focus({ preventScroll: true });
      return;
    }
    const items = [...event.currentTarget.querySelectorAll("button")];
    const index = items.indexOf(event.target as HTMLButtonElement);
    const next = { ArrowUp: index - 1, ArrowDown: index + 1, Home: 0, End: items.length - 1 }[event.key];
    if (next == null) return;
    event.preventDefault();
    items[(next + items.length) % items.length].focus({ preventScroll: true });
  }

  async function run(action: "reveal" | "copy" | "open") {
    if (!target) return;
    const { card, host, trigger, id } = target;
    setTarget(null);
    trigger.focus({ preventScroll: true });
    try {
      if (!card.isConnected || card.dataset.assetFile !== id) throw new Error("This file is no longer available.");
      if (action === "reveal") await api.revealAsset(id);
      else if (action === "open") await api.openAssetWith(id);
      else {
        const path = await copyPath(api.assetFilePath(id), host);
        setNotice(path ? { host, error: true, path, text: `Press ${mac ? "⌘C" : "Ctrl+C"} to copy this path.` }
          : { host, text: "File path copied" });
      }
    } catch (reason) {
      setNotice({ host, error: true, text: String(reason) });
    }
  }

  if (!foreground) return null;
  return <>
    {target && createPortal(<div className="asset-file-menu" role="menu" aria-label="File actions"
      ref={menu} onKeyDown={keydown} onMouseDown={e => e.preventDefault()} onContextMenu={e => e.preventDefault()}>
      <button type="button" role="menuitem" tabIndex={-1} onClick={() => void run("reveal")}>
        <FolderSearch size={16} aria-hidden />{reveal}
      </button>
      <button type="button" role="menuitem" tabIndex={-1} onClick={() => void run("copy")}>
        <Copy size={16} aria-hidden />Copy File Path
      </button>
      <button type="button" role="menuitem" tabIndex={-1} aria-haspopup="dialog" onClick={() => void run("open")}>
        <ExternalLink size={16} aria-hidden />Open With…
      </button>
    </div>, target.host)}
    {notice && createPortal(<div className="asset-file-notice" role={notice.error ? "alert" : "status"}>
      <span>{notice.text}</span>
      {notice.path && <input aria-label="File path" value={notice.path} readOnly autoFocus onFocus={e => e.target.select()} />}
      {notice.error && <button type="button" aria-label="Dismiss" onClick={() => setNotice(null)}><X size={16} /></button>}
    </div>, notice.host.isConnected ? notice.host : portalHost)}
  </>;
}
