import { Trash2 } from "lucide-react";
import type { TrashHandler, TrashItem } from "../types";

export function TrashButton({ className, label, item, onTrash }: {
  className: string;
  label: string;
  item: TrashItem;
  onTrash: TrashHandler;
}) {
  const title = "Delete " + label;
  return (
    <button type="button" className={className + " trash-button"}
      title={title} aria-label={title} aria-haspopup="dialog"
      onPointerDown={event => event.stopPropagation()}
      onClick={event => {
        event.stopPropagation();
        onTrash(item);
      }}>
      <Trash2 size={13} aria-hidden />
    </button>
  );
}
