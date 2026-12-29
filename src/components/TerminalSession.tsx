import { useEffect, useRef } from "react";
import { Terminal as XTerm, type ITheme } from "@xterm/xterm";
import { FitAddon } from "@xterm/addon-fit";
import "@xterm/xterm/css/xterm.css";
import { useProjectScope } from "../workspace/ProjectScope";
import { tabShortcut } from "../workspace/projectTabs";
import type { TerminalTab } from "../control";

const LIGHT_THEME: ITheme = {
  background: "#ffffff",
  foreground: "#1f1f1f",
  cursor: "#0b57d0",
  cursorAccent: "#ffffff",
  selectionBackground: "#d3e3fd",
  black: "#1f1f1f",
  red: "#c5221f",
  green: "#137333",
  yellow: "#b06000",
  blue: "#0b57d0",
  magenta: "#8430ce",
  cyan: "#007b83",
  white: "#e8eaed",
  brightBlack: "#5f6368",
  brightRed: "#d93025",
  brightGreen: "#188038",
  brightYellow: "#e37400",
  brightBlue: "#1a73e8",
  brightMagenta: "#a142f4",
  brightCyan: "#129eaf",
  brightWhite: "#ffffff",
};

export interface Shell {
  status: TerminalTab["status"];
  sessionId?: string;
  focus: () => void;
}

interface Props {
  id: number;
  tabId: string;
  panelId: string;
  projectRoot: string;
  active: boolean;
  shells: Map<number, Shell>;
}

// Mount once per tab. Hiding a terminal must preserve both the PTY and xterm's
// scrollback, selection and partially typed command.
export function TerminalSession({ id, tabId, panelId, projectRoot, active, shells }: Props) {
  const { api } = useProjectScope();
  const hostRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const host = hostRef.current!;
    const term = new XTerm({
      fontFamily: '"SF Mono", ui-monospace, Menlo, Monaco, Consolas, monospace',
      fontSize: 12.5,
      lineHeight: 1.38,
      cursorBlink: true,
      cursorStyle: "bar",
      scrollback: 4000,
      theme: LIGHT_THEME,
    });
    const fit = new FitAddon();
    term.loadAddon(fit);
    term.attachCustomKeyEventHandler(event => !tabShortcut(event));
    term.open(host);
    const shell: Shell = { status: "starting", focus: () => term.focus() };
    shells.set(id, shell);
    let disposed = false;
    let pending = "";
    const release = () => {
      if (shell.sessionId) void api.ptyKill(shell.sessionId).catch(() => {});
      shell.sessionId = undefined;
    };
    const fitVisible = () => {
      if (!disposed && host.clientWidth && host.clientHeight) fit.fit();
    };
    const resize = () => {
      if (shell.sessionId) void api.ptyResize(shell.sessionId, term.cols, term.rows).catch(() => {});
    };
    const observer = new ResizeObserver(fitVisible);
    observer.observe(host);
    term.onResize(resize);
    const write = (data: string) => {
      if (shell.sessionId) void api.ptyWrite(shell.sessionId, data).catch(() => {});
      else if (shell.status === "starting") pending += data;
    };
    term.onData(write);
    const receive = (frame: ArrayBuffer) => {
      if (disposed) return;
      if (frame.byteLength) {
        term.write(new Uint8Array(frame));
      } else {
        shell.status = "exited";
        term.writeln("\r\n\x1b[90m[shell exited]\x1b[0m");
        release();
      }
    };

    // Skip StrictMode's throwaway mount without waiting on a visible window.
    queueMicrotask(async () => {
      if (disposed) return;
      fitVisible();
      const { cols, rows } = term;
      try {
        shell.sessionId = await api.ptySpawn(projectRoot, cols, rows, receive);
        if (disposed || shell.status === "exited") return release();
        shell.status = "running";
        if (term.cols !== cols || term.rows !== rows) resize();
        if (pending) write(pending);
        pending = "";
      } catch (err) {
        if (disposed) return;
        shell.status = "failed";
        term.writeln(`\x1b[31mFailed to start terminal: ${String(err)}\x1b[0m`);
      }
    });

    return () => {
      disposed = true;
      observer.disconnect();
      shells.delete(id);
      release();
      term.dispose();
    };
  }, [api, id, projectRoot, shells]);

  return (
    <div className="terminal-body" id={panelId} role="tabpanel"
      aria-labelledby={tabId} hidden={!active} ref={hostRef} />
  );
}
