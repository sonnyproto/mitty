import type { LibraryTab } from "../types";

interface LibraryViewsProps {
  activeTab: LibraryTab;
  visualsCount: number;
  voicesCount?: number;
  onChangeTab: (tab: LibraryTab) => void;
}

export function LibraryViews({ activeTab, visualsCount, voicesCount, onChangeTab }: LibraryViewsProps) {
  const views: [LibraryTab, string, number?][] = [
    ["all", "All", visualsCount + (voicesCount ?? 0)],
    ["visuals", voicesCount != null ? "Visuals" : "Media", visualsCount],
  ];
  if (voicesCount != null) views.push(["voices", "Voices", voicesCount]);
  views.push(["profile", "Profile"]);
  return (
    <div className="seg-tabs library-views" role="group" aria-label="Library view">
      {views.map(([tab, label, count]) => (
        <button key={tab} type="button" className={`seg-tab${activeTab === tab ? " is-active" : ""}`}
          aria-pressed={activeTab === tab} onClick={() => onChangeTab(tab)}>
          {label} {count != null && <span>{count}</span>}
        </button>
      ))}
    </div>
  );
}
