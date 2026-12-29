import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from "react";
import { open } from "@tauri-apps/plugin-dialog";
import { getCurrentWebview } from "@tauri-apps/api/webview";
import { saving } from "../control";
import type { Asset, Camera } from "../types";
import { modalOpen } from "../workspace/historyShortcuts";
import type { Project } from "../workspace/useProject";
import { ideasApi } from "./api";
import { toBoard, type Point } from "./geometry";
import { appendIdeas } from "./placement";

const extensions = ["png", "jpg", "jpeg", "webp", "bmp", "tif", "tiff",
  "mp4", "mov", "mkv", "webm", "m4v", "avi", "wav", "mp3", "m4a", "aac", "flac", "ogg"];

interface Options {
  project: Project;
  id: string;
  stage: RefObject<HTMLDivElement>;
  cameras: Map<string, Camera>;
  locked: boolean;
  setBusy: (busy: boolean) => void;
  report: (message: string) => void;
  resetSearch: () => void;
}

export function useIdeaImport({ project, id, stage, cameras, locked, setBusy, report, resetSearch }: Options) {
  const { projectRoot: root, ideas } = project;
  const [over, setOver] = useState(false);
  const inFlight = useRef(false);
  async function place(load: () => Promise<Asset[] | string | null>, drop?: Point) {
    if (!stage.current || locked || inFlight.current) return;
    const at = drop ?? { x: stage.current.clientWidth / 2, y: stage.current.clientHeight / 2 };
    const point = toBoard(at, cameras.get(id) ?? { x: 0, y: 0, zoom: 1 });
    inFlight.current = true;
    setBusy(true);
    try {
      await saving((async () => {
        const items = await load();
        if (!items?.length || !project.isCurrent()) return;
        if (typeof items !== "string") {
          project.setAssets(prev => {
            const known = new Set(prev.map(a => a.id));
            const missing = items.filter(a => !known.has(a.id));
            return missing.length ? [...prev, ...missing] : prev;
          });
        }
        const { boards } = ideas.snapshot();
        if (!boards.some(b => b.id === id)) {
          report("The idea bank was removed. Your files are in Browse media.");
          return;
        }
        ideas.edit(appendIdeas(boards, id, items, point, !!drop));
        if (stage.current) resetSearch();
        await ideas.flush();
      })());
    } catch (error) {
      if (!ideas.snapshot().error && !ideas.snapshot().conflict) report(String(error));
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
  }

  function pick() {
    void place(async () => {
      const paths = await open({ multiple: true, directory: false, title: "Import into Ideas",
        filters: [{ name: "Media", extensions }] });
      return paths && project.isCurrent() ? ideasApi.importFiles(root, paths) : null;
    });
  }

  function paste(event: ClipboardEvent) {
    const data = event.clipboardData;
    if (locked || !data || event.defaultPrevented || modalOpen() ||
        (event.target instanceof Element && event.target.closest(
          'textarea, input, select, [contenteditable], [role="textbox"], .terminal-panel, dialog'))) return;
    const files = [...data.files].filter(file => /^image\/(png|jpe?g|webp|bmp|tiff?)$/i.test(file.type));
    const text = data.getData("text/plain") || data.getData("text/uri-list");
    if (!files.length && !text.trim()) return;
    event.preventDefault();
    void place(async () => {
      if (!files.length) return text;
      const assets: Asset[] = [];
      for (const file of files) {
        const bytes = new Uint8Array(await file.arrayBuffer());
        assets.push(...await ideasApi.paste(root, Array.from(bytes), file.type.split("/")[1]));
      }
      return assets;
    });
  }

  const latest = useRef({ locked, paste, place });
  useLayoutEffect(() => { latest.current = { locked, paste, place }; });
  useEffect(() => {
    let active = true;
    const onPaste = (event: ClipboardEvent) => latest.current.paste(event);
    window.addEventListener("paste", onPaste);
    const unlisten = getCurrentWebview().onDragDropEvent(({ payload }) => {
      if (!active) return;
      const rect = stage.current?.getBoundingClientRect();
      if (!rect || payload.type === "leave" || latest.current.locked || modalOpen()) return setOver(false);
      const x = payload.position.x / window.devicePixelRatio - rect.left;
      const y = payload.position.y / window.devicePixelRatio - rect.top;
      const inside = x >= 0 && y >= 0 && x <= rect.width && y <= rect.height;
      setOver(inside && payload.type !== "drop");
      if (inside && payload.type === "drop" && payload.paths.length)
        void latest.current.place(() => ideasApi.importFiles(root, payload.paths), { x, y });
    }).catch(err => { if (active) report(String(err)); });
    return () => {
      active = false;
      window.removeEventListener("paste", onPaste);
      void unlisten.then(stop => stop?.());
    };
  }, [root, stage, report]);

  function add(asset: Asset, fromProject: boolean) {
    void place(() => fromProject ? ideasApi.importFiles(root, [root + "/" + asset.relPath]) : Promise.resolve([asset]));
  }
  return { pick, add, over };
}
