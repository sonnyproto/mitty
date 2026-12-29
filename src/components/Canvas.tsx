import { useEditing, type PreviewControl } from "../control";
import React, { useCallback, useEffect, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { ChevronLeft, ChevronRight, X } from "lucide-react";
import type { Asset, AssetTags, Camera, TrashHandler } from "../types";
import { poolLabel, type PoolCards } from "../pool";
import { TrashButton } from "./TrashButton";
import { useProjectActive, useProjectScope } from "../workspace/ProjectScope";
import { modalOpen } from "../workspace/historyShortcuts";
import { isReferenceImage } from "../library";
import { AssetNode, NODE_HEIGHT, NODE_WIDTH, ReferenceToggle } from "./AssetNode";
import { ImageTagEditor, PreviewTags } from "./ImageTags";
import { usePoolCards } from "./PoolCard";
import { useVideoPreview } from "./VideoPreview";
import { LibraryBoard, type LibraryBoardProps } from "./LibraryBoard";
import { LIBRARY_TAB_INSET, MEDIA_LEFT } from "../libraryCanvas";

interface CanvasProps {
  assets: Asset[];
  control: React.Ref<PreviewControl>;
  camera: Camera;
  selectedId: string | null;
  emptyHint: string;
  archiveLabel?: string | null;
  pickActionLabel?: string | null;
  cutLabel: string;
  showSrtStrip?: boolean;
  projectAssets: Asset[];
  onSaveTags: (image: Asset, tags: AssetTags) => Promise<void>;
  libraryBoard?: LibraryBoardProps;
  pool?: PoolCards;
  onCameraChange: React.Dispatch<React.SetStateAction<Camera>>;
  onSelect: (id: string | null) => void;
  onMoveAsset: (id: string, x: number, y: number, commit: boolean | "cancel") => void;
  onTogglePick: (asset: Asset) => void;
  onToggleReference: (asset: Asset) => void;
  onTrash: TrashHandler;
  onAddToCut: (asset: Asset) => void;
  onArchiveToAct?: (asset: Asset) => void;
  onSaveSrt?: (asset: Asset, srtContent: string, auto: boolean) => void;
  onTelemetryChange: (visibleCount: number, activeDecoders: number) => void;
}

const CULL_OVERSCAN_PX = 280;
const HOVER_INTENT_MS = 160;

export function Canvas({
  assets,
  control,
  camera,
  selectedId,
  emptyHint,
  archiveLabel,
  pickActionLabel,
  cutLabel,
  showSrtStrip,
  projectAssets,
  onSaveTags,
  libraryBoard,
  pool,
  onCameraChange,
  onSelect,
  onMoveAsset,
  onTogglePick,
  onToggleReference,
  onTrash,
  onAddToCut,
  onArchiveToAct,
  onSaveSrt,
  onTelemetryChange,
}: CanvasProps) {
  const { audioUrl, element } = useProjectScope();
  const foreground = useProjectActive();
  const containerRef = useRef<HTMLDivElement | null>(null);
  const [viewport, setViewport] = useState({ width: 1000, height: 760 });
  const [hoveredVideoId, setHoveredVideoId] = useState<string | null>(null);
  const { id: videoId, open: openVideo, close: closeVideo, dialog: videoDialog, state: videoState } = useVideoPreview(assets);
  const [voice, setVoice] = useState<{ id: string; progress: number; paused?: boolean; error?: string } | null>(null);
  const pausedVoice = useRef<{ src: string; at: number }>();
  const playingAudioId = voice?.error || voice?.paused ? null : voice?.id ?? null;
  const audioRequest = useRef(0);
  const [imagePreviewId, setImagePreviewId] = useState<string | null>(null);
  const [tagEditor, setTagEditor] = useState<Asset | null>(null);
  const { cards: poolCards, editor: poolEditor } = usePoolCards(pool);
  const previewRow = imagePreviewId ? poolCards?.get(imagePreviewId)?.row : undefined;
  const previewOpen = imagePreviewId !== null;
  // Follow the canvas rows, including images currently outside the viewport.
  const previewImages = useMemo(() => previewOpen
    ? assets.filter(asset => asset.mediaKind === "image")
        .sort((a, b) => a.canvasY - b.canvasY || a.canvasX - b.canvasX)
    : [], [assets, previewOpen]);
  const previewIndex = previewImages.findIndex(asset => asset.id === imagePreviewId);
  const hoverTimerRef = useRef<number | null>(null);
  const audioRef = useRef<HTMLAudioElement | null>(null);

  const dragRef = useRef<
    | { kind: "pan"; startX: number; startY: number; camX: number; camY: number }
    | {
        kind: "node";
        id: string;
        startX: number;
        startY: number;
        origX: number;
        origY: number;
        moved: boolean;
      }
    | null
  >(null);

  const [isPanning, setIsPanning] = useState(false);
  const [movingNode, setMovingNode] = useState(false);
  useEditing(isPanning || movingNode);

  // Stack media below the profile on very narrow canvases. ResizeObserver
  // reports the unscaled card height, including any extra Markdown sections.
  const stack = libraryBoard?.onStack;
  useLayoutEffect(() => {
    const el = containerRef.current;
    const profile = el?.querySelector<HTMLElement>(".board-profile");
    if (!el || !profile || !stack) return;
    let previous: boolean | undefined;
    const update = () => {
      const narrow = el.clientWidth < 480;
      stack(narrow ? profile.offsetHeight : 0);
      if (previous === narrow) return;
      previous = narrow;
      const width = narrow ? MEDIA_LEFT : MEDIA_LEFT + NODE_WIDTH;
      const zoom = Math.min(1, Math.max(0.16, (el.clientWidth - 36) / width));
      onCameraChange({ x: 18, y: 18 + LIBRARY_TAB_INSET, zoom });
    };
    update();
    const observer = new ResizeObserver(update);
    observer.observe(profile);
    observer.observe(el);
    return () => observer.disconnect();
  }, [libraryBoard?.path, stack, onCameraChange]);

  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    const update = () => {
      setViewport({ width: el.clientWidth, height: el.clientHeight });
    };
    update();
    const ro = new ResizeObserver(update);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      if (!e.ctrlKey && !e.metaKey && e.target instanceof Element) {
        const scrollable = e.target.closest(".board-profile textarea, .block-image-tags");
        if (scrollable && scrollable.scrollHeight > scrollable.clientHeight) return;
      }
      e.preventDefault();
      const rect = el.getBoundingClientRect();
      const mouseX = e.clientX - rect.left;
      const mouseY = e.clientY - rect.top;

      if (e.ctrlKey || e.metaKey) {
        onCameraChange((prev) => {
          const factor = Math.exp(-e.deltaY * 0.008);
          const nextZoom = Math.min(2.4, Math.max(0.16, prev.zoom * factor));
          const worldX = (mouseX - prev.x) / prev.zoom;
          const worldY = (mouseY - prev.y) / prev.zoom;
          return {
            zoom: nextZoom,
            x: mouseX - worldX * nextZoom,
            y: mouseY - worldY * nextZoom,
          };
        });
      } else {
        onCameraChange((prev) => ({
          ...prev,
          x: prev.x - e.deltaX,
          y: prev.y - e.deltaY,
        }));
      }
    };
    el.addEventListener("wheel", onWheel, { passive: false });
    return () => el.removeEventListener("wheel", onWheel);
  }, [onCameraChange]);

  const visibleAssets = useMemo(() => {
    const minX = (-camera.x - CULL_OVERSCAN_PX) / camera.zoom;
    const maxX = (viewport.width - camera.x + CULL_OVERSCAN_PX) / camera.zoom;
    const minY = (-camera.y - CULL_OVERSCAN_PX) / camera.zoom;
    const maxY = (viewport.height - camera.y + CULL_OVERSCAN_PX) / camera.zoom;

    return assets.filter((a) => {
      const right = a.canvasX + NODE_WIDTH;
      const bottom = a.canvasY + NODE_HEIGHT;
      return (
        right >= minX && a.canvasX <= maxX && bottom >= minY && a.canvasY <= maxY
      );
    });
  }, [assets, camera.x, camera.y, camera.zoom, viewport.width, viewport.height]);

  const activeDecoders = useMemo(() => {
    if (!foreground) return 0;
    if (videoId) return 1;
    let count = 0;
    if (
      hoveredVideoId &&
      visibleAssets.some(
        (a) => a.id === hoveredVideoId && a.mediaKind === "video"
      )
    ) {
      count += 1;
    }
    if (playingAudioId) count += 1;
    return count;
  }, [foreground, videoId, hoveredVideoId, playingAudioId, visibleAssets]);

  useEffect(() => {
    onTelemetryChange(visibleAssets.length, activeDecoders);
  }, [visibleAssets.length, activeDecoders, onTelemetryChange]);

  const clearHoverTimer = useCallback(() => {
    if (hoverTimerRef.current !== null) {
      window.clearTimeout(hoverTimerRef.current);
      hoverTimerRef.current = null;
    }
  }, []);

  const movePreview = useCallback((step: number) => {
    const next = previewImages[previewIndex + step];
    if (!next) return;
    setImagePreviewId(next.id);
    onSelect(next.id);
  }, [previewImages, previewIndex, onSelect]);

  useLayoutEffect(() => {
    if (imagePreviewId === null) return;
    if (previewIndex < 0) {
      setImagePreviewId(null);
      return;
    }
    if (!foreground) return;
    const handlePreviewKey = (event: KeyboardEvent) => {
      if (event.isComposing || event.defaultPrevented || modalOpen(element)) return;
      if (event.target instanceof Element && event.target.closest("dialog, [role=menu], select, input, textarea, [contenteditable]")) return;
      if (event.key === "Escape") {
        setImagePreviewId(null);
      } else if (event.key === "ArrowLeft" || event.key === "ArrowRight") {
        if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
        // Leave focused controls outside this non-modal drawer (search, terminal, trees) alone.
        if (event.target instanceof Element && event.target !== document.body &&
            !event.target.closest(".image-preview-panel")) return;
        movePreview(event.key === "ArrowLeft" ? -1 : 1);
      } else return;
      event.preventDefault();
      event.stopPropagation();
    };
    window.addEventListener("keydown", handlePreviewKey, true);
    return () => window.removeEventListener("keydown", handlePreviewKey, true);
  }, [foreground, element, imagePreviewId, previewIndex, movePreview]);

  const stopVoice = useCallback(() => {
    audioRequest.current++;
    pausedVoice.current = undefined;
    audioRef.current?.pause();
    setVoice(null);
  }, []);

  useLayoutEffect(() => {
    if (!foreground) {
      setHoveredVideoId(null);
      setVoice(previous => previous && { ...previous, paused: true });
      return;
    }
    const player = audioRef.current;
    return () => {
      clearHoverTimer();
      audioRequest.current++;
      if (!player?.hasAttribute("src")) return;
      if (!player.ended && player.currentTime > 0) {
        pausedVoice.current = { src: player.src, at: player.currentTime };
      }
      player.pause();
      player.removeAttribute("src");
      player.load();
    };
  }, [foreground, clearHoverTimer]);

  // Clear previews when the asset leaves this view.
  useEffect(() => {
    if (hoveredVideoId && !assets.some(a => a.id === hoveredVideoId)) {
      clearHoverTimer();
      setHoveredVideoId(null);
    }
    if (voice?.id && !assets.some((a) => a.id === voice.id)) stopVoice();
  }, [assets, voice?.id, hoveredVideoId, clearHoverTimer, stopVoice]);

  const preview = useCallback(async (asset: Asset | null) => {
    if (!foreground && asset) throw new Error("Open this project with ui open before playback.");
    clearHoverTimer();
    setHoveredVideoId(null);
    const el = audioRef.current;
    const resume = pausedVoice.current;
    stopVoice();
    if (asset?.mediaKind === "video") {
      setImagePreviewId(null);
      openVideo(asset);
      return;
    }
    closeVideo();
    if (!asset) return;
    if (asset.mediaKind === "audio") {
      const url = audioUrl(asset.audioFile);
      if (!el || !url) throw new Error("audio preview is not ready");
      const request = audioRequest.current;
      setVoice({ id: asset.id, progress: 0 });
      el.src = url;
      if (resume?.src === el.src) el.currentTime = resume.at;
      try {
        await el.play();
      } catch (error) {
        // A stop, filter change or new track can interrupt an outstanding play().
        if (audioRequest.current !== request || audioRef.current !== el) return;
        setVoice(null);
        throw error;
      }
    }
  }, [foreground, audioUrl, clearHoverTimer, stopVoice, openVideo, closeVideo]);

  useImperativeHandle(control, () => ({
    current: () => videoId ?? playingAudioId ?? hoveredVideoId,
    preview, videoState,
  }));

  const handlePlayVideo = useCallback((asset: Asset) => {
    onSelect(asset.id);
    void preview(asset);
  }, [onSelect, preview]);

  const showVoiceError = useCallback((id: string, cause: unknown) => {
    const error = cause instanceof DOMException && cause.name === "NotAllowedError"
      ? "Playback blocked. Click Play to retry."
      : "Voice playback failed. Refresh the project and try again.";
    setVoice({ id, progress: 0, error });
  }, []);

  const handleToggleAudio = useCallback((asset: Asset) => {
    if (!asset.audioFile) return;
    void preview(playingAudioId === asset.id ? null : asset)
      .catch(error => showVoiceError(asset.id, error));
  }, [playingAudioId, preview, showVoiceError]);

  const handleNodeMouseEnter = useCallback(
    (asset: Asset) => {
      clearHoverTimer();
      if (videoId || asset.mediaKind !== "video") {
        setHoveredVideoId(null);
        return;
      }
      hoverTimerRef.current = window.setTimeout(() => {
        setHoveredVideoId(asset.id);
      }, HOVER_INTENT_MS);
    },
    [clearHoverTimer, videoId]
  );

  const handleNodeMouseLeave = useCallback(
    (asset: Asset) => {
      clearHoverTimer();
      setHoveredVideoId((prev) => (prev === asset.id ? null : prev));
    },
    [clearHoverTimer]
  );

  const handleCanvasPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0 && e.button !== 1) return;
    if (e.target instanceof Element && e.target.closest("button, textarea, label, summary, pre")) return;
    setHoveredVideoId(null);
    onSelect(null);
    dragRef.current = {
      kind: "pan",
      startX: e.clientX,
      startY: e.clientY,
      camX: camera.x,
      camY: camera.y,
    };
    setIsPanning(true);
    e.currentTarget.setPointerCapture(e.pointerId);
  };

  const handleNodePointerDown = useCallback(
    (e: React.PointerEvent, asset: Asset) => {
      if (e.button !== 0) return;
      e.stopPropagation();
      onSelect(asset.id);
      setMovingNode(true);
      dragRef.current = {
        kind: "node",
        id: asset.id,
        startX: e.clientX,
        startY: e.clientY,
        origX: asset.canvasX,
        origY: asset.canvasY,
        moved: false,
      };
      containerRef.current?.setPointerCapture(e.pointerId);
    },
    [onSelect]
  );

  const handlePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    const drag = dragRef.current;
    if (!drag) return;
    const dx = e.clientX - drag.startX;
    const dy = e.clientY - drag.startY;
    if (drag.kind === "pan") {
      onCameraChange((prev) => ({
        ...prev,
        x: drag.camX + dx,
        y: drag.camY + dy,
      }));
    } else if (drag.kind === "node") {
      if (Math.abs(dx) > 2 || Math.abs(dy) > 2) {
        drag.moved = true;
      }
      if (drag.moved) {
        onMoveAsset(
          drag.id,
          drag.origX + dx / camera.zoom,
          drag.origY + dy / camera.zoom,
          false
        );
      }
    }
  };

  const handlePointerUp = (e: React.PointerEvent<HTMLDivElement>) => {
    const drag = dragRef.current;
    if (!drag) return;
    if (drag.kind === "node" && drag.moved) {
      const dx = e.clientX - drag.startX;
      const dy = e.clientY - drag.startY;
      onMoveAsset(
        drag.id,
        Math.round(drag.origX + dx / camera.zoom),
        Math.round(drag.origY + dy / camera.zoom),
        e.type === "pointerup" ? true : "cancel"
      );
    } else if (drag.kind === "node" && e.type === "pointerup") {
      const asset = assets.find((item) => item.id === drag.id);
      if (asset?.mediaKind === "audio") handleToggleAudio(asset);
      if (asset?.mediaKind === "video") handlePlayVideo(asset);
      if (asset?.mediaKind === "image") setImagePreviewId(asset.id);
    }
    dragRef.current = null;
    setIsPanning(false);
    setMovingNode(false);
    try {
      e.currentTarget.releasePointerCapture(e.pointerId);
    } catch {
      // ignore
    }
  };

  const handleTogglePick = useCallback(
    (e: React.MouseEvent, asset: Asset) => {
      e.stopPropagation();
      onTogglePick(asset);
    },
    [onTogglePick]
  );

  const handleAddToCut = useCallback(
    (e: React.MouseEvent, asset: Asset) => {
      e.stopPropagation();
      onAddToCut(asset);
    },
    [onAddToCut]
  );

  const handleArchive = useCallback(
    (e: React.MouseEvent, asset: Asset) => {
      e.stopPropagation();
      onArchiveToAct?.(asset);
    },
    [onArchiveToAct]
  );

  const dotStep = Math.max(14, 28 * camera.zoom);

  const stage = (
    <div
      ref={containerRef}
      className={`canvas-stage${isPanning ? " is-panning" : ""}`}
      data-pool-sort={pool?.sort}
      style={{
        backgroundSize: `${dotStep}px ${dotStep}px`,
        backgroundPosition: `${camera.x % dotStep}px ${camera.y % dotStep}px`,
      }}
      onPointerDown={handleCanvasPointerDown}
      onPointerMove={handlePointerMove}
      onPointerUp={handlePointerUp}
      onPointerCancel={handlePointerUp}
      onLostPointerCapture={event => {
        if (event.target === event.currentTarget) handlePointerUp(event);
      }}
    >
      <audio
        ref={audioRef}
        onEnded={e => { if (e.currentTarget.ended) stopVoice(); }}
        onError={e => {
          if (playingAudioId && e.currentTarget.error) showVoiceError(playingAudioId, e.currentTarget.error);
        }}
        onTimeUpdate={e => {
          const { currentTime, duration } = e.currentTarget;
          if (!playingAudioId || !Number.isFinite(duration) || duration <= 0) return;
          const progress = currentTime / duration;
          setVoice(previous => previous?.id === playingAudioId && !previous.error
            ? { ...previous, progress } : previous);
        }}
        style={{ display: "none" }}
      />

      {assets.length === 0 && !libraryBoard ? (
        <div className="bucket-empty">
          <p>{emptyHint}</p>
        </div>
      ) : (
        <div
          className="canvas-world"
          style={{
            transform: `translate3d(${camera.x}px, ${camera.y}px, 0) scale(${camera.zoom})`,
          }}
        >
          {libraryBoard && <LibraryBoard {...libraryBoard} />}
          {visibleAssets.map((asset) => (
            <AssetNode
              key={asset.id}
              asset={asset}
              poolCard={poolCards?.get(asset.id)}
              isSelected={asset.id === selectedId}
              isHoveringVideo={foreground && asset.id === hoveredVideoId}
              voice={voice?.id === asset.id ? voice : undefined}
              compactVoice={libraryBoard?.voices != null && asset.mediaKind === "audio"}
              archiveLabel={archiveLabel}
              pickActionLabel={pickActionLabel}
              cutLabel={cutLabel}
              showSrtStrip={showSrtStrip}
              onPointerDown={handleNodePointerDown}
              onMouseEnter={handleNodeMouseEnter}
              onMouseLeave={handleNodeMouseLeave}
              onTogglePick={handleTogglePick}
              onToggleReference={isReferenceImage(asset) ? onToggleReference : undefined}
              onEditTags={setTagEditor}
              onTrash={onTrash}
              onToggleAudio={handleToggleAudio}
              onPlayVideo={handlePlayVideo}
              onAddToCut={handleAddToCut}
              onArchiveToAct={onArchiveToAct ? handleArchive : undefined}
              onSaveSrt={onSaveSrt}
            />
          ))}
        </div>
      )}
    </div>
  );

  // Portal events bubble through the React tree. Keep the drawer outside the
  // stage so its controls never start a canvas pan or lose pointer capture.
  return (
    <>
      {stage}
      {videoDialog}
      {poolEditor}
      {previewIndex >= 0 && (
        <ImagePreviewDrawer
          images={previewImages}
          index={previewIndex}
          title={previewRow && poolLabel(previewRow)}
          onMove={movePreview}
          onToggleReference={onToggleReference}
          onEditTags={setTagEditor}
          onTrash={onTrash}
          onClose={() => setImagePreviewId(null)}
        />
      )}
      {tagEditor && <ImageTagEditor image={tagEditor} assets={pool?.assets ?? projectAssets} pool={!!pool}
        save={onSaveTags} close={() => setTagEditor(null)} />}
    </>
  );
}

function ImagePreviewDrawer({ images, index, title, onMove, onToggleReference, onEditTags, onClose, onTrash }: {
  images: Asset[];
  index: number;
  title?: string;
  onMove: (step: number) => void;
  onToggleReference: (asset: Asset) => void;
  onEditTags: (image: Asset) => void;
  onClose: () => void;
  onTrash: TrashHandler;
}) {
  const { portalHost } = useProjectScope();
  const image = images[index];
  const panel = useRef<HTMLElement>(null);

  useEffect(() => {
    panel.current?.focus({ preventScroll: true });
  }, []);

  return createPortal(
    <aside className="image-preview-panel" ref={panel} data-asset-file={image.id} tabIndex={-1} aria-label="Image preview">
      <div className="image-preview-header">
        <span title={image.name} aria-live="polite">{title ?? image.name}</span>
        {isReferenceImage(image) && <ReferenceToggle asset={image} onToggle={onToggleReference} />}
        <TrashButton className="preview-trash" label={image.name} item={{ kind: "asset", id: image.id }} onTrash={onTrash} />
        <button type="button" aria-label="Previous image" title="Previous image (←)"
          aria-keyshortcuts="ArrowLeft" disabled={index === 0} onClick={() => onMove(-1)}>
          <ChevronLeft size={20} />
        </button>
        <span className="image-preview-count">{index + 1} / {images.length}</span>
        <button type="button" aria-label="Next image" title="Next image (→)"
          aria-keyshortcuts="ArrowRight" disabled={index === images.length - 1} onClick={() => onMove(1)}>
          <ChevronRight size={20} />
        </button>
        <button type="button" onClick={onClose} aria-label="Close image preview"
          title="Close image preview (Esc)" aria-keyshortcuts="Escape">
          <X size={20} />
        </button>
      </div>
      <div className="image-preview-body">
        <PreviewImage key={image.id} image={image} />
      </div>
      <PreviewTags image={image} edit={onEditTags} />
    </aside>,
    portalHost
  );
}

function PreviewImage({ image }: { image: Asset }) {
  const { api, thumbUrl } = useProjectScope();
  const [url, setUrl] = useState<string | null>(null);
  const [error, setError] = useState(false);

  useEffect(() => {
    let cancelled = false;
    setUrl(null);
    setError(false);
    void api.layerImage(image.relPath).then((file) => {
      if (!cancelled) setUrl(thumbUrl(file));
    }).catch(() => {
      if (!cancelled) setError(true);
    });
    return () => { cancelled = true; };
  }, [api, thumbUrl, image.relPath, image.mtimeMs]);

  if (error) return <p>Unable to load image preview.</p>;
  if (!url) return <p>Loading image…</p>;
  return <img src={url} alt={image.name} draggable={false} onError={() => setError(true)} />;
}
