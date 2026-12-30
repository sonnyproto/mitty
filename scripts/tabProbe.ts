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
    storyboard: !!current?.querySelector(".storyboard-page .storyboard"), focus: document.activeElement?.className,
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

function clipButton(name: string) {
  const selector = `.tree-act[data-clip-name="${CSS.escape(name)}"] > .sb-item-row > .tree-toggle`;
  const button = clipTree()?.querySelector<HTMLButtonElement>(selector);
  if (!button) throw new Error("Missing clip row for " + name);
  return button;
}

function dragBetween(source: HTMLButtonElement, target: HTMLButtonElement, position: "before" | "inside" | "after") {
  source.scrollIntoView({ block: "nearest" });
  target.scrollIntoView({ block: "nearest" });
  // A captured mouse keeps dispatching to the original button over the drop target.
  function pointer(type: string, rect: DOMRect, fraction: number) {
    if (!rect.width || !rect.height) throw new Error("Clip drag requires a visible row");
    source.dispatchEvent(new PointerEvent(type, {
      pointerId: 17, pointerType: "mouse", isPrimary: true, button: 0, buttons: type === "pointerup" ? 0 : 1,
      clientX: rect.left + rect.width / 2, clientY: rect.top + rect.height * fraction, bubbles: true, cancelable: true,
    }));
  }
  const fraction = { before: 0.125, inside: 0.5, after: 0.875 }[position];
  pointer("pointerdown", source.getBoundingClientRect(), 0.5);
  pointer("pointermove", target.getBoundingClientRect(), fraction);
  pointer("pointerup", target.getBoundingClientRect(), fraction);
  return true;
}

function captionName(el: HTMLElement) {
  const label = el.getAttribute("aria-label");
  if (label) return label;
  const copy = el.cloneNode(true) as HTMLElement;
  copy.querySelector("small")?.remove();
  return copy.textContent?.trim();
}

export async function tabProbe(query: string) {
  const [operation, arg, value] = JSON.parse(query.slice("tabtest:".length));
  switch (operation) {
    case "view": return view();
    case "captions": {
      const panel = visible()!;
      const lines = [...panel.querySelectorAll<HTMLElement>(".cut-monitor-frame .subtitle-line")];
      const lane = [...panel.querySelectorAll<HTMLElement>(".tl-clip-s1")];
      const outputs = [...panel.querySelectorAll<HTMLInputElement>(".cc-popup input:checked")];
      return {
        lines: lines.sort((a, b) => a.getBoundingClientRect().top - b.getBoundingClientRect().top).map(el => el.textContent),
        lane: lane.map(el => el.dataset.laneId),
        outputs: outputs.map(captionName),
        toast: panel.querySelector(".cut-toast")?.textContent,
        error: panel.querySelector('.cc-manager [role="alert"]')?.textContent,
      };
    }
    case "captionClick": {
      const controls = visible()!.querySelectorAll<HTMLElement>(
        ".cc-toggle, .export-scope, .cc-popup button, .cc-popup input, .cc-manager button"
      );
      const button = [...controls].find(el => !el.matches(":disabled") && captionName(el) === arg);
      button?.click();
      return !!button;
    }
    case "captionField": {
      const labels = visible()!.querySelectorAll<HTMLLabelElement>(".cc-manager label");
      const field = [...labels].find(label => label.firstChild?.textContent?.trim() === arg)?.control;
      if (field instanceof HTMLSelectElement) {
        field.value = value;
        if (field.value !== value) throw new Error("No subtitle choice " + value);
        field.dispatchEvent(new Event("change", { bubbles: true }));
      } else if (field instanceof HTMLInputElement) {
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(field, value);
        field.dispatchEvent(new Event("input", { bubbles: true }));
      } else return false;
      return true;
    }
    case "clipTree": {
      const tree = clipTree();
      if (!tree) return null;
      const pages = Array.from(tree.querySelectorAll(".tree-page .sb-item-label"), node => node.textContent?.trim());
      return {
        main: clipRows(tree, false).map(clipLabel), archived: clipRows(tree, true).map(clipLabel),
        expanded: tree.querySelector(".tree-archive-toggle")?.getAttribute("aria-expanded"),
        episode: !!tree.querySelector(".tree-episode"), draft: pages.includes("Draft"),
        storyboard: pages.includes("Storyboard"), description: pages.includes("Description"),
      };
    }
    case "outline": {
      const rows = clipTree()!.querySelectorAll<HTMLElement>(".tree-active-clips .tree-act[data-clip-name]");
      return Array.from(rows, row => {
        const pages = Array.from(row.querySelectorAll<HTMLButtonElement>(":scope > .tree-children > .tree-page:not(.tree-ungroup)"));
        return {
          name: row.dataset.clipName,
          parent: row.parentElement?.closest<HTMLElement>(".tree-act")?.dataset.clipName ?? null,
          pages: pages.map(clipLabel),
          current: pages.filter(page => page.getAttribute("aria-current") === "page").map(clipLabel),
        };
      });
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
    case "dragClip": {
      const tree = clipTree()!;
      const source = clipRows(tree, !value).find(button => clipLabel(button) === arg);
      const target = tree.querySelector<HTMLButtonElement>(value ? ".tree-archive-toggle" : ".tree-new-clip");
      if (!source || !target) throw new Error("Missing archive drag source or target for " + arg);
      return dragBetween(source, target, "inside");
    }
    case "timelineChildren": {
      const items = visible()!.querySelectorAll<HTMLElement>('.tl-track[data-track="v1"] [data-nested]');
      return [...items].sort((a,b) => a.offsetLeft - b.offsetLeft).map(node => node.dataset.nested);
    }
    case "sortChild": {
      const item = (name: string) => visible()!.querySelector<HTMLElement>(
        `.tl-track[data-track="v1"] [data-nested="${CSS.escape(name)}"]`)!;
      const source = item(arg);
      const target = item(value);
      const dispatch = (type: string, element: HTMLElement, fraction: number) => {
        const rect = element.getBoundingClientRect();
        source.dispatchEvent(new PointerEvent(type, { pointerId: 19, pointerType: "mouse", isPrimary: true,
          bubbles: true, button: 0, buttons: type === "pointerup" ? 0 : 1,
          clientX: rect.left + rect.width * fraction, clientY: rect.top + rect.height / 2 }));
      };
      dispatch("pointerdown", source, .4);
      dispatch("pointermove", target, .8);
      dispatch("pointerup", target, .8);
      return true;
    }
    case "liftClip": return dragBetween(clipButton(arg), clipTree()!.querySelector<HTMLButtonElement>(".tree-new-clip")!, "inside");
    case "dropClip": return dragBetween(clipButton(arg), clipButton(value.target), value.position);
    case "expandClip": {
      const button = clipButton(arg);
      if (button.getAttribute("aria-expanded") !== "true") button.click();
      return true;
    }
    case "clipMenu": {
      const button = clipButton(arg);
      button.scrollIntoView({ block: "nearest" });
      const rect = button.getBoundingClientRect();
      button.dispatchEvent(new MouseEvent("contextmenu", {
        bubbles: true, cancelable: true, button: 2, clientX: rect.left + rect.width / 2, clientY: rect.top + rect.height / 2,
      }));
      return true;
    }
    case "chooseClipAction": {
      const action = Array.from(visible()!.querySelectorAll("button")).find(b => b.textContent?.trim() === arg);
      action?.click();
      return !!action;
    }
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
