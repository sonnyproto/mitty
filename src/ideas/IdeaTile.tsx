import { memo } from "react";
import { AudioLines, FileWarning, GripHorizontal, Image, Play } from "lucide-react";
import { formatDuration } from "../api";
import { useProjectScope } from "../workspace/ProjectScope";
import type { Asset } from "../types";
import type { IdeaCard } from "./types";

function Media({ asset }: { asset?: Asset }) {
  const { thumbUrl } = useProjectScope();
  if (!asset || asset.status === "error") {
    return <div className="idea-missing" title={asset?.error ?? undefined}>
      <FileWarning size={23} />{asset ? "Preview unavailable" : "Media offline"}
    </div>;
  }
  if (asset.mediaKind === "audio") {
    return <div className="idea-audio">
      <AudioLines size={23} />
      <div aria-hidden="true">{asset.waveform?.map((level, i) =>
        <i key={i} style={{ height: Math.max(5, level * 100) + "%" }} />)}</div>
      <span>{formatDuration(asset.durationMs)}</span>
    </div>;
  }
  const url = thumbUrl(asset.thumbFile);
  return <>
    {url ? <img src={url} alt={asset.name} draggable={false} /> :
      <div className="idea-missing"><Image size={22} />Preparing preview…</div>}
    {asset.mediaKind === "video" && <span className="idea-video">
      <Play size={12} fill="currentColor" />{formatDuration(asset.durationMs)}
    </span>}
  </>;
}

interface Props {
  card: IdeaCard;
  asset?: Asset;
  active: boolean;
  editing: boolean;
  muted: boolean;
  disabled: boolean;
  changeText: (id: string, text: string) => void;
  stopEditing: () => void;
}

export const IdeaTile = memo(function IdeaTile({ card, asset, active, editing, muted,
  disabled, changeText, stopEditing }: Props) {
  const file = asset?.name ?? card.mediaPath?.split("/").at(-1);
  const label = file ?? (card.text.trim().slice(0, 52) || "New note");
  const { x, y, width, height } = card;
  return <article className={file ? "idea-tile idea-media" : "idea-tile idea-paper"}
    data-idea-card={card.id} data-asset-file={asset?.id} data-active={active} data-muted={muted}
    tabIndex={0} aria-label={label}
    title={editing ? undefined : file ? "Double-click to preview " + file : "Double-click to edit"}
    style={{ left: x, top: y, width, height, backgroundColor: file ? undefined : card.color || "#fff2bb" }}>
    {file ? <>
      <div className="idea-image"><Media asset={asset} /></div>
      <input aria-label={"Caption for " + file} type="text" title={file} placeholder={file}
        disabled={disabled} value={card.text} onChange={e => changeText(card.id, e.target.value)}
        onKeyDown={e => {
          if ((e.key === "Enter" || e.key === "Escape") && !e.nativeEvent.isComposing)
            e.currentTarget.closest("article")?.focus({ preventScroll: true });
        }} />
    </> : <>
      <GripHorizontal size={18} aria-hidden />
      {editing ? <textarea aria-label="Idea note" autoFocus placeholder="Write a note…" value={card.text}
        disabled={disabled} onBlur={stopEditing} onChange={e => changeText(card.id, e.target.value)}
        onKeyDown={e => {
          if (!e.nativeEvent.isComposing && (e.key === "Escape" || (e.key === "Enter" && (e.ctrlKey || e.metaKey))))
            e.currentTarget.closest("article")?.focus({ preventScroll: true });
        }} /> : <div className="idea-note-text">{card.text || <span>Double-click to write…</span>}</div>}
    </>}
    <div data-resize="" aria-hidden title="Drag to resize" />
  </article>;
});
