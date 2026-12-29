import { useCallback, useEffect, useRef, useState } from "react";
import { useProjectScope } from "../workspace/ProjectScope";
import { useVideoPreview } from "../components/VideoPreview";
import type { Asset, Camera } from "../types";
import type { Project } from "../workspace/useProject";
import type { Navigation } from "../workspace/useNavigation";
import { IdeasCanvas } from "./IdeasCanvas";
import { CopyIdea, IdeaPreview, MediaBrowser } from "./IdeaDialogs";
import { useIdeaImport } from "./useIdeaImport";
import type { IdeaBoard } from "./types";

interface Props {
  project: Project;
  board: IdeaBoard;
  navigation: Navigation;
  browse: boolean;
  closeBrowser: () => void;
  cameras: Map<string, Camera>;
  busy: boolean;
  locked: boolean;
  setBusy: (busy: boolean) => void;
  setGesture: (active: boolean) => void;
}

export default function IdeasPage({ project, board, navigation, browse, closeBrowser, cameras,
  busy, locked, setBusy, setGesture }: Props) {
  const { api, saving } = useProjectScope();
  const { ideas, ideaAssets } = project;
  const stage = useRef<HTMLDivElement>(null);
  const [preview, setPreview] = useState<Asset | null>(null);
  const [promote, setPromote] = useState<Asset | null>(null);
  const [error, report] = useState("");
  const [message, setMessage] = useState("");
  const video = useVideoPreview(ideaAssets);
  const imports = useIdeaImport({ project, id: board.id, stage, cameras, locked, setBusy,
    report, resetSearch: () => navigation.setSearch("") });
  const onCamera = useCallback((camera: Camera) => { cameras.set(board.id, camera); }, [board.id, cameras]);
  useEffect(() => {
    if (!message) return;
    const timer = setTimeout(() => setMessage(""), 3200);
    return () => clearTimeout(timer);
  }, [message]);

  async function copy(dir: string, label: string) {
    if (!promote || busy) return;
    setPromote(null);
    setBusy(true);
    report("");
    try {
      const copied = await saving(api.importMediaFiles(dir, [project.projectRoot + "/" + promote.relPath]));
      if (!copied) throw new Error("Couldn't copy the selected file.");
      setMessage("Copied to " + label);
    } catch (error) { report(String(error)); }
    finally { setBusy(false); }
  }

  return <div className="ideas-stage" ref={stage}>
    <IdeasCanvas key={board.id} board={board} assets={ideaAssets}
      initialCamera={cameras.get(board.id)} onCamera={onCamera} onGesture={setGesture}
      query={navigation.search} busy={busy || ideas.snapshot().conflict}
      onChange={(updated, group) => {
        const current = ideas.snapshot().boards;
        ideas.edit(current.map(b => b === board ? updated : b), group);
      }}
      onImport={imports.pick} onPromote={setPromote}
      onPreview={asset => asset.mediaKind === "video" ? video.open(asset) : setPreview(asset)} />
    {imports.over && <div className="ideas-drop">Drop files to add to {board.name}</div>}
    {(busy || error || message) && <div className="ideas-toast" role={error ? "alert" : "status"}>
      {error || (busy ? "Copying media…" : message)}
      {error && <button type="button" onClick={() => report("")}>Dismiss</button>}
    </div>}
    {video.dialog}
    {preview && <IdeaPreview asset={ideaAssets.find(a => a.id === preview.id) ?? preview} close={() => setPreview(null)} />}
    {promote && <CopyIdea asset={promote} project={project} navigation={navigation} copy={copy} close={() => setPromote(null)} />}
    {browse && <MediaBrowser project={project} close={closeBrowser} add={imports.add} />}
  </div>;
}
