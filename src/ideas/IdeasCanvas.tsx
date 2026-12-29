import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { PointerEvent } from "react";
import { confirm } from "@tauri-apps/plugin-dialog";
import type { Asset, Camera } from "../types";
import { useEditing } from "../control";
import { blocksPageShortcut } from "../workspace/historyShortcuts";
import { useProjectActive, useProjectScope } from "../workspace/ProjectScope";
import { bringForward, cardAt, connector, resizeCard, toBoard, withoutItem } from "./geometry";
import type { Point, Selection } from "./geometry";
import { EmptyIdeas, IdeaTools, SelectionTools, type Tool } from "./IdeaTools";
import { placeIdeas } from "./placement";
import { IdeaTile } from "./IdeaTile";
import { useIdeaCamera } from "./useIdeaCamera";
import type { IdeaBoard, IdeaCard, IdeaStroke } from "./types";

interface Props {
  board: IdeaBoard;
  assets: Asset[];
  onChange: (board: IdeaBoard, group?: string) => void;
  onImport: () => void;
  onPreview: (asset: Asset) => void;
  onPromote: (asset: Asset) => void;
  onCamera: (camera: Camera) => void;
  onGesture?: (active: boolean) => void;
  initialCamera?: Camera;
  query: string;
  busy: boolean;
}

type Gesture = { pointer: number; origin: Point; camera: Camera; base: IdeaBoard } & (
  | { kind: "pan" }
  | { kind: "draw"; stroke: IdeaStroke }
  | { kind: "link"; from: IdeaCard }
  | { kind: "move" | "resize"; card: IdeaCard }
);

function position(event: { clientX: number; clientY: number }, stage: HTMLElement) {
  const rect = stage.getBoundingClientRect();
  return { x: event.clientX - rect.left, y: event.clientY - rect.top };
}

export function IdeasCanvas({ board, assets, onChange, onImport, onPreview, onPromote, onCamera,
  onGesture, initialCamera, query, busy }: Props) {
  const foreground = useProjectActive();
  const { element } = useProjectScope();
  const [tool, setTool] = useState<Tool>("select");
  const [color, setColor] = useState("#315fc0");
  const [selected, setSelected] = useState<Selection | null>(null);
  const [editing, setEditing] = useState<string | null>(null);
  const [anchor, setAnchor] = useState<string | null>(null);
  const [cursor, setCursor] = useState<Point | null>(null);
  const [gesture, setGesture] = useState<Gesture | null>(null);
  const [moving, setMoving] = useState<IdeaCard | null>(null);
  const [confirming, setConfirming] = useState(false);
  const active = !!gesture || confirming;
  const locked = busy || confirming;
  useEditing(active);
  const { stage, camera, setCamera, zoom, fit } = useIdeaCamera(board, initialCamera, onCamera, active);
  const latest = useRef({ board, onChange });
  useLayoutEffect(() => { latest.current = { board, onChange }; });
  useLayoutEffect(() => {
    if (!active) return;
    onGesture?.(true);
    return () => onGesture?.(false);
  }, [active, onGesture]);
  const marker = useId().replaceAll(":", "");
  const index = useMemo(() => new Map(assets.map(a => [a.relPath, a])), [assets]);
  const cards = useMemo(() => moving ? bringForward(board.cards, moving) : board.cards, [board.cards, moving]);
  const byId = useMemo(() => new Map(cards.map(c => [c.id, c])), [cards]);
  const card = selected?.kind === "card" ? byId.get(selected.id) : undefined;
  const media = card?.mediaPath ? index.get(card.mediaPath) : undefined;
  const exists = selected?.kind === "link" ? board.links.some(l => l.id === selected.id)
    : selected?.kind === "stroke" ? board.strokes.some(s => s.id === selected.id) : !!card;
  const source = anchor ? byId.get(anchor) : undefined;
  const target = source && cursor ? cardAt(cards, cursor) : undefined;
  const search = query.trim().toLowerCase();
  const matches = useMemo(() => new Set(board.cards.filter(c => !search ||
    c.text.toLowerCase().includes(search) || c.mediaPath?.split("/").at(-1)?.toLowerCase().includes(search))
    .map(c => c.id)), [board.cards, search]);
  const beforeSearch = useRef<Camera | null>(null);
  useLayoutEffect(() => {
    if (search) {
      beforeSearch.current ??= camera;
      if (matches.size) fit(board.cards.filter(c => matches.has(c.id)), []);
    } else if (beforeSearch.current) {
      setCamera(beforeSearch.current);
      beforeSearch.current = null;
    }
  }, [search]);

  useEffect(() => {
    if (tool === "link" && board.cards.length < 2) {
      setTool("select");
      setAnchor(null);
    }
    if (editing && !byId.has(editing)) setEditing(null);
  }, [tool, editing, board.cards, byId]);

  const stopEditing = useCallback(() => setEditing(null), []);
  const changeText = useCallback((id: string, text: string) => {
    const { board, onChange } = latest.current;
    onChange({ ...board, cards: board.cards.map(c => c.id === id ? { ...c, text } : c) },
      "text/" + board.id + "/" + id);
  }, []);

  function cancel() {
    setMoving(null);
    setCursor(null);
    setAnchor(null);
    setGesture(null);
  }

  useEffect(() => {
    if (gesture && (locked || board !== gesture.base)) cancel();
  }, [gesture, locked, board]);
  useLayoutEffect(() => {
    if (!active) return;
    if (!foreground) { cancel(); return; }
    window.addEventListener("blur", cancel);
    return () => window.removeEventListener("blur", cancel);
  }, [foreground, active]);

  function selectTool(next: Tool) {
    cancel();
    stopEditing();
    setSelected(null);
    setTool(next);
    stage.current?.focus({ preventScroll: true });
  }

  function edit(item: IdeaCard) {
    setSelected({ kind: "card", id: item.id });
    if (!item.mediaPath) setEditing(item.id);
    else stage.current?.querySelector<HTMLInputElement>('[data-idea-card="' + CSS.escape(item.id) + '"] input')
      ?.focus({ preventScroll: true });
  }

  function add() {
    if (locked || gesture) return;
    selectTool("select");
    const el = stage.current!;
    const center = toBoard({ x: el.clientWidth / 2, y: el.clientHeight / 2 }, camera);
    const [note] = placeIdeas("", center, cards, false);
    onChange({ ...board, cards: [...cards, note] });
    edit(note);
  }

  async function remove() {
    if (!selected || !exists || gesture || locked) return;
    if (selected.kind === "card") {
      if (!card) return;
      setConfirming(true);
      try {
        const message = card.mediaPath ? "Remove this card and its connections? The file will stay in Ideas."
          : "Remove this note and its connections from this idea bank?";
        if (!await confirm(message, { title: "Remove from idea bank", kind: "warning",
          okLabel: "Remove", cancelLabel: "Cancel" })) return;
        if (!stage.current || latest.current.board !== board) return;
      } finally {
        setConfirming(false);
      }
    }
    onChange(withoutItem(board, selected));
    selectTool("select");
  }

  function open(item: IdeaCard) {
    if (item.mediaPath) {
      const asset = index.get(item.mediaPath);
      if (asset) onPreview(asset);
    } else edit(item);
  }

  useLayoutEffect(() => {
    if (!foreground) return;
    function keydown(e: KeyboardEvent) {
      if (locked || blocksPageShortcut(e, element) || e.metaKey || e.ctrlKey || e.altKey) return;
      if (document.activeElement !== document.body && !stage.current?.contains(document.activeElement)) return;
      const key = e.key.toLowerCase();
      if (key === "escape") selectTool("select");
      else if (gesture) return;
      else if (key === "p") selectTool("pen");
      else if (key === "c" && cards.length >= 2) selectTool("link");
      else if (key === "v") selectTool("select");
      else if (key === "h") selectTool("hand");
      else if (key === "n") add();
      else if (key === "0") fit();
      else if (key === "-" || key === "_") zoom(.8);
      else if (key === "+" || key === "=") zoom(1.25);
      else if (key === "enter" && card && !(e.target instanceof HTMLButtonElement)) open(card);
      else if (key === "delete" || key === "backspace") void remove();
      else return;
      e.preventDefault();
    }
    window.addEventListener("keydown", keydown);
    return () => window.removeEventListener("keydown", keydown);
  });

  function down(e: PointerEvent<HTMLDivElement>) {
    const node = e.target as Element;
    if (locked || gesture || e.button > 1 || node.closest("button, .idea-dock, textarea, input")) return;
    e.preventDefault();
    e.currentTarget.focus({ preventScroll: true });
    const origin = position(e, e.currentTarget);
    const start = { origin, camera, base: board, pointer: e.pointerId };
    const item = byId.get(node.closest<HTMLElement>("[data-idea-card]")?.dataset.ideaCard ?? "");
    const stroke = node.getAttribute("data-idea-stroke");
    const link = node.getAttribute("data-idea-link");
    setSelected(null);
    if (e.button === 1 || tool === "hand") setGesture({ ...start, kind: "pan" });
    else if (tool === "pen") {
      const p = toBoard(origin, camera);
      setGesture({ ...start, kind: "draw", stroke: {
        id: crypto.randomUUID(), color, width: 3, points: [[p.x, p.y]],
      } });
    } else if (tool === "link" && item) {
      const from = source ?? item;
      setAnchor(from.id);
      setCursor(toBoard(origin, camera));
      setGesture({ ...start, kind: "link", from });
    } else if (tool === "select" && item) {
      setSelected({ kind: "card", id: item.id });
      setGesture({ ...start, kind: node.hasAttribute("data-resize") ? "resize" : "move", card: item });
    } else if (tool === "select" && (stroke || link)) {
      setSelected({ kind: stroke ? "stroke" : "link", id: (stroke || link)! });
      return;
    } else {
      setAnchor(null);
      setGesture({ ...start, kind: "pan" });
    }
    e.currentTarget.setPointerCapture(e.pointerId);
  }

  // Keep previews local until release. A long drag or pen stroke is one undo step.
  function update(e: PointerEvent<HTMLDivElement>, finish: boolean) {
    if (!gesture && !source) return;
    const screen = position(e, e.currentTarget);
    if (!gesture) {
      if (source) setCursor(toBoard(screen, camera));
      return;
    }
    if (e.pointerId !== gesture.pointer || gesture.base !== board || locked) return;
    const point = toBoard(screen, gesture.camera);
    const dx = screen.x - gesture.origin.x, dy = screen.y - gesture.origin.y;
    const moved = Math.hypot(dx, dy) > 3;
    if (gesture.kind === "pan") {
      setCamera({ ...gesture.camera, x: gesture.camera.x + dx, y: gesture.camera.y + dy });
    } else if (gesture.kind === "draw") {
      const stroke = gesture.stroke;
      const [x, y] = stroke.points.at(-1)!;
      if (!finish && Math.hypot(point.x - x, point.y - y) * camera.zoom < 1.5) return;
      const points = stroke.points.length < 4096 ? stroke.points.slice() : stroke.points.filter((_, i) => !(i % 2));
      points.push([point.x, point.y]);
      const next = { ...stroke, points };
      if (finish) onChange({ ...board, strokes: [...board.strokes, next] });
      else setGesture({ ...gesture, stroke: next });
    } else if (gesture.kind === "link") {
      setCursor(point);
      if (!finish) return;
      const to = cardAt(cards, point)?.id, from = gesture.from.id;
      if (to && to !== from) {
        if (!board.links.some(l => l.from === from && l.to === to))
          onChange({ ...board, links: [...board.links, { id: crypto.randomUUID(), from, to }] });
        setAnchor(null);
      } else if (moved) setAnchor(null);
    } else if (moved) {
      const { card: item, camera: { zoom } } = gesture;
      const next = gesture.kind === "resize" ? resizeCard(item, dx / zoom, dy / zoom)
        : { ...item, x: item.x + dx / zoom, y: item.y + dy / zoom };
      if (finish) onChange({ ...board, cards: bringForward(board.cards, next) });
      else setMoving(next);
    }
    if (finish) {
      setMoving(null);
      setGesture(null);
    }
  }

  const { x, y, zoom: scale } = camera;
  const grid = 24 * scale * Math.pow(2, -Math.round(Math.log2(scale)));
  const strokes = gesture?.kind === "draw" ? [...board.strokes, gesture.stroke] : board.strokes;
  const empty = !cards.length && !strokes.length;
  return <div ref={stage} className="ideas-canvas" tabIndex={0} role="region" aria-label={board.name + " idea bank"}
    data-tool={tool} data-drag={gesture?.kind} style={{ backgroundSize: grid, backgroundPosition: x + "px " + y + "px" }}
    onPointerDown={down} onPointerMove={e => update(e, false)} onPointerUp={e => update(e, true)}
    onLostPointerCapture={e => { if (e.buttons && gesture && e.pointerId === gesture.pointer) cancel(); }}
    onPointerCancel={cancel}
    onFocusCapture={e => {
      const id = e.target.closest<HTMLElement>("[data-idea-card]")?.dataset.ideaCard;
      if (id) setSelected({ kind: "card", id });
    }}
    onDoubleClick={e => {
      if (tool !== "select" || locked || (e.target as Element).closest("textarea,input,button,.idea-dock")) return;
      const item = cardAt(cards, toBoard(position(e, e.currentTarget), camera));
      if (item) open(item);
    }}>
    <div className="idea-world" style={{ transform: "translate(" + x + "px," + y + "px) scale(" + scale + ")" }}>
      <svg className="idea-lines" width={1} height={1}>
        <defs>
          <marker id={marker} markerWidth={7} markerHeight={7} refX={6} refY={3.5} orient="auto">
            <path d="M0,0 L7,3.5 L0,7 Z" fill="#5477b1" />
          </marker>
        </defs>
        {board.links.map(link => {
          const from = byId.get(link.from), to = byId.get(link.to);
          if (!from || !to) return null;
          const path = connector(from, to);
          const active = selected?.kind === "link" && selected.id === link.id;
          return <g key={link.id} opacity={matches.has(from.id) && matches.has(to.id) ? 1 : .22}>
            <path d={path} stroke={active ? "#0b57d0" : "#809ac2"} strokeWidth={active ? 3 : 2}
              markerEnd={"url(#" + marker + ")"} />
            <path d={path} data-idea-link={link.id} stroke="transparent" strokeWidth={14 / scale} />
          </g>;
        })}
        {source && cursor && target !== source && <path stroke="#0b57d0" strokeWidth={2} strokeDasharray="6 4"
          d={connector(source, target ?? { ...cursor, width: 0, height: 0 })} markerEnd={"url(#" + marker + ")"} />}
      </svg>
      {cards.map(item => <IdeaTile key={item.id} card={item} asset={index.get(item.mediaPath ?? "")}
        active={item === card || item === target || item === source} editing={editing === item.id}
        muted={!matches.has(item.id)} disabled={locked || tool !== "select"} changeText={changeText}
        stopEditing={stopEditing} />)}
      <svg className="idea-lines" width={1} height={1}>
        {strokes.map(s => {
          const points = s.points.join(" ");
          const active = selected?.kind === "stroke" && selected.id === s.id;
          return <g key={s.id} opacity={search ? .25 : 1}>
            {active && <polyline points={points} stroke="#a7c9ff" strokeWidth={s.width + 7 / scale} />}
            <polyline points={points} stroke={s.color} strokeWidth={s.width} />
            <polyline points={points} data-idea-stroke={s.id} stroke="transparent" strokeWidth={s.width + 7 / scale} />
          </g>;
        })}
      </svg>
    </div>
    {empty && !locked && tool === "select" && <EmptyIdeas onImport={onImport} add={add} />}
    {search && !empty && !matches.size && tool === "select" && <div className="idea-hint" role="status">No matching cards</div>}
    <IdeaTools tool={tool} select={selectTool} canLink={cards.length >= 2} linking={!!source}
      color={color} onColor={setColor} onImport={onImport} add={add} zoom={scale} zoomBy={zoom}
      fit={() => fit()} disabled={locked} />
    {exists && !locked && tool === "select" && <SelectionTools card={card}
      preview={media ? () => onPreview(media) : undefined} promote={media ? () => onPromote(media) : undefined}
      edit={() => card && edit(card)} remove={remove}
      front={card && card !== cards.at(-1) ? () => onChange({ ...board, cards: bringForward(cards, card) }) : undefined}
      onColor={color => {
        if (card && color !== card.color)
          onChange({ ...board, cards: cards.map(c => c === card ? { ...c, color } : c) });
      }} />}
  </div>;
}
