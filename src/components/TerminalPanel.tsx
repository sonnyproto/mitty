import React, { useEffect, useRef, useState } from "react";
import { Terminal as XTerm, type ITheme } from "@xterm/xterm";
import { FitAddon } from "@xterm/addon-fit";
import "@xterm/xterm/css/xterm.css";
import { Terminal as TerminalIcon, Sun, Moon, RotateCcw } from "lucide-react";
import { api } from "../api";

interface TerminalPanelProps {
  projectRoot: string;
  visible: boolean;
}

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

const DARK_THEME: ITheme = {
  background: "#13151a",
  foreground: "#e8eaed",
  cursor: "#8ab4f8",
  cursorAccent: "#13151a",
  selectionBackground: "#3c4043",
  black: "#202124",
  red: "#f28b82",
  green: "#81c995",
  yellow: "#fdd663",
  blue: "#8ab4f8",
  magenta: "#d7aefb",
  cyan: "#78d9ec",
  white: "#e8eaed",
  brightBlack: "#80868b",
  brightRed: "#f6aea9",
  brightGreen: "#a8dab5",
  brightYellow: "#fde293",
  brightBlue: "#aecbfa",
  brightMagenta: "#e9d2fd",
  brightCyan: "#a1e4f2",
  brightWhite: "#ffffff",
};

const THEME_KEY = "mitty:term-dark";

export function TerminalPanel({ projectRoot, visible }: TerminalPanelProps) {
  const hostRef = useRef<HTMLDivElement | null>(null);
  const termRef = useRef<XTerm | null>(null);
  const fitRef = useRef<FitAddon | null>(null);
  const [dark, setDark] = useState<boolean>(() => {
    try {
      return localStorage.getItem(THEME_KEY) === "1";
    } catch {
      return false;
    }
  });
  const [width, setWidth] = useState(430);
  const [bootNonce, setBootNonce] = useState(0);

  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;

    const term = new XTerm({
      fontFamily: '"SF Mono", ui-monospace, Menlo, Monaco, Consolas, monospace',
      fontSize: 12.5,
      lineHeight: 1.38,
      cursorBlink: true,
      cursorStyle: "bar",
      scrollback: 4000,
      theme: dark ? DARK_THEME : LIGHT_THEME,
      allowProposedApi: false,
    });
    const fit = new FitAddon();
    term.loadAddon(fit);
    term.open(host);

    termRef.current = term;
    fitRef.current = fit;

    let active = true;
    const unlisteners: Array<() => void> = [];

    const fitAndResize = () => {
      try {
        fit.fit();
        if (term.cols > 0 && term.rows > 0) {
          api.ptyResize(term.cols, term.rows).catch(() => {});
        }
      } catch {
        // hidden or zero-sized
      }
    };

    (async () => {
      const u1 = await api.onPtyData((bytes) => {
        if (!active) return;
        term.write(new Uint8Array(bytes));
      });
      const u2 = await api.onPtyExit(() => {
        if (!active) return;
        term.writeln("\r\n\x1b[90m[shell exited]\x1b[0m");
      });
      unlisteners.push(u1, u2);

      requestAnimationFrame(() => {
        if (!active) return;
        try {
          fit.fit();
        } catch {
          // ignore
        }
        const cols = term.cols || 80;
        const rows = term.rows || 24;
        api.ptySpawn(cols, rows).catch((err) => {
          term.writeln(`\x1b[31mFailed to start terminal: ${String(err)}\x1b[0m`);
        });
      });
    })();

    const onDataDisposable = term.onData((data) => {
      api.ptyWrite(data).catch(() => {});
    });

    const ro = new ResizeObserver(() => {
      fitAndResize();
    });
    ro.observe(host);

    return () => {
      active = false;
      ro.disconnect();
      onDataDisposable.dispose();
      unlisteners.forEach((fn) => fn());
      api.ptyKill().catch(() => {});
      term.dispose();
      termRef.current = null;
      fitRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [projectRoot, bootNonce]);

  useEffect(() => {
    if (termRef.current) {
      termRef.current.options.theme = dark ? DARK_THEME : LIGHT_THEME;
    }
    try {
      localStorage.setItem(THEME_KEY, dark ? "1" : "0");
    } catch {
      // ignore
    }
  }, [dark]);

  useEffect(() => {
    if (!visible) return;
    const id = requestAnimationFrame(() => {
      try {
        fitRef.current?.fit();
        const t = termRef.current;
        if (t && t.cols > 0 && t.rows > 0) {
          api.ptyResize(t.cols, t.rows).catch(() => {});
          t.focus();
        }
      } catch {
        // ignore
      }
    });
    return () => cancelAnimationFrame(id);
  }, [visible, width]);

  const handleResizeDrag = (e: React.PointerEvent) => {
    e.preventDefault();
    const startX = e.clientX;
    const startW = width;
    const onMove = (ev: PointerEvent) => {
      const next = Math.min(780, Math.max(300, startW + (startX - ev.clientX)));
      setWidth(next);
    };
    const onUp = () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
    };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
  };

  return (
    <aside
      className={`terminal-panel${dark ? " is-dark" : ""}`}
      style={{
        width,
        display: visible ? "flex" : "none",
      }}
    >
      <div
        className="terminal-resize-grip"
        onPointerDown={handleResizeDrag}
        title="Drag to resize terminal"
      />

      <div className="terminal-header">
        <div className="agent-title">
          <TerminalIcon size={14} />
          <span>Terminal</span>
        </div>

        <div className="terminal-head-actions">
          <button
            type="button"
            className="term-icon-btn"
            onClick={() => setBootNonce((n) => n + 1)}
            title="Restart shell"
          >
            <RotateCcw size={13} />
          </button>
          <button
            type="button"
            className="term-icon-btn"
            onClick={() => setDark((d) => !d)}
            title={dark ? "Switch to light terminal" : "Switch to dark terminal"}
          >
            {dark ? <Sun size={13} /> : <Moon size={13} />}
          </button>
        </div>
      </div>

      <div className="terminal-body" ref={hostRef} />
    </aside>
  );
}
