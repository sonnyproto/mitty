import { useState } from "react";
import { confirm } from "@tauri-apps/plugin-dialog";
import { Images, PanelsTopLeft, Pencil, Plus, Trash2 } from "lucide-react";
import { InlineNameField } from "../components/InlineNameField";
import type { IdeasSession } from "./session";
import type { IdeaBoard } from "./types";

interface Props {
  session: IdeasSession;
  boards: IdeaBoard[];
  active?: IdeaBoard;
  choose: (id: string) => void;
  browse: () => void;
  fileCount: number;
  locked: boolean;
}

export function IdeasSidebar({ session, boards, active, choose, browse, fileCount, locked }: Props) {
  const [edit, setEdit] = useState<{ id?: string } | null>(null);
  const field = (board?: IdeaBoard) => <InlineNameField key={board?.id ?? "new"}
    className="tree-form" label={board ? "Rename idea bank" : "New idea bank"} initial={board?.name}
    placeholder="Idea bank name" onCancel={() => setEdit(null)}
    resolve={name => ({ name, error: boards.some(b => b.id !== board?.id &&
      b.name.toLowerCase() === name.toLowerCase()) ? "That name is already in use." : "" })}
    onSave={name => {
      const latest = session.snapshot().boards;
      if (board) {
        session.edit(latest.map(b => b.id === board.id && b.name !== name ? { ...b, name } : b));
      } else {
        const id = crypto.randomUUID();
        session.edit([...latest, { id, name, cards: [], links: [], strokes: [] }]);
        choose(id);
      }
      setEdit(null);
    }} />;

  async function remove(board: IdeaBoard) {
    if (!await confirm('Remove “' + board.name + '” and its cards? All files will stay in Ideas media.', {
      title: "Remove idea bank", kind: "warning", okLabel: "Remove", cancelLabel: "Cancel",
    })) return;
    const latest = session.snapshot().boards;
    if (latest.length > 1 && latest.includes(board)) session.edit(latest.filter(b => b.id !== board.id));
  }

  return <nav className="sb-scroll ideas-sidebar" aria-label="Idea Banks">
    <div className="sb-section-head">Idea Banks
      <button className="sb-add-btn" type="button" title="New idea bank" aria-label="New idea bank"
        disabled={!active || locked} onClick={() => setEdit({})}><Plus size={15} /></button>
    </div>
    {edit && !edit.id && field()}
    {boards.map(board => edit?.id === board.id ? field(board) :
      <div className="sb-item-row" key={board.id}>
        <button className={"sb-item" + (active === board ? " is-active" : "")} type="button"
          aria-current={active === board ? "page" : undefined} title={board.name}
          onClick={() => choose(board.id)}>
          <PanelsTopLeft size={15} className="sb-item-icon" />
          <span className="sb-item-label">{board.name}</span>
          <span className="sb-count">{board.cards.length}</span>
        </button>
        <button className="sb-rename-btn" type="button" title="Rename idea bank" aria-label={"Rename idea bank “" + board.name + "”"}
          disabled={locked} onClick={() => setEdit({ id: board.id })}><Pencil size={13} /></button>
        {boards.length > 1 && <button className="sb-rename-btn trash-button" title="Remove idea bank" type="button"
          aria-label={"Remove idea bank “" + board.name + "”"} disabled={locked} onClick={() => void remove(board)}>
          <Trash2 size={13} /></button>}
      </div>)}
    <div className="sb-divider" />
    <button className="sb-item" type="button" onClick={browse} disabled={!active || locked} title="Add existing media to this idea bank">
      <Images className="sb-item-icon" size={15} />
      <span className="sb-item-label">Browse media</span><span className="sb-count">{fileCount}</span>
    </button>
    <p>Idea Banks are shared across the project. Ideas stay separate from production references until you copy them.</p>
  </nav>;
}
