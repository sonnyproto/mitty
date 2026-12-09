import { useEffect, useRef, useState } from "react";
import { Send, Square, Copy, Check, Terminal } from "lucide-react";
import { api } from "../api";

interface AgentMessage {
  id: string;
  role: "user" | "assistant" | "error";
  text: string;
}

interface AgentPanelProps {
  projectRoot: string | null;
  contextLabel: string;
  contextSummary: string;
}

export function AgentPanel({
  projectRoot,
  contextLabel,
  contextSummary,
}: AgentPanelProps) {
  const [cliAvailable, setCliAvailable] = useState<boolean | null>(null);
  const [messages, setMessages] = useState<AgentMessage[]>([]);
  const [input, setInput] = useState("");
  const [runningId, setRunningId] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const feedRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    api.checkAgentCli().then(setCliAvailable).catch(() => setCliAvailable(false));
  }, []);

  useEffect(() => {
    let active = true;
    const unlisteners: Array<() => void> = [];
    (async () => {
      const u1 = await api.onAgentChunk((ev) => {
        if (!active) return;
        setMessages((prev) =>
          prev.map((m) =>
            m.id === ev.runId ? { ...m, text: m.text + ev.text } : m
          )
        );
      });
      const u2 = await api.onAgentDone((ev) => {
        if (!active) return;
        setRunningId((curr) => (curr === ev.runId ? null : curr));
        if (!ev.ok && ev.error) {
          setMessages((prev) => [
            ...prev,
            { id: `err_${Date.now()}`, role: "error", text: ev.error! },
          ]);
        }
      });
      unlisteners.push(u1, u2);
    })();
    return () => {
      active = false;
      unlisteners.forEach((fn) => fn());
    };
  }, []);

  useEffect(() => {
    if (feedRef.current) {
      feedRef.current.scrollTop = feedRef.current.scrollHeight;
    }
  }, [messages]);

  const handleSend = async () => {
    const prompt = input.trim();
    if (!prompt || !projectRoot || runningId) return;
    const runId = `run_${Date.now()}`;
    setInput("");
    setRunningId(runId);
    setMessages((prev) => [
      ...prev,
      { id: `u_${runId}`, role: "user", text: prompt },
      { id: runId, role: "assistant", text: "" },
    ]);
    try {
      await api.runAgentPrompt(runId, prompt, contextSummary);
    } catch (err) {
      setRunningId(null);
      setMessages((prev) => [
        ...prev,
        { id: `err_${Date.now()}`, role: "error", text: String(err) },
      ]);
    }
  };

  const handleStop = () => {
    api.cancelAgent().catch(() => {});
    setRunningId(null);
  };

  const handleCopyPrompt = () => {
    const text = `[Mitty Context: ${contextLabel}]\n${contextSummary}\n\n${
      input.trim() || "Review the picked shots and cut.yaml in this project."
    }`;
    navigator.clipboard.writeText(text).then(() => {
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1500);
    });
  };

  return (
    <aside className="agent-panel">
      <div className="agent-header">
        <div className="agent-title">
          <Terminal size={13} />
          <span>Claude Code</span>
        </div>
        <span className={`agent-cli-dot${cliAvailable ? " ok" : ""}`}>
          {cliAvailable ? "CLI ready" : "External"}
        </span>
      </div>

      <div className="agent-context-bar">
        <span className="agent-ctx-pill" title={contextSummary}>
          @{contextLabel}
        </span>
        <button
          type="button"
          className="agent-copy-btn"
          onClick={handleCopyPrompt}
          title="Copy context prompt for external Claude Code terminal"
        >
          {copied ? <Check size={11} /> : <Copy size={11} />}
          <span>{copied ? "Copied" : "Copy"}</span>
        </button>
      </div>

      <div className="agent-feed" ref={feedRef}>
        {messages.length === 0 ? (
          <div className="agent-empty">
            <p>
              Ask Claude Code to organize shots, edit <code>.mitty/board.yaml</code>,
              or write J-cuts directly into <code>cut.yaml</code>.
            </p>
            <p className="agent-empty-sub">
              Mitty watches files live — any change appears on the light table
              immediately.
            </p>
          </div>
        ) : (
          messages.map((m) => (
            <div key={m.id} className={`agent-msg agent-msg-${m.role}`}>
              <pre>{m.text || (runningId === m.id ? "Thinking…" : "")}</pre>
            </div>
          ))
        )}
      </div>

      <div className="agent-composer">
        <textarea
          className="agent-input"
          rows={3}
          placeholder={
            projectRoot
              ? "Ask Claude Code… (Enter to send)"
              : "Open a project folder first"
          }
          disabled={!projectRoot}
          value={input}
          onChange={(e) => setInput(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.shiftKey) {
              e.preventDefault();
              handleSend();
            }
          }}
        />
        <div className="agent-composer-bar">
          <span className="agent-hint">Shift+Enter newline</span>
          {runningId ? (
            <button
              type="button"
              className="tb-btn"
              onClick={handleStop}
            >
              <Square size={11} fill="currentColor" />
              <span>Stop</span>
            </button>
          ) : (
            <button
              type="button"
              className="tb-btn tb-btn-ink"
              onClick={handleSend}
              disabled={!projectRoot || !input.trim()}
            >
              <Send size={11} />
              <span>Run</span>
            </button>
          )}
        </div>
      </div>
    </aside>
  );
}
