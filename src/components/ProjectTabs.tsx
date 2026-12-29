import { useLayoutEffect, useRef } from "react";
import { Plus, X } from "lucide-react";
import { mac, tabLabels } from "../workspace/projectTabs";

interface Props {
  items: { root: string; key: string }[];
  current?: string;
  select: (root: string | null) => void;
  close: (root: string) => void;
}

export function ProjectTabs({ items, current, select, close }: Props) {
  const list = useRef<HTMLDivElement>(null);
  const labels = tabLabels(items.map(item => item.root));
  useLayoutEffect(() => {
    const strip = list.current!;
    const reveal = () => strip.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: "nearest", inline: "nearest" });
    reveal();
    const observer = new ResizeObserver(reveal);
    observer.observe(strip);
    return () => observer.disconnect();
  }, [current, items.length]);

  return <header className="project-strip" data-mac={mac} data-tauri-drag-region>
    <div role="tablist" aria-label="Open projects" ref={list} className="project-strip-list"
      onWheel={event => {
        if (Math.abs(event.deltaY) > Math.abs(event.deltaX)) event.currentTarget.scrollLeft += event.deltaY;
      }}>
      {items.map(({ root, key }, index) => {
        const selected = current === root;
        return <div key={root} className="project-strip-item" role="presentation">
          <button role="tab" id={'tab-' + key} aria-selected={selected} aria-controls={'panel-' + key}
            tabIndex={selected || (!current && !index) ? 0 : -1} title={root}
            onMouseDown={event => event.preventDefault()} onClick={() => select(root)}
            onKeyDown={event => {
              if (event.isDefaultPrevented() || event.nativeEvent.isComposing) return;
              if (event.key === "Delete") { event.preventDefault(); close(root); return; }
              const next = event.key === "ArrowLeft" ? (index + items.length - 1) % items.length
                : event.key === "ArrowRight" ? (index + 1) % items.length
                : event.key === "Home" ? 0 : event.key === "End" ? items.length - 1 : null;
              if (next === null) return;
              event.preventDefault();
              select(items[next].root);
              list.current?.querySelector<HTMLButtonElement>('[aria-selected="true"]')?.focus({ preventScroll: true });
            }}>
            <span>{labels[index]}</span>
          </button>
          <button className="project-strip-close" title={"Close " + labels[index]} aria-label={"Close " + labels[index]}
            tabIndex={-1} onMouseDown={event => event.preventDefault()} onClick={() => close(root)}>
            <X size={13} />
          </button>
        </div>;
      })}
    </div>
    <button className="project-strip-add" title="Open or create a project" aria-label="Open or create a project"
      aria-pressed={!current} onMouseDown={event => event.preventDefault()} onClick={() => select(null)}>
      <Plus size={17} />
    </button>
  </header>;
}
