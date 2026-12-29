import { memo, type PointerEvent } from "react";
import { Clapperboard, Group, Pause, Play, Plus, Star, Volume2 } from "lucide-react";
import { seconds } from "../clipOutline";
import { folderLabel } from "../storyTree";
import { poolLabel, type PoolRow } from "../pool";
import { UNKNOWN_SEC, type BinSource } from "../sourceDrag";
import type { Shot } from "../shots";
import type { Asset, ClipRow } from "../types";
import { SourceShots } from "./SourceShots";

interface CutSourceBinProps {
  sources: Asset[];
  poolRows: Map<string, PoolRow>;
  search: string;
  setSearch: (value: string) => void;
  episodePool: boolean;
  /** Other clips that can play on this timeline. */
  clips: { name: string; source: string; row?: ClipRow }[];
  onInsert: (source: string) => void;
  onOpen: (name: string) => void;
  onPreviewClip: (name: string) => void;
  allVoices: boolean;
  setAllVoices: (all: boolean) => void;
  /** The source open in the monitor: an asset ID or a clip name. */
  current: string | null;
  /** Start of the one shot it plays. */
  currentShot: number | null;
  playing: boolean;
  onPreview: (asset: Asset, shot?: Shot) => void;
  /** Start dragging a row onto the timeline. A plain click never moves it. */
  onDrag: (event: PointerEvent, source: BinSource) => void;
  onAppend: (asset: Asset, shot?: Shot) => void;
  exportLabel: string;
}

export const CutSourceBin = memo(function CutSourceBin({ clips, onInsert, onOpen, onPreviewClip, poolRows, episodePool, search, setSearch, sources,
  allVoices, setAllVoices, current, currentShot, playing, onPreview, onDrag, onAppend, exportLabel }: CutSourceBinProps) {
  return (
    <div className="cut-bin cut-sources">
      <div className="cut-bin-head">
        <span>{episodePool ? "GENERATION POOL" : "PROJECT MEDIA"}</span>
        <span className="sb-count">{sources.length}</span>
      </div>
      <input className="layer-search" type="search" value={search} onChange={e => setSearch(e.target.value)}
        aria-label="Search cut sources" placeholder="Search #, title or tag" />
      <div className="bin-voice-filter" role="group" aria-label="Voices">
        <span>Voices</span>
        <button type="button" aria-pressed={!allVoices} onClick={() => setAllVoices(false)}>
          <Star size={11} fill="currentColor" aria-hidden />Picked
        </button>
        <button type="button" aria-pressed={allVoices} onClick={() => setAllVoices(true)}>All</button>
      </div>
      <div className="cut-bin-list">
        {!!clips.length && <div className="bin-clips" role="group" aria-label="Clips">
          {clips.map(({ name, source, row }) => {
            const label = folderLabel("act", name);
            const open = current === name, live = open && playing;
            const Icon = live ? Pause : row?.children.length ? Group : Clapperboard;
            const action = `${live ? "Pause" : "Play"} ${label}`;
            return <div className="source-row" key={name}>
              <button type="button" className={`cut-bin-item${open ? " is-open" : ""}`} aria-label={action}
                title={`${action} · Drag to the timeline · Double-click to open`}
                onPointerDown={event => onDrag(event, { asset: source, label, kind: "clip", durationSec: row?.durationSec || UNKNOWN_SEC })}
                onClick={event => { if (event.detail < 2) onPreviewClip(name); }} onDoubleClick={() => onOpen(name)}>
                <Icon className="bin-icon-video" size={14} aria-hidden />
                <span className="cut-bin-name">{label}</span>
                {!!row?.durationSec && <small>{seconds(row.durationSec)}</small>}
              </button>
              <button type="button" className="bin-plus" title={`Add ${label} to ${exportLabel}`} aria-label={`Add ${label} to ${exportLabel}`}
                onKeyDown={event => { if (event.repeat && event.key === "Enter") event.preventDefault(); }}
                onClick={event => {
                  if (event.detail) event.currentTarget.blur();
                  onInsert(source);
                }}>
                <Plus size={15} aria-hidden />
              </button>
            </div>;
          })}
        </div>}
        {!sources.length && !(clips.length && search.trim()) && <div className="cut-bin-empty">
          {search.trim() ? "No matching sources." : allVoices ? "Import a video or audio file into the Generation Pool."
            : "No shots or picked voices. Choose All to see every voice."}
        </div>}
        {sources.map(asset => {
          const row = poolRows.get(asset.id);
          const name = row ? poolLabel(row) : asset.name || asset.relPath.split("/").pop();
          const audio = asset.mediaKind === "audio";
          const open = current === asset.id && currentShot === null, live = open && playing;
          const action = `${live ? "Pause" : "Play"} ${audio ? "voice" : "video"}`;
          const pending = audio && !asset.audioFile;
          const error = pending && asset.status === "error" ? "Preview unavailable. Check the file and refresh." : null;
          return (
            <div className="source-row" key={asset.id} data-asset-file={asset.id}>
              <button type="button" className={`cut-bin-item${open ? " is-open" : ""}`}
                title={`${action} · ${asset.relPath}\nDrag to the timeline`} aria-label={`${action} ${name}`} disabled={pending}
                onPointerDown={event => onDrag(event, { asset: asset.id, label: name!, kind: audio ? "audio" : "video",
                  durationSec: asset.durationMs ? asset.durationMs / 1000 : UNKNOWN_SEC })}
                onClick={() => onPreview(asset)}>
                {live ? <Pause className={audio ? "bin-icon-audio" : "bin-icon-video"} size={13} fill="currentColor" aria-hidden />
                  : audio ? <Volume2 className="bin-icon-audio" size={15} aria-hidden />
                  : <Play className="bin-icon-video" size={13} fill="currentColor" aria-hidden />}
                <span className="cut-bin-name">{name}</span>
                {(!audio || allVoices) && asset.picked && <Star className="bin-star" aria-label="Picked"
                  size={11} fill="currentColor" />}
              </button>
              <button type="button" className="bin-plus" title={`Append ${asset.relPath} to ${exportLabel}`}
                aria-label={`Append ${name} to ${exportLabel}`}
                onKeyDown={event => { if (event.repeat && event.key === "Enter") event.preventDefault(); }}
                onClick={event => {
                  // Keep Space available for transport after a pointer click.
                  if (event.detail) event.currentTarget.blur();
                  onAppend(asset);
                }}>
                <Plus size={15} aria-hidden />
              </button>
              {(error || pending) && <span className="bin-message" role={error ? "alert" : "status"}>
                {error ?? "Preparing voice preview…"}
              </span>}
              {!audio && <SourceShots asset={asset} label={name!} current={current === asset.id ? currentShot : null}
                playing={playing} onPreview={onPreview} onDrag={onDrag} onAppend={onAppend} exportLabel={exportLabel} />}
            </div>
          );
        })}
      </div>
    </div>
  );
});
