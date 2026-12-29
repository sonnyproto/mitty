import { useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import { ChevronDown, Plus, Tags, X } from "lucide-react";
import { useEditing } from "../control";
import { imageTagOptions, readTagRows, sameTags, type ImageTag } from "../imageTags";
import type { Asset, AssetTags } from "../types";

export function ImageTagFilter({ options, active, change, pool = false }: {
  options: Map<string, string[]>;
  active: ImageTag | null;
  change: (tag: ImageTag | null) => void;
  pool?: boolean;
}) {
  if (!options.size && !active) return null;
  const selected = active?.join("=") ?? "";
  const label = pool ? "Filter generations by tag" : "Filter images by tag";
  const clear = pool ? "Clear tag filter" : "Clear image tag filter";
  return <div className={`image-tag-filter${active ? " is-active" : ""}`}>
    <label title={selected || label}>
      <Tags size={14} aria-hidden />
      <span>{selected || (pool ? "Tags" : "Image tags")}</span>
      <ChevronDown size={13} aria-hidden />
      <select aria-label={label} value={selected} onChange={event => {
        const text = event.currentTarget.value;
        const separator = text.indexOf("=");
        change(text ? [text.slice(0, separator), text.slice(separator + 1)] : null);
      }}>
        <option value="">{pool ? "All tags" : "All image tags"}</option>
        {active && !options.get(active[0])?.includes(active[1]) &&
          <option value={selected}>{selected} (0)</option>}
        {[...options].map(([key, values]) => <optgroup key={key} label={key}>
          {values.map(value => <option key={value} value={`${key}=${value}`}>{value}</option>)}
        </optgroup>)}
      </select>
    </label>
    {active && <button type="button" aria-label={clear} title={clear}
      onClick={() => change(null)}><X size={14} aria-hidden /></button>}
  </div>;
}

export function ImageTagList({ tags, className, pool }: { tags: ImageTag[]; className: string; pool?: boolean }) {
  if (!tags.length) return null;
  return <div className={className} aria-label={pool ? "Generation tags" : "Image tags"} role="list" tabIndex={0}>
    {tags.map(([key, value]) => <span key={key} role="listitem"><b>{key}</b>={value}</span>)}
  </div>;
}

export function PreviewTags({ image, edit }: { image: Asset; edit: (image: Asset) => void }) {
  const tags = Object.entries(image.tags);
  return <div className="preview-tags">
    <ImageTagList key={image.id} className="preview-tag-list" tags={tags} />
    <button type="button" aria-haspopup="dialog" onClick={() => edit(image)}>
      <Tags size={15} aria-hidden />{tags.length ? "Edit tags" : "Add tags"}
    </button>
  </div>;
}

export function ImageTagEditor({ image, assets, save, close, pool = false }: {
  image: Asset;
  assets: Asset[];
  save: (image: Asset, tags: AssetTags) => Promise<void>;
  close: () => void;
  pool?: boolean;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const id = useId();
  const suggestions = useMemo(() => imageTagOptions(assets, pool), [assets, pool]);
  const [rows, setRows] = useState(() => {
    const entries = Object.entries(image.tags).map(([key, value], id) => ({ id, key, value }));
    return entries.length ? entries : [{ id: 0, key: "", value: "" }];
  });
  const nextId = useRef(rows.length);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const draft = readTagRows(rows);
  const unchanged = draft.tags && sameTags(image.tags, draft.tags);
  useEditing(true);
  useLayoutEffect(() => {
    const panel = dialog.current!;
    panel.showModal();
    return () => panel.close();
  }, []);

  function update(index: number, field: "key" | "value", text: string) {
    setError("");
    setRows(rows.map((row, i) => i === index ? { ...row, [field]: text } : row));
  }

  async function submit() {
    if (pending || unchanged) return;
    if (!draft.tags) return setError(draft.error);
    setPending(true);
    try {
      // Keep the original snapshot even if a watcher updated this image during editing.
      await save(image, draft.tags);
      close();
    } catch (reason) {
      setPending(false);
      setError(String(reason));
    }
  }

  return <dialog className="image-tag-editor" ref={dialog} aria-labelledby={id}
    onKeyDown={e => e.stopPropagation()} onCancel={e => { e.preventDefault(); if (!pending) close(); }}>
    <form onSubmit={e => { e.preventDefault(); void submit(); }}>
      <h2 id={id}>{pool ? "Generation tags" : "Image tags"}</h2>
      <p title={image.relPath}>{image.name}</p>
      <datalist id={id + "-keys"}>
        {[...suggestions.keys()].map(key => <option key={key} value={key} />)}
      </datalist>
      <div className="image-tag-rows">
        {rows.map((row, index) => {
          const values = suggestions.get(row.key.trim());
          const list = `${id}-values-${row.id}`;
          return <div key={row.id}>
            <input aria-label={`Tag key ${index + 1}`} placeholder="Key" spellCheck={false} disabled={pending}
              list={id + "-keys"} value={row.key} onChange={e => update(index, "key", e.target.value)} />
            <span aria-hidden>=</span>
            <input aria-label={`Tag value ${index + 1}`} placeholder="Value" spellCheck={false} disabled={pending}
              list={values ? list : undefined} value={row.value} onChange={e => update(index, "value", e.target.value)} />
            {values && <datalist id={list}>{values.map(value => <option key={value} value={value} />)}</datalist>}
            <button className="tb-btn tb-icon" type="button" aria-label={`Remove tag ${index + 1}`}
              title="Remove tag" disabled={pending} onClick={() => {
                setRows(rows.filter(r => r !== row));
                setError("");
              }}><X size={16} aria-hidden /></button>
          </div>;
        })}
        {!rows.length && <p>Save to remove all tags from this {pool ? "generation" : "image"}.</p>}
      </div>
      {error && <p role="alert">{error}</p>}
      <footer>
        <button className="tb-btn" type="button" disabled={pending} onClick={() => {
          setRows([...rows, { id: nextId.current++, key: "", value: "" }]);
          setError("");
          requestAnimationFrame(() => dialog.current?.querySelector<HTMLInputElement>(".image-tag-rows > div:last-child input")?.focus());
        }}><Plus size={15} aria-hidden />Add tag</button>
        <button className="tb-btn" type="button" disabled={pending} onClick={close}>Cancel</button>
        <button className="tb-btn tb-btn-ink" type="submit" disabled={pending || unchanged}>
          {pending ? "Saving…" : "Save"}
        </button>
      </footer>
    </form>
  </dialog>;
}
