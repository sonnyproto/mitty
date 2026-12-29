import { useId, useMemo, useState } from "react";
import { ChevronDown, Layers, Pencil } from "lucide-react";
import { formatDuration } from "../api";
import { useProjectDialog } from "./useProjectDialog";
import { poolLabel, type PoolCards, type PoolPatch, type PoolRow } from "../pool";
import { folderLabel } from "../storyTree";
import type { Asset } from "../types";
import "../styles/poolCard.css";

export type PoolCard = {
  row: PoolRow;
  versions: PoolRow[];
  matching: PoolCards["matching"];
  setVersion: PoolCards["setVersion"];
  openEditor: (row: PoolRow) => void;
};

// Index all versions once, independently of viewport culling and media playback.
export function usePoolCards(pool?: PoolCards) {
  const [editing, setEditing] = useState<PoolRow | null>(null);
  const cards = useMemo(() => {
    if (!pool) return;
    const groups = new Map<number, PoolRow[]>();
    const byId = new Map<string, PoolCard>();
    for (const row of pool.rows) {
      const versions = groups.get(row.group) ?? [];
      versions.push(row);
      groups.set(row.group, versions);
      byId.set(row.assetId, {
        row, versions, matching: pool.matching, setVersion: pool.setVersion, openEditor: setEditing,
      });
    }
    for (const versions of groups.values()) versions.sort((a, b) => a.version - b.version);
    return byId;
  }, [pool?.rows, pool?.matching, pool?.setVersion]);

  const editor = pool && editing && <PoolEditor pool={pool} row={editing} close={() => setEditing(null)} />;
  return { cards, editor };
}

function usage(row: PoolRow) {
  return row.usedIn.length ? "Used in " + row.usedIn.map(id => folderLabel("act", id)).join(", ") : "Unused";
}

export function PoolCaption({ card, asset }: { card: PoolCard; asset: Asset }) {
  const { row, versions, matching } = card;
  const label = poolLabel(row);
  const used = usage(row);
  const duration = formatDuration(asset.durationMs);
  return <div className="pool-caption">
    <div className="pool-caption-head">
      <button type="button" aria-haspopup="dialog" aria-label={`Edit generation ${label}`}
        title={`${label}\n${asset.relPath}\nEdit title, model and version stack`}
        onPointerDown={e => e.stopPropagation()} onClick={() => card.openEditor(row)}>
        <span>{label}</span><Pencil size={12} aria-hidden />
      </button>
      {versions.length > 1 && <label className="pool-versions" title={`Version ${row.version} · ${versions.length} in this pool`}
        onPointerDown={e => e.stopPropagation()}>
        <Layers size={12} aria-hidden />V{row.version}<ChevronDown size={12} aria-hidden />
        <select aria-label={`Switch version of ${label}`} value={row.assetId}
          onChange={event => card.setVersion(row.group, event.currentTarget.value)}>
          {versions.map(item => <option key={item.assetId} value={item.assetId} disabled={!matching.has(item.assetId)}>
            V{item.version} · {poolLabel(item)}{!matching.has(item.assetId) && " (filtered out)"}
          </option>)}
        </select>
      </label>}
    </div>
    <div className="pool-details">
      <span className="pool-model" title={row.model || "Unknown model"}>{row.model || "Unknown model"}</span>
      {duration && <span className="pool-duration">{duration}</span>}
      <span className={row.usedIn.length ? "pool-usage in-use" : "pool-usage"} title={used}>{used}</span>
    </div>
  </div>;
}

function PoolEditor({ pool, row, close }: { pool: PoolCards; row: PoolRow; close: () => void }) {
  const dialog = useProjectDialog({ selectInput: true });
  const id = useId();
  const [title, setTitle] = useState(row.title);
  const [model, setModel] = useState(row.model);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const { asset, current, stacks, models, stacked } = useMemo(() => {
    const assets = new Map(pool.assets.map(item => [item.id, item]));
    const asset = assets.get(row.assetId);
    const current = pool.rows.find(item => item.assetId === row.assetId);
    // A legacy stack can span several clip folders. Only present visible
    // representatives, even when its first version belongs to another clip.
    const leads = new Map<number, PoolRow>();
    for (const item of pool.rows) {
      if (assets.get(item.assetId)?.mediaKind !== asset?.mediaKind) continue;
      if (item.version < (leads.get(item.group)?.version ?? Infinity)) leads.set(item.group, item);
    }
    const stacks = [...leads.values()].sort((a, b) => a.number - b.number);
    const models = [...new Set(pool.rows.map(item => item.model).filter(Boolean))].sort();
    const stacked = pool.rows.some(item => item.group === row.group && item.assetId !== row.assetId);
    return { asset, current, stacks, models, stacked };
  }, [row, pool.rows, pool.assets]);
  // Keep standalone distinct from "stay in my stack" for the first version.
  // The backend detaches even V1 when it receives that generation's own number.
  const [originalGroup] = useState(() => stacked ? String(stacks.find(item => item.group === row.group)?.number ?? row.number) : "");
  const [group, setGroup] = useState(originalGroup);
  const patch: PoolPatch = {};
  if (title.trim() !== row.title) patch.title = title.trim();
  if (model.trim() !== row.model) patch.model = model.trim();
  if (group !== originalGroup) patch.group = group ? Number(group) : row.number;
  const unchanged = !Object.keys(patch).length;
  // A watcher may refresh usage or unrelated fields while the dialog is open.
  // Never resubmit a stale edit to a field that changed underneath the draft.
  const conflict = !asset || !current ||
    (patch.title != null && current.title !== row.title) ||
    (patch.model != null && current.model !== row.model) ||
    (patch.group != null && (current.group !== row.group || stacked !== !!originalGroup ||
      (group !== "" && !stacks.some(item => item.number === patch.group))));

  async function submit() {
    if (pending || unchanged || conflict) return;
    setPending(true);
    setError("");
    try {
      await pool.edit(row.assetId, patch);
      close();
    } catch (reason) {
      setPending(false);
      setError(String(reason));
    }
  }

  return <dialog ref={dialog} className="image-tag-editor pool-editor" aria-labelledby={id}
    onKeyDown={e => e.stopPropagation()} onCancel={e => { e.preventDefault(); if (!pending) close(); }}>
    <form onSubmit={e => { e.preventDefault(); void submit(); }}>
      <h2 id={id}>Edit generation #{String(row.number).padStart(3, "0")}</h2>
      <p title={asset?.relPath}>{asset?.name}</p>
      <label>Title
        <input value={title} placeholder="Use file name" disabled={pending} onChange={e => setTitle(e.target.value)} />
      </label>
      <label>Model
        <input value={model} placeholder="Optional" list={id + "-models"} disabled={pending}
          onChange={e => setModel(e.target.value)} />
      </label>
      <datalist id={id + "-models"}>{models.map(name => <option key={name} value={name} />)}</datalist>
      <label>Version stack
        <select value={group} disabled={pending} onChange={e => setGroup(e.target.value)}>
          <option value="">{originalGroup ? "Detach from stack" : "Standalone"}</option>
          {stacks.map(item => (item.assetId !== row.assetId || stacked) &&
            <option key={item.assetId} value={item.number}>{poolLabel(item)}</option>)}
        </select>
      </label>
      <p>{usage(current ?? row)}</p>
      {!pending && conflict
        ? <p role="alert">This generation or stack changed. Reopen the editor to review the latest details.</p>
        : error && <p role="alert">{error}</p>}
      <footer>
        <button className="tb-btn" type="button" disabled={pending} onClick={close}>Cancel</button>
        <button className="tb-btn tb-btn-ink" type="submit" disabled={pending || unchanged || conflict}>
          {pending ? "Saving…" : "Save"}
        </button>
      </footer>
    </form>
  </dialog>;
}
