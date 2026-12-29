import { useLayoutEffect, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { Check, ChevronDown, Clapperboard, Plus, X } from "lucide-react";
import { useBackdropClose } from "../backdropClose";
import { useEditing } from "../control";
import { folderLabel } from "../storyTree";
import type { EpisodeInfo } from "../types";
import { StoryNameField } from "./EpisodeTree";

interface Props {
  project: string;
  projectRoot: string;
  active: EpisodeInfo | null;
  episodes: EpisodeInfo[];
  choose: (episode: EpisodeInfo) => void;
  create: (name: string) => void;
}

export function EpisodeSwitcher({ project, projectRoot, active, episodes, choose, create }: Props) {
  const [mode, setMode] = useState<"switch" | "create" | null>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const dialog = useRef<HTMLDialogElement>(null);
  const open = mode !== null;
  const label = active ? folderLabel("episode", active.id) : "Choose episode";
  useEditing(open);

  useLayoutEffect(() => {
    if (!open) return;
    const panel = dialog.current!;
    const button = trigger.current;
    panel.showModal();
    panel.querySelector<HTMLButtonElement>('[aria-current="true"], .episode-new')?.focus();
    return () => {
      panel.close();
      button?.focus({ preventScroll: true });
    };
  }, [open]);

  // Release the modal editing guard before the app flushes outstanding saves.
  const close = () => flushSync(() => setMode(null));
  const backdrop = useBackdropClose(close);

  // Clips and groups are the whole structure until a second episode exists.
  if (episodes.length < 2) return <div className="sb-current-project is-static" title={projectRoot}><strong>{project}</strong></div>;
  return <>
    <button type="button" className="sb-current-project" ref={trigger}
      title={`Switch episode · ${projectRoot}`} aria-label={`Switch episode · ${project} · ${label}`}
      aria-haspopup="dialog" aria-expanded={open} onClick={() => setMode("switch")}>
      <strong>{project}</strong>
      <span>{label}</span>
      <ChevronDown size={17} aria-hidden />
    </button>
    {open && <dialog className="episode-switcher" ref={dialog} aria-labelledby="episode-switch-title"
      onCancel={e => { e.preventDefault(); close(); }}
      {...backdrop}
      onKeyDown={e => e.stopPropagation()}>
      <div className="episode-switch-content">
        <header>
          <div>
            <h2 id="episode-switch-title">{mode === "create" ? "New episode" : "Switch episode"}</h2>
            <div className="episode-project" title={projectRoot}>{project}</div>
          </div>
          <button type="button" className="tb-btn tb-icon" aria-label="Close" title="Close (Esc)" onClick={close}>
            <X size={17} />
          </button>
        </header>
        {mode === "create" ? (
          <StoryNameField modal edit={{}} siblings={episodes.map(ep => ep.id)} onCancel={close}
            onSave={name => { close(); create(name); }} />
        ) : <>
          {!!episodes.length && <div className="episode-choices" role="group" aria-label="Episodes"
            onKeyDown={e => {
              const items = Array.from(e.currentTarget.querySelectorAll("button"));
              const index = items.indexOf(document.activeElement as HTMLButtonElement);
              const next = e.key === "Home" ? 0 : e.key === "End" ? items.length - 1
                : e.key === "ArrowDown" ? (index + 1) % items.length
                : e.key === "ArrowUp" ? (index - 1 + items.length) % items.length : null;
              if (next === null) return;
              e.preventDefault();
              items[next].focus();
            }}>
            {episodes.map(ep => {
              const current = active?.id === ep.id;
              const name = folderLabel("episode", ep.id);
              return <button type="button" key={ep.id} title={name} aria-current={current}
                onClick={() => { close(); choose(ep); }}>
                <Clapperboard size={17} aria-hidden />
                <span>{name}</span>
                <small>{ep.acts.length} {ep.acts.length === 1 ? "clip" : "clips"}</small>
                {current && <Check size={17} aria-hidden />}
              </button>;
            })}
          </div>}
          <footer>
            <button type="button" className="tb-btn episode-new" onClick={() => setMode("create")}>
              <Plus size={15} aria-hidden /> New episode
            </button>
            <button type="button" className="tb-btn" onClick={close}>Cancel</button>
          </footer>
        </>}
      </div>
    </dialog>}
  </>;
}
