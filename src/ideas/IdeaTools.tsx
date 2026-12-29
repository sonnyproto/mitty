import { ArrowUpFromLine, Check, Expand, Eye, Hand, Import, Layers2, Minus, MousePointer2,
  PenLine, Pencil, Plus, Spline, StickyNote, Trash2 } from "lucide-react";
import type { IdeaCard } from "./types";

export type Tool = "select" | "hand" | "link" | "pen";
const tools = [
  ["select", MousePointer2, "Select and move (V)"],
  ["hand", Hand, "Pan (H)"],
  ["link", Spline, "Connect cards (C)"],
  ["pen", Pencil, "Draw (P)"],
] as const;

const inks = ["#315fc0", "#d13f3f", "#107965", "#a3399d", "#272936"];
const papers = ["#fff2bb", "#fcded7", "#e7dcfa", "#d7e9ff", "#d2f2e5"];
function Palette({ colors, value, onSelect }: { colors: string[]; value: string; onSelect: (c: string) => void }) {
  return <div className="idea-palette">{colors.map((color, i) => {
    const dark = colors === inks;
    const name = dark ? ["Blue", "Scarlet", "Teal", "Purple", "Ink"][i] : ["Lemon", "Coral", "Lilac", "Sky", "Mint"][i];
    const selected = color.toLowerCase() === value.toLowerCase();
    return <button key={color} type="button" aria-label={name} title={name}
      aria-pressed={selected} onClick={() => onSelect(color)}>
      <i style={{ backgroundColor: color, color: dark ? "#fff" : undefined }}>
        {selected && <Check size={11} strokeWidth={3} />}
      </i>
    </button>;
  })}</div>;
}

interface ToolProps {
  tool: Tool;
  select: (tool: Tool) => void;
  canLink: boolean;
  linking: boolean;
  color: string;
  onColor: (color: string) => void;
  onImport: () => void;
  add: () => void;
  zoom: number;
  zoomBy: (scale: number) => void;
  fit: () => void;
  disabled: boolean;
}

export function IdeaTools({ tool, select, canLink, linking, color, onColor, onImport,
  add, zoom, zoomBy, fit, disabled }: ToolProps) {
  return <>
    <div className="idea-dock idea-main" role="group" aria-label="Idea bank tools">
      {tools.map(([id, Icon, title]) => <button type="button" key={id}
        aria-label={title} title={id === "link" && !canLink ? "Add two cards to connect them" : title}
        aria-pressed={id === tool} disabled={disabled || (id === "link" && !canLink)}
        onClick={() => select(id)}><Icon size={17} /></button>)}
      <hr />
      <button type="button" onClick={add} disabled={disabled} title="Add note (N)" aria-label="Add note">
        <StickyNote size={17} /><span>Note</span>
      </button>
      <button type="button" className="idea-import" onClick={onImport} disabled={disabled}
        title="Import media" aria-label="Import media"><Import size={16} /><span>Import</span>
      </button>
    </div>
    {tool === "pen" && <div className="idea-dock idea-options" role="group" aria-label="Ink colors">
      <Palette colors={inks} value={color} onSelect={onColor} />
    </div>}
    {tool === "link" && <div className="idea-hint" role="status">
      {linking ? "Choose the next card" : "Drag between cards or select two in order"}
    </div>}
    <div className="idea-dock idea-zoom" role="group" aria-label="Idea bank zoom">
      <button type="button" title="Zoom out (−)" aria-label="Zoom out" disabled={zoom <= .001} onClick={() => zoomBy(.8)}>
        <Minus size={15} />
      </button>
      <button type="button" title="Actual size" aria-label="Actual size" onClick={() => zoomBy(1 / zoom)}>
        {zoom < .01 ? "<1" : Math.round(zoom * 100)}%
      </button>
      <button type="button" title="Zoom in (+)" aria-label="Zoom in" disabled={zoom >= 4} onClick={() => zoomBy(1.25)}>
        <Plus size={15} />
      </button>
      <hr />
      <button type="button" title="Fit idea bank (0)" aria-label="Fit idea bank" onClick={fit}><Expand size={15} /></button>
    </div>
  </>;
}

interface SelectionProps {
  card?: IdeaCard;
  preview?: () => void;
  promote?: () => void;
  onColor: (color: string) => void;
  edit: () => void;
  front?: () => void;
  remove: () => void;
}

export function SelectionTools({ card, preview, promote, onColor, edit, front, remove }: SelectionProps) {
  return <div className="idea-dock idea-selection" role="group" aria-label="Selection tools">
    {card && !card.mediaPath && <Palette colors={papers} value={card.color || papers[0]} onSelect={onColor} />}
    {preview && <button type="button" title="Preview (Enter)" aria-label="Preview" onClick={preview}><Eye size={17} /></button>}
    {promote && <button type="button" title="Copy to a character, location or clip" aria-label="Copy to project" onClick={promote}>
      <ArrowUpFromLine size={16} /><span>Copy to…</span>
    </button>}
    {card && <button type="button" title={card.mediaPath ? "Edit caption" : "Edit note"}
      aria-label={card.mediaPath ? "Edit caption" : "Edit note"} onClick={edit}><PenLine size={15} /></button>}
    {front && <button type="button" title="Bring to front" aria-label="Bring to front" onClick={front}><Layers2 size={16} /></button>}
    {card && <hr />}
    <button type="button" className="idea-remove" aria-label="Remove from idea bank" title="Remove from idea bank (Delete)"
      onClick={remove}><Trash2 size={15} /></button>
  </div>;
}

export function EmptyIdeas({ onImport, add }: Pick<ToolProps, "onImport" | "add">) {
  return <div className="idea-empty">
    <svg aria-hidden="true" width="160" height="83" viewBox="0 0 160 83" fill="none">
      <g transform="translate(20 22) rotate(-12 30 26)">
        <rect x="0" y="0" width="65" height="51" rx="6" fill="#fff1bb" stroke="#f1d57a"/>
        <path d="M11 14H50M11 23H39M11 32H46" stroke="#cc9224" strokeWidth="2.4" strokeLinecap="round"/>
      </g>
      <g transform="translate(63 10) rotate(9 40 27)">
        <rect x="0" y="0" width="78" height="58" rx="7" fill="white" stroke="#acbfdc" />
        <rect x="6" y="6" width="66" height="43" rx="4" fill="#e2edff"/>
        <circle cx="54" cy="18" r="6" fill="#a3c4fc"/>
        <path d="M7 42 28 22 46 39 55 31 71 45" stroke="#4b82dc" strokeWidth="2.5" strokeLinejoin="round" />
      </g>
    </svg>
    <h2>Idea Banks</h2>
    <p>Drop files, paste an image, or jot down a scene.</p>
    <div>
      <button type="button" onClick={onImport}><Import size={16} /> Import media</button>
      <button type="button" onClick={add}><StickyNote size={16} /> Add note</button>
    </div>
  </div>;
}
