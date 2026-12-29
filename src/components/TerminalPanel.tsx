import React, { useEffect, useId, useImperativeHandle, useLayoutEffect, useRef, useState } from "react";
import { ChevronDown, Plus, Terminal as TerminalIcon, X } from "lucide-react";
import { useProjectActive, useProjectScope } from "../workspace/ProjectScope";
import { tabShortcut } from "../workspace/projectTabs";
import { useEditing, type TerminalCommand, type TerminalControl, type TerminalState } from "../control";
import { TerminalSession, type Shell } from "./TerminalSession";

interface TerminalPanelProps {
  projectRoot: string;
  visible: boolean;
  onVisibleChange: (visible: boolean) => void;
  control: React.Ref<TerminalControl>;
}

const MAX_NAME = 64;
type Tab = { id: number; name: string };

export function TerminalPanel({ projectRoot, visible, onVisibleChange, control }: TerminalPanelProps) {
  const { api } = useProjectScope();
  const foreground = useProjectActive();
  const [tabs, setTabs] = useState<Tab[]>([{ id: 1, name: "Terminal 1" }]);
  const [activeTab, setActiveTab] = useState<number | null>(1);
  const [width, setWidth] = useState(430);
  const [renaming, setRenaming] = useState<number | null>(null);
  const [overflow, setOverflow] = useState(false);
  const [shells] = useState(() => new Map<number, Shell>());
  const nextId = useRef(2);
  const prefix = useId();
  const tabId = (id: number) => `${prefix}-tab-${id}`;
  const panelId = (id: number) => `${prefix}-panel-${id}`;
  const strip = useRef<HTMLDivElement>(null);
  const picker = useRef<HTMLLabelElement>(null);
  const navigating = useRef(false);
  useEditing(renaming !== null);

  const state = (items = tabs, selected = activeTab, shown = visible, size = width): TerminalState => ({
    visible: shown, width: size, activeTab: selected,
    tabs: items.map(t => ({ ...t, status: shells.get(t.id)?.status ?? "starting" })),
  });

  // The CLI addresses stable tab IDs, never strip positions, labels or native handles.
  const change = ({ mode, name, tab, width: size, input, enter }: Omit<TerminalCommand, "type">) => {
    if (name != null && mode !== "new" && mode !== "rename") throw new Error("--name requires new or rename");
    if (tab != null && mode !== "select" && mode !== "rename" && mode !== "close" && input == null) {
      throw new Error("--tab requires select, rename, close or --input");
    }
    if ((mode === "select" || mode === "close") && tab == null) throw new Error("specify --tab with a tab ID from list");
    if (mode === "list" && size != null) throw new Error("list cannot change the terminal width");
    if (mode === "list") return state();
    const title = name?.trim();
    if ((mode === "rename" || name != null) && (!title || title.length > MAX_NAME || /[\x00-\x1f\x7f]/.test(title))) {
      throw new Error(`terminal name must be 1–${MAX_NAME} characters on one line`);
    }
    const id = tab ?? activeTab;
    const index = tabs.findIndex(t => t.id === id);
    if (tab != null && index < 0) throw new Error("unknown terminal tab");
    if (input != null) {
      if (size != null || mode != null) throw new Error("send input separately from panel changes");
      const sessionId = id != null && shells.get(id)?.sessionId;
      if (!sessionId) throw new Error("terminal is not running");
      return api.ptyWrite(sessionId, input + (enter ? "\r" : ""));
    }

    let items = tabs;
    let selected = activeTab;
    let shown = visible;
    switch (mode) {
      case "show": shown = true; break;
      case "hide": shown = false; break;
      case "new":
        selected = nextId.current++;
        items = [...tabs, { id: selected, name: title ?? `Terminal ${selected}` }];
        shown = true;
        break;
      case "select":
        selected = id;
        shown = true;
        if (foreground && id === activeTab && id != null) shells.get(id)?.focus();
        break;
      case "rename":
        if (id == null) throw new Error("no active terminal tab");
        items = tabs.map(t => t.id === id ? { ...t, name: title! } : t);
        break;
      case "close":
        items = tabs.filter(t => t.id !== id);
        if (id === activeTab) selected = (items[index] ?? items[index - 1])?.id ?? null;
        break;
    }
    setTabs(items);
    setActiveTab(selected);
    if (size != null) setWidth(size);
    if (shown !== visible) onVisibleChange(shown);
    return state(items, selected, shown, size ?? width);
  };
  useImperativeHandle(control, () => ({ state, change }));

  useLayoutEffect(() => {
    if (!visible || !strip.current) return;
    const list = strip.current;
    const available = list.clientWidth + (picker.current?.offsetWidth ?? 0);
    const total = Array.from(list.children).reduce((sum, child) => sum + child.getBoundingClientRect().width, 0);
    setOverflow(total > available + 0.5);
    list.querySelector(".is-active")?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [activeTab, tabs, width, visible, overflow, renaming]);

  // Restoring a project alone should leave focus with the editor or tab strip.
  useEffect(() => {
    if (!foreground || !visible || activeTab == null) return;
    if (navigating.current) {
      strip.current?.querySelector<HTMLButtonElement>('[aria-selected="true"]')?.focus();
      navigating.current = false;
    } else {
      shells.get(activeTab)?.focus();
    }
  }, [activeTab, visible, shells]);

  const select = (tab: number) => change({ mode: "select", tab });
  const finishName = (tab: Tab, value: string) => {
    const name = value.trim();
    if (name && name !== tab.name) change({ mode: "rename", tab: tab.id, name });
    setRenaming(null);
  };

  const resizeOrigin = useRef(0);

  return (
    <aside
      className="terminal-panel"
      aria-label="Terminal"
      style={{ width, display: visible ? "flex" : "none" }}
      onKeyDown={e => { if (!tabShortcut(e.nativeEvent)) e.stopPropagation(); }}
    >
      <div className="terminal-resize-grip" title="Drag to resize terminal"
        onPointerDown={event => {
          event.preventDefault();
          event.currentTarget.setPointerCapture(event.pointerId);
          resizeOrigin.current = width + event.clientX;
        }}
        onPointerMove={event => {
          if (!foreground || !event.currentTarget.hasPointerCapture(event.pointerId)) return;
          setWidth(Math.min(780, Math.max(300, resizeOrigin.current - event.clientX)));
        }} />

      <div className="terminal-header">
        <div className="term-tabs" role="tablist" aria-label="Terminal tabs" ref={strip}>
          {tabs.map((tab, i) => (
            <div key={tab.id} className={`term-tab${tab.id === activeTab ? " is-active" : ""}`}>
              {renaming === tab.id ? (
                <input
                  id={tabId(tab.id)} className="term-rename"
                  aria-label="Rename terminal"
                  defaultValue={tab.name}
                  maxLength={MAX_NAME}
                  autoFocus
                  onFocus={e => e.currentTarget.select()}
                  onBlur={e => finishName(tab, e.currentTarget.value.replace(/[\x00-\x1f\x7f]/g, " "))}
                  onKeyDown={e => {
                    if (e.nativeEvent.isComposing || (e.key !== "Enter" && e.key !== "Escape")) return;
                    e.preventDefault();
                    const input = e.currentTarget;
                    if (e.key === "Escape") input.value = tab.name;
                    input.blur();
                    shells.get(tab.id)?.focus();
                  }}
                />
              ) : (
                <button
                  role="tab" type="button" className="term-label"
                  id={tabId(tab.id)} aria-controls={panelId(tab.id)}
                  aria-selected={tab.id === activeTab} tabIndex={tab.id === activeTab ? 0 : -1}
                  title={`${tab.name} · Double-click to rename`}
                  onClick={() => select(tab.id)}
                  onDoubleClick={() => setRenaming(tab.id)}
                  onKeyDown={e => {
                    if (e.key === "F2") { e.preventDefault(); setRenaming(tab.id); }
                    if (e.key === "ArrowLeft" || e.key === "ArrowRight") {
                      e.preventDefault();
                      if (tabs.length < 2) return;
                      navigating.current = true;
                      const step = e.key === "ArrowLeft" ? -1 : 1;
                      select(tabs[(i + step + tabs.length) % tabs.length].id);
                    }
                  }}
                >
                  <TerminalIcon size={13} aria-hidden />
                  <span>{tab.name}</span>
                </button>
              )}
              <button
                type="button" className="term-close" aria-label={`Close ${tab.name}`}
                title={`Close ${tab.name} and end its shell`}
                onClick={() => {
                  setRenaming(null);
                  change({ mode: "close", tab: tab.id });
                  if (activeTab !== null && tab.id !== activeTab) shells.get(activeTab)?.focus();
                }}
              >
                <X size={12} />
              </button>
            </div>
          ))}
        </div>
        {overflow && (
          <label ref={picker} className="term-icon-btn term-picker" title="All terminal tabs">
            <ChevronDown size={15} aria-hidden />
            <select aria-label="All terminal tabs" value={activeTab ?? ""} onChange={e => select(Number(e.target.value))}>
              {tabs.map(t => <option key={t.id} value={t.id}>{t.id} · {t.name}</option>)}
            </select>
          </label>
        )}
        <button type="button" className="term-icon-btn" aria-label="New terminal" title="New terminal"
          onClick={() => change({ mode: "new" })}>
          <Plus size={16} />
        </button>
      </div>
      {tabs.map(tab => (
        <TerminalSession key={tab.id} id={tab.id} projectRoot={projectRoot}
          tabId={tabId(tab.id)} panelId={panelId(tab.id)}
          active={visible && tab.id === activeTab} shells={shells} />
      ))}
      {!tabs.length && (
        <div className="term-empty">
          <button type="button" onClick={() => change({ mode: "new" })}>
            <Plus size={14} /> New terminal
          </button>
        </div>
      )}
    </aside>
  );
}
