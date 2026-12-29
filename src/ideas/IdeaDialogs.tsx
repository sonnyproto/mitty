import { useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { AudioLines, FileImage, Play, X } from "lucide-react";
import { useProjectActive, useProjectScope } from "../workspace/ProjectScope";
import { useDialogMedia } from "../components/VideoPreview";
import { actPath, folderLabel } from "../storyTree";
import type { Asset } from "../types";
import type { Project } from "../workspace/useProject";
import type { Navigation } from "../workspace/useNavigation";

function Dialog({ title, close, children, variant }: {
  title: string; close: () => void; children: ReactNode; variant: string;
}) {
  const label = useId();
  const foreground = useProjectActive();
  const ref = useRef<HTMLDialogElement>(null);
  useLayoutEffect(() => {
    if (!foreground) return;
    const panel = ref.current!;
    panel.showModal();
    return () => panel.close();
  }, [foreground]);
  return <dialog ref={ref} className={"ideas-dialog " + variant} aria-labelledby={label}
    onCancel={e => { e.preventDefault(); close(); }}>
    <header><h2 id={label} title={title}>{title}</h2>
      <button className="tb-btn tb-icon" type="button" title="Close" aria-label="Close" onClick={close}><X size={16} /></button>
    </header>
    {children}
  </dialog>;
}

function AudioPreview({ id, src }: { id: string; src: string }) {
  const player = useRef<HTMLAudioElement>(null);
  const { failed, blocked } = useDialogMedia(player, src);
  return <>
    <audio data-asset-file={id} controls ref={player} />
    {failed ? <p role="alert">Unable to play the audio file.</p>
      : blocked && <p role="status">Press Play to start the audio.</p>}
  </>;
}

export function IdeaPreview({ asset, close }: { asset: Asset; close: () => void }) {
  const { api, audioUrl, thumbUrl } = useProjectScope();
  const [full, setFull] = useState<string | null>(null);
  const [error, setError] = useState("");
  useEffect(() => {
    if (asset.mediaKind !== "image") return;
    let active = true;
    api.layerImage(asset.relPath).then(name => {
      if (active) setFull(thumbUrl(name));
    }).catch(err => { if (active) setError(String(err)); });
    return () => { active = false; };
  }, [api, thumbUrl, asset.mediaKind, asset.relPath, asset.mtimeMs]);
  const image = full ?? thumbUrl(asset.thumbFile);
  const audio = audioUrl(asset.audioFile);
  return <Dialog title={asset.name} close={close} variant="ideas-preview">
    {asset.mediaKind === "image" && image ? <img data-asset-file={asset.id} src={image} alt={asset.name} /> :
      audio ? <AudioPreview key={audio} id={asset.id} src={audio} /> : !error && !asset.error && <p>Preparing preview…</p>}
    {(asset.error || error) && <p role="alert">{asset.error || error}</p>}
  </Dialog>;
}

export function MediaBrowser({ project, close, add }: {
  project: Project; close: () => void; add: (asset: Asset, fromProject: boolean) => void;
}) {
  const { thumbUrl } = useProjectScope();
  const [fromProject, setFromProject] = useState(!project.ideaAssets.length);
  const [query, setQuery] = useState("");
  const source = fromProject ? project.assets : project.ideaAssets;
  const match = query.toLowerCase().trim();
  const files = source.filter(a => !match || a.relPath.toLowerCase().includes(match));
  return <Dialog title="Add to idea bank" close={close} variant="ideas-browser">
    <div className="ideas-sources">
      <div className="seg-tabs">
        {["Ideas media", "Project media"].map((label, i) =>
          <button type="button" key={label} aria-pressed={fromProject === !!i} onClick={() => setFromProject(!!i)}
            className={"seg-tab" + (fromProject === !!i ? " is-active" : "")}>{label}</button>)}
      </div>
      <input type="search" aria-label="Find a file" placeholder="Find a file…" value={query}
        onChange={e => setQuery(e.target.value)} />
    </div>
    <p>{fromProject ? "Select a file to copy it into Ideas. The original stays in place." :
      "Select a file to add it to this idea bank. You can reuse it in other Idea Banks."}</p>
    {files.length ? <div className="ideas-file-grid">{files.map(a => {
      const src = thumbUrl(a.thumbFile);
      return <button type="button" key={a.id} data-asset-file={a.id} onClick={() => { close(); add(a, fromProject); }} title={a.relPath}>
        <div>{src ? <img src={src} alt="" loading="lazy" /> :
          a.mediaKind === "audio" ? <AudioLines size={25} /> : <FileImage size={25} />}
          {a.mediaKind === "video" && <Play size={16} />}</div>
        <span>{a.name}</span>
      </button>;
    })}</div> : <div className="sb-empty-hint">{match ? "No matching files" : "No files here yet"}</div>}
  </Dialog>;
}

export function CopyIdea({ asset, close, project, navigation, copy }: {
  asset: Asset; close: () => void; project: Project; navigation: Navigation; copy: (dir: string, label: string) => void;
}) {
  const { characters, locations, episodes } = project.structure;
  const [type, setType] = useState("pool");
  const [episodeId, setEpisode] = useState(navigation.activeEpisode?.id);
  const [choice, setChoice] = useState(navigation.archiveTargetAct);
  const episode = episodes.find(e => e.id === episodeId) ?? episodes[0];
  const pool = type === "pool";
  const options = pool ? episode?.acts ?? [] : type === "characters" ? characters : locations;
  const target = options.includes(choice) ? choice : options[0];
  const destination = pool && episode && target ? actPath(episode, target) + "generations" : "assets/" + type + "/" + target;
  const label = pool && episode && target ? (episodes.length > 1 ? folderLabel("episode", episode.id) + " / " : "") + folderLabel("act", target) + " / Generation Pool" : target;
  return <Dialog title="Copy to project" close={close} variant="ideas-copy">
    <p>{asset.name}</p>
    <label>Destination<select value={type} onChange={e => { setType(e.target.value); setChoice(""); }}>
      <option value="pool">Generation Pool</option>
      <option value="characters">Characters</option>
      <option value="locations">Locations</option>
    </select></label>
    {pool && episode && episodes.length > 1 && <label>Episode<select value={episode.id} onChange={e => { setEpisode(e.target.value); setChoice(""); }}>
      {episodes.map(e => <option key={e.id} value={e.id}>{folderLabel("episode", e.id)}</option>)}
    </select></label>}
    {target ? <label>{pool ? "Clip" : type === "characters" ? "Character" : "Location"}
      <select value={target} onChange={e => setChoice(e.target.value)}>
        {options.map(name => <option key={name} value={name}>{pool ? folderLabel("act", name) : name}</option>)}
      </select></label> : <p>Create a destination in the project first.</p>}
    <p>{!pool && asset.mediaKind === "image" ? "The copy becomes a Core reference. " : ""}The original stays in Ideas.</p>
    <footer><button className="tb-btn" type="button" onClick={close}>Cancel</button>
      <button className="tb-btn tb-btn-ink" type="button" disabled={!target} onClick={() => copy(destination, label)}>Copy file</button>
    </footer>
  </Dialog>;
}
