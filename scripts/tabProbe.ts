// Imported only by the isolated Vite build in test-project-tabs.mjs.
import { emit } from "@tauri-apps/api/event";
import { LogicalSize } from "@tauri-apps/api/dpi";
import { getCurrentWindow } from "@tauri-apps/api/window";

const tabs = () => Array.from(document.querySelectorAll<HTMLButtonElement>(".project-strip [role=tab]"));
const visible = () => document.querySelector<HTMLElement>('.project-view[aria-hidden="false"]');
const draft = () => visible()?.querySelector<HTMLTextAreaElement>(".draft-page textarea.draft-editor");
const selected = () => tabs().findIndex(tab => tab.getAttribute("aria-selected") === "true");

function view() {
  const buttons = tabs();
  const current = visible();
  const index = selected();
  const panels = Array.from(document.querySelectorAll<HTMLElement>(".project-view"));
  const field = draft();
  const list = document.querySelector<HTMLElement>(".project-strip-list")!;
  const box = list.getBoundingClientRect();
  const tab = buttons[index]?.getBoundingClientRect();
  const add = document.querySelector<HTMLElement>(".project-strip-add")!.getBoundingClientRect();
  const stale = panels.filter(panel => {
    const hidden = panel !== current;
    return panel.inert !== hidden || (getComputedStyle(panel).visibility === "hidden") !== hidden ||
      panel.getAttribute("aria-hidden") !== String(hidden) || !panel.clientWidth || !panel.clientHeight;
  });
  return {
    labels: buttons.map(button => button.textContent), roots: buttons.map(button => button.title),
    index, count: panels.length, active: buttons[index]?.title ?? null,
    visible: panels.filter(p => getComputedStyle(p).visibility === "visible").length,
    links: buttons.every(button => document.getElementById(button.getAttribute("aria-controls")!)?.getAttribute("aria-labelledby") === button.id),
    mismatched: stale.length + Number(buttons[index]?.getAttribute("aria-controls") !== current?.id),
    selectedCount: buttons.filter(button => button.getAttribute("aria-selected") === "true").length,
    size: [innerWidth, innerHeight], overflow: list.scrollWidth > list.clientWidth,
    tabInView: !!tab && tab.left >= box.left - 1 && tab.right <= box.right + 1,
    plusInView: add.left >= box.right && add.right <= innerWidth && add.top >= 0 && add.bottom <= innerHeight,
    ready: !!field, focus: document.activeElement?.className,
    error: current?.querySelector(".error-banner")?.textContent ?? null,
    selection: field ? [field.selectionStart, field.selectionEnd, field.selectionDirection, field.scrollTop] : null,
    draft: field?.value, terminalFocused: document.activeElement?.matches(".xterm-helper-textarea"),
  };
}

function key(target: Element, key: string, options: KeyboardEventInit = {}) {
  const event = new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...options });
  target.dispatchEvent(event);
  return event.defaultPrevented;
}

const clipTree = () => visible()?.querySelector<HTMLElement>(".sidebar .episode-tree");
const clipLabel = (button: HTMLButtonElement) => button.querySelector(".sb-item-label")?.textContent?.trim();

function clipRows(tree: HTMLElement, archived: boolean) {
  const selector = archived ? ".tree-archive .tree-act .tree-toggle" : "[data-act-row] .tree-toggle";
  return Array.from(tree.querySelectorAll<HTMLButtonElement>(selector))
    .filter(button => !!button.closest(".tree-archive") === archived);
}

function dragClip(name: string, intoArchive: boolean) {
  const tree = clipTree()!;
  const source = clipRows(tree, !intoArchive).find(button => clipLabel(button) === name);
  const target = tree.querySelector<HTMLButtonElement>(intoArchive ? ".tree-archive-toggle" : ".tree-new-clip");
  if (!source || !target) throw new Error("Missing drag source or target for " + name);
  source.scrollIntoView({ block: "nearest" });
  target.scrollIntoView({ block: "nearest" });
  // A captured mouse keeps dispatching to the original button over the drop target.
  function pointer(type: string, rect: DOMRect) {
    if (!rect.width || !rect.height) throw new Error("Clip drag requires a visible row");
    source!.dispatchEvent(new PointerEvent(type, {
      pointerId: 17, pointerType: "mouse", isPrimary: true, button: 0, buttons: type === "pointerup" ? 0 : 1,
      clientX: rect.left + rect.width / 2, clientY: rect.top + rect.height / 2, bubbles: true, cancelable: true,
    }));
  }
  pointer("pointerdown", source.getBoundingClientRect());
  pointer("pointermove", target.getBoundingClientRect());
  pointer("pointerup", target.getBoundingClientRect());
  return true;
}

export async function tabProbe(query: string) {
  const [operation, arg, value] = JSON.parse(query.slice("tabtest:".length));
  switch (operation) {
    case "view": return view();
    case "clipTree": {
      const tree = clipTree();
      if (!tree) return null;
      const pages = Array.from(tree.querySelectorAll(".tree-page .sb-item-label"), node => node.textContent?.trim());
      return {
        main: clipRows(tree, false).map(clipLabel), archived: clipRows(tree, true).map(clipLabel),
        expanded: tree.querySelector(".tree-archive-toggle")?.getAttribute("aria-expanded"),
        episode: !!tree.querySelector(".tree-episode"), draft: pages.includes("Draft"),
        description: pages.includes("Description"),
      };
    }
    case "pool": {
      const panel = visible()!;
      const cards = Array.from(panel.querySelectorAll<HTMLElement>("[data-pool-sort] [data-asset-file]"));
      return {
        unassigned: !!Array.from(clipTree()!.querySelectorAll(".tree-page .sb-item-label"))
          .find(node => node.textContent === "Unassigned"),
        ids: cards.map(card => card.dataset.assetFile),
        move: cards[0]?.querySelector<HTMLButtonElement>('button[title^="Move file to "]')?.title,
        append: cards[0]?.querySelector<HTMLButtonElement>('button[title^="Append to "]')?.title,
        error: panel.querySelector(".error-banner")?.textContent,
      };
    }
    case "poolDestination": {
      const select = visible()!.querySelector<HTMLSelectElement>('.pool-controls select[aria-label="Destination clip"]')!;
      select.value = arg;
      select.dispatchEvent(new Event("change", { bubbles: true }));
      return true;
    }
    case "poolButton": {
      const button = visible()!.querySelector<HTMLButtonElement>(`[data-pool-sort] button[title^="${arg}"]`)!;
      button.click();
      return true;
    }
    case "dragClip": return dragClip(arg, value);
    case "toggleArchive": clipTree()!.querySelector<HTMLButtonElement>(".tree-archive-toggle")!.click(); return true;
    case "sidebar": {
      const sidebar = visible()!.querySelector(".sidebar")!;
      return {
        projectRows: sidebar.querySelectorAll(".sb-current-project").length,
        switcher: !!sidebar.querySelector('button.sb-current-project[aria-haspopup="dialog"]'),
        search: !!sidebar.querySelector('input[aria-label="Search library"]'),
      };
    }
    case "undo": {
      if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
      return key(visible()!, "z", { metaKey: true });
    }
    case "select": tabs()[arg].click(); return view();
    case "home": document.querySelector<HTMLButtonElement>(".project-strip-add")!.click(); return view();
    case "close": tabs()[arg].parentElement!.querySelector<HTMLButtonElement>(".project-strip-close")!.click(); return true;
    case "menu": await emit("mitty:close-tab"); return true;
    case "keyClose": return key(visible()!, "w", { metaKey: true });
    case "window": await getCurrentWindow().close(); return true;
    case "resize": await getCurrentWindow().setSize(new LogicalSize(arg, value)); return true;
    case "edit": {
      const editor = draft()!;
      editor.focus();
      const detail = { bubbles: true, data: value, inputType: "insertText" };
      editor.dispatchEvent(new InputEvent("beforeinput", { ...detail, cancelable: true }));
      // React tracks the value assigned by its instance setter. Use the native
      // setter so the input event travels through the normal change handler.
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(editor, value);
      editor.dispatchEvent(new InputEvent("input", detail));
      editor.setSelectionRange(6, 13, "backward");
      editor.scrollTop = 96;
      const before = view();
      tabs()[arg].click();
      return { before, after: view() };
    }
    case "composition": {
      const editor = draft()!;
      editor.focus();
      editor.dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true, data: "片" }));
      try {
        key(editor, "Tab", { ctrlKey: true });
        const keyboard = selected();
        tabs()[arg].click();
        return { keyboard, click: selected(), focused: document.activeElement === editor };
      } finally {
        editor.dispatchEvent(new CompositionEvent("compositionend", { bubbles: true, data: "片" }));
      }
    }
    case "terminal": {
      const input = visible()!.querySelector<HTMLTextAreaElement>(".terminal-body:not([hidden]) .xterm-helper-textarea")!;
      input.focus();
      const focused = document.activeElement === input;
      const consumed = key(input, "Tab", { ctrlKey: true, shiftKey: !!arg });
      return { focused, consumed, ...view() };
    }
    case "rapid": {
      const initial = selected();
      const panels = Array.from(document.querySelectorAll(".project-view"));
      const ms = [];
      for (let i = 0; i < 20; i++) {
        const next = i % 2 ? initial : arg;
        const start = performance.now();
        tabs()[next].click();
        // Force layout after every commit. Hidden WebViews need not paint.
        const shown = visible();
        if (shown !== panels[next] || !shown?.offsetHeight || selected() !== next ||
          document.querySelectorAll('.project-view[aria-hidden="false"]').length !== 1 ||
          panels.some(p => (getComputedStyle(p).visibility === "visible") !== (p === shown)) ||
          shown.querySelector(".modal-backdrop, dialog[open], .cut-layout.is-native")) {
          throw new Error("Inconsistent project visibility on switch " + (i + 1));
        }
        ms.push(performance.now() - start);
      }
      return { ms, after: view() };
    }
    default: throw new Error("Unknown tab test " + operation);
  }
}
