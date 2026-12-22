import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { ChevronDown, Clapperboard, Tags } from "lucide-react";
import { api } from "../api";
import { saving, useEditing } from "../control";
import { assignedEpisodes, UNTAGGED } from "../library";
import { folderLabel } from "../storyTree";
import type { EpisodeInfo, LocationTags, ProjectStructure } from "../types";
import "./LocationEpisodes.css";

// The sidebar is keyed by project root. Refresh and external folder changes
// replace structure, while the open dialog keeps a copy of its original tags.
export function useLocationTags(root: string, structure: ProjectStructure, enabled: boolean) {
  const [data, setData] = useState<LocationTags>();
  const [error, setError] = useState("");
  const [version, refresh] = useState(0);
  const request = useRef(0);
  useEffect(() => {
    if (!enabled) return;
    const seq = ++request.current;
    void api.locationTags(root).then(tags => {
      if (request.current !== seq) return;
      setData(tags);
      setError("");
    }).catch(reason => {
      if (request.current !== seq) return;
      setError(String(reason));
      setData(undefined);
    });
    return () => { request.current++; };
  }, [root, structure, enabled, version]);

  async function save(name: string, episodes: string[], previous: string[]) {
    const tags = await saving(api.locationTags(root, { name, episodes, previous }));
    request.current++;
    setData(tags);
    setError("");
  }
  return { data, error, save, retry: () => refresh(n => n + 1) };
}

type TagsState = ReturnType<typeof useLocationTags>;

export function LocationEpisodes({ tags, name, episodes, filter, change }: {
  tags: TagsState; name?: string; episodes: EpisodeInfo[]; filter: string; change: (id: string) => void;
}) {
  const [editing, setEditing] = useState<{ name: string; previous: string[] } | null>(null);
  const { data, error } = tags;
  const assigned = data && name ? assignedEpisodes(data, name) : [];
  const issue = error || (data && name && Object.hasOwn(data.errors, name) && data.errors[name]);
  const summary = assigned.map(id => folderLabel("episode", id)).join(", ");
  return <div className="location-episodes">
    <label className={filter ? "has-filter" : ""}>
      <Clapperboard size={14} />
      <select aria-label="Filter locations by episode" value={filter} disabled={!data}
        onChange={e => change(e.currentTarget.value)}>
        <option value="">All episodes</option>
        <option value={UNTAGGED}>Untagged</option>
        {episodes.map(ep => <option key={ep.id} value={ep.id}>{folderLabel("episode", ep.id)}</option>)}
      </select>
      <ChevronDown size={13} />
    </label>
    {name && <button type="button" className="location-tag-button" disabled={!data || !!issue}
      title={`Episode tags for ${name}${summary ? " · " + summary : ""}`} aria-haspopup="dialog"
      aria-label={`Episode tags for ${name}`} onClick={() => setEditing({ name, previous: assigned })}>
      <Tags size={14} />Episode tags
      <span>{!data || issue ? "—" : assigned.length > 1 ? `${assigned.length} episodes` : summary || "Untagged"}</span>
    </button>}
    {issue && <div className="tree-error" role="alert">{issue} <button type="button" onClick={tags.retry}>Retry</button></div>}
    {editing && <TagDialog {...editing} episodes={episodes} tags={tags} close={() => setEditing(null)} />}
  </div>;
}

function TagDialog({ name, previous, episodes, tags, close }: {
  name: string; previous: string[]; episodes: EpisodeInfo[]; tags: TagsState; close: () => void;
}) {
  const panel = useRef<HTMLDialogElement>(null);
  const [chosen, setChosen] = useState(previous);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const changed = previous.length !== chosen.length || previous.some(id => !chosen.includes(id));
  useEditing(true);
  useLayoutEffect(() => {
    const dialog = panel.current!;
    dialog.showModal();
    return () => dialog.close();
  }, []);

  async function submit() {
    if (!changed || pending) return;
    setPending(true);
    try {
      await tags.save(name, episodes.filter(ep => chosen.includes(ep.id)).map(ep => ep.id), previous);
      close();
    } catch (reason) {
      setPending(false);
      setError(String(reason));
      tags.retry();
    }
  }

  return <dialog className="location-tag-dialog" aria-labelledby="episode-tags-title" ref={panel}
    onKeyDown={e => e.stopPropagation()} onCancel={e => { e.preventDefault(); if (!pending) close(); }}>
    <form onSubmit={e => { e.preventDefault(); void submit(); }}>
      <h2 id="episode-tags-title">Episode tags</h2>
      <strong>{name}</strong>
      <p>Choose every episode that uses this location.</p>
      <div className="location-tag-list">
        {episodes.map(ep => <label key={ep.id}>
          <input type="checkbox" disabled={pending} checked={chosen.includes(ep.id)}
            onChange={e => setChosen(e.target.checked ? [...chosen, ep.id] : chosen.filter(id => id !== ep.id))} />
          {folderLabel("episode", ep.id)}
        </label>)}
      </div>
      {error && <p role="alert">{error}</p>}
      <footer>
        <button type="button" disabled={pending || !chosen.length} className="tb-btn" onClick={() => setChosen([])}>Clear all</button>
        <button type="button" disabled={pending} className="tb-btn" onClick={close}>Cancel</button>
        <button type="submit" disabled={pending || !changed} className="tb-btn tb-btn-ink">{pending ? "Saving…" : "Save"}</button>
      </footer>
    </form>
  </dialog>;
}
