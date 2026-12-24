import { useLayoutEffect, useMemo, useRef, useState } from "react";
import { ImageOff, ImagePlus, Search, X } from "lucide-react";
import { thumbUrl } from "../api";
import { useEditing } from "../control";
import { folderOf, isReferenceImage } from "../library";
import type { Asset } from "../types";

export function Frame({ asset, path, preview }: { asset?: Asset; path: string | null; preview?: boolean }) {
  const source = asset && thumbUrl(asset.thumbFile);
  const [failed, setFailed] = useState<string | null>(null);
  if (source && failed !== source) {
    return <img src={source} alt={asset.name} loading={preview ? "eager" : "lazy"}
      draggable={false} onError={() => setFailed(source)} />;
  }
  if (asset && !source && asset.status !== "error") return <span>Preparing frame…</span>;
  return path ? <span title={path}><ImageOff size={18} />Frame unavailable</span>
    : <span><ImagePlus size={20} />{preview ? "No frame" : "Choose frame"}</span>;
}

export function useBoardDialog() {
  const ref = useRef<HTMLDialogElement>(null);
  useEditing(true);
  useLayoutEffect(() => {
    const panel = ref.current!;
    panel.showModal();
    return () => panel.close();
  }, []);
  return ref;
}

const scopes = ["All", "This act", "Characters", "Locations"] as const;

interface PickerProps {
  assets: Asset[];
  actRoot: string;
  current: string | null;
  label: string;
  choose: (path: string | null) => void;
  close: () => void;
}

export function FramePicker({ assets, actRoot, current, label, choose, close }: PickerProps) {
  const ref = useBoardDialog();
  const [scope, setScope] = useState<typeof scopes[number]>("All");
  const [query, setQuery] = useState("");
  const images = useMemo(() => {
    const frames = [];
    for (const asset of assets) {
      if (asset.mediaKind !== "image" || asset.referenceRejected) continue;
      if (asset.relPath.startsWith(actRoot)) {
        frames.push({ asset, group: "This act", owner: "This act" });
      } else if (isReferenceImage(asset)) {
        const owner = folderOf(asset.relPath)!;
        const group = owner.kind === "character" ? "Characters" : owner.kind === "location" ? "Locations" : "Other";
        frames.push({ asset, group, owner: owner.name });
      }
    }
    const collator = new Intl.Collator(undefined, { numeric: true });
    return frames.sort((a, b) =>
      Number(b.group === "This act") - Number(a.group === "This act") ||
      collator.compare(a.asset.relPath, b.asset.relPath));
  }, [assets, actRoot]);
  const terms = query.toLowerCase().trim().split(/\s+/);
  const results = images.filter(item => (scope === "All" || item.group === scope) &&
    terms.every(term => item.asset.relPath.toLowerCase().includes(term)));

  return <dialog className="board-picker" ref={ref} aria-label={"Choose frame for " + label}
    onCancel={e => { e.preventDefault(); close(); }} onKeyDown={e => e.stopPropagation()}>
    <header>
      <h2>{current ? "Replace frame" : "Choose frame"} · {label}</h2>
      <button className="tb-btn tb-icon" aria-label="Close frame picker" onClick={close}><X size={18} /></button>
    </header>
    <div className="board-sources">
      {scopes.map(value => <button key={value} className="tb-btn" aria-pressed={scope === value}
        onClick={() => setScope(value)}>{value}</button>)}
      <label className="search-wrap">
        <Search className="search-icon" size={14} />
        <input type="search" value={query} onChange={e => setQuery(e.target.value)} autoFocus
          className="search-input" aria-label="Search images" placeholder="Search images" />
      </label>
    </div>
    <div className="board-images" key={scope + query}>
      {!results.length && <p role="status">{images.length
        ? "No matching images. Try a different source or search."
        : "Import images in this act’s Generations tab or add Core images to the library."}</p>}
      {results.map(({ asset, owner }) =>
        <button key={asset.id} title={asset.relPath} aria-pressed={asset.relPath === current}
          onClick={() => choose(asset.relPath)}>
          <span className="board-frame"><Frame asset={asset} path={asset.relPath} /></span>
          <strong>{asset.name}</strong><small>{owner}</small>
        </button>)}
    </div>
    <footer>
      <span>{results.length} {results.length === 1 ? "image" : "images"} · This act and Core library images</span>
      {current && <button className="tb-btn" onClick={() => choose(null)}>Clear frame</button>}
    </footer>
  </dialog>;
}
