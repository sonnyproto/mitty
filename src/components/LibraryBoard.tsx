import { Images, Plus, Volume2 } from "lucide-react";
import { HEADER_HEIGHT, PROFILE_WIDTH } from "../libraryCanvas";
import type { ProjectMemory } from "../memory";
import { MemoryView } from "./MemoryView";

export interface LibraryBoardProps {
  memory: ProjectMemory;
  path: string;
  left: number;
  voiceHeader: number;
  onStack: (height: number) => void;
  visualHeader: number;
  visuals: number;
  voices?: number;
  searching: boolean;
  onExpand: () => void;
  onImport: (type: "audio" | "visual" | "any") => void;
}

export function LibraryBoard({ memory, path, left, voiceHeader, visualHeader, visuals, voices, searching, onExpand, onImport }: LibraryBoardProps) {
  return (
    <>
      <section className="board-profile" aria-label="Library profile" style={{ width: PROFILE_WIDTH }}>
        <MemoryView key={path} memory={memory} session={memory.note(path)} onExpand={onExpand} />
      </section>
      {voices != null && <div className="board-heading" style={{ left, top: voiceHeader }}>
        <Volume2 size={15} /> Voices <span>{voices}</span>
        <button type="button" onClick={() => onImport("audio")}>
          <Plus size={13} /> Add voice
        </button>
      </div>}
      <div className="board-heading" style={{ left, top: visualHeader }}>
        <Images size={15} /> {voices != null ? "Visuals" : "Media"} <span>{visuals}</span>
        <button type="button" onClick={() => onImport(voices != null ? "visual" : "any")}>
          <Plus size={13} /> {voices != null ? "Add visual" : "Add media"}
        </button>
      </div>
      {!visuals && <div className="board-empty" style={{ left, top: visualHeader + HEADER_HEIGHT }}>
        {searching ? "No matching media" : voices != null ? "Add an image or video reference" : "Add a media reference"}
      </div>}
    </>
  );
}
