import { Star } from "lucide-react";
import type { Media } from "../workspace/useMedia";
import type { Navigation } from "../workspace/useNavigation";
import { folderLabel } from "../storyTree";

const filters = ["all", "favorites", "unused"] as const;
const filterLabels = { all: "All", favorites: "Favorites", unused: "Unused" };

export function PoolControls({ pool, navigation }: { pool: Media["pool"]; navigation: Navigation }) {
  const { nav, activeEpisode, archiveTargetAct, setArchiveTargetAct } = navigation;
  return <div className="seg-tabs library-views pool-controls" role="group" aria-label="Generation Pool" ref={pool.controls}>
    {filters.map(key =>
      <button key={key} type="button" className={`seg-tab${key === pool.filter ? " is-active" : ""}`}
        aria-pressed={key === pool.filter} onClick={() => pool.setFilter(key)}>
        {key === "favorites" && <Star size={13} aria-hidden />}
        {filterLabels[key]}
        <span>{pool.counts[key]}</span>
      </button>)}
    <select className="pool-filter-menu" aria-label="Generation filter" value={pool.filter}
      onChange={e => pool.setFilter(e.target.value as typeof pool.filter)}>
      {filters.map(key => <option key={key} value={key}>{filterLabels[key]} ({pool.counts[key]})</option>)}
    </select>
    <select aria-label="Media type" value={pool.kind}
      onChange={e => pool.setKind(e.target.value as typeof pool.kind)}>
      <option value="all">All media</option>
      <option value="video">Video</option>
      <option value="image">Images</option>
      <option value="audio">Audio</option>
    </select>
    <label className="pool-sort" title="Choose Manual to restore your layout and drag cards">
      <span>Sort by</span>
      <select value={pool.sort} aria-label="Sort by" onChange={e => pool.setSort(e.target.value as typeof pool.sort)}>
        <option value="manual">Manual</option>
        <option value="kind">Kind</option>
        <option value="name">Name</option>
        <option value="number">Number</option>
      </select>
    </label>
    {nav.kind === "pool" && !nav.act && !!activeEpisode?.acts.length && <label title="Use the arrow on a card to move the file to this clip">
      <span>Move to</span>
      <select value={archiveTargetAct} onChange={e => setArchiveTargetAct(e.target.value)} aria-label="Destination clip">
        {activeEpisode.acts.map(act => <option key={act} value={act}>{folderLabel("act", act)}</option>)}
      </select>
    </label>}
  </div>;
}
