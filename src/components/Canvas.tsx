import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { Asset, Camera } from "../types";
import { audioUrl } from "../api";
import { AssetNode, NODE_HEIGHT, NODE_WIDTH } from "./AssetNode";

interface CanvasProps {
  assets: Asset[];
  camera: Camera;
  selectedId: string | null;
  emptyHint: string;
  archiveLabel?: string | null;
  pickActionLabel?: string | null;
  showSrtStrip?: boolean;
  onCameraChange: React.Dispatch<React.SetStateAction<Camera>>;
  onSelect: (id: string | null) => void;
  onMoveAsset: (id: string, x: number, y: number, commit: boolean) => void;
  onTogglePick: (asset: Asset) => void;
  onAddToCut: (asset: Asset) => void;
  onArchiveToAct?: (asset: Asset) => void;
  onSaveSrt?: (asset: Asset, srtContent: string) => void;
  onTelemetryChange: (visibleCount: number, activeDecoders: number) => void;
}

const CULL_OVERSCAN_PX = 280;
const HOVER_INTENT_MS = 160;

export function Canvas({
  assets,
  camera,
  selectedId,
  emptyHint,
  archiveLabel,
  pickActionLabel,
  showSrtStrip,
  onCameraChange,
  onSelect,
  onMoveAsset,
  onTogglePick,
  onAddToCut,
  onArchiveToAct,
  onSaveSrt,
  onTelemetryChange,
}: CanvasProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const [viewport, setViewport] = useState({ width: 1000, height: 760 });
  const [hoveredVideoId, setHoveredVideoId] = useState<string | null>(null);
  const [playingAudioId, setPlayingAudioId] = useState<string | null>(null);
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
    let count = 0;
    if (
      hoveredVideoId &&
      visibleAssets.some(
        (a) => a.id === hoveredVideoId && a.mediaKind === "video" && a.proxyFile
      )
    ) {
      count += 1;
    }
    if (playingAudioId) count += 1;
    return count;
  }, [hoveredVideoId, playingAudioId, visibleAssets]);

  useEffect(() => {
    onTelemetryChange(visibleAssets.length, activeDecoders);
  }, [visibleAssets.length, activeDecoders, onTelemetryChange]);

  const clearHoverTimer = useCallback(() => {
    if (hoverTimerRef.current !== null) {
      window.clearTimeout(hoverTimerRef.current);
      hoverTimerRef.current = null;
    }
  }, []);

  useEffect(() => clearHoverTimer, [clearHoverTimer]);

  // Stop audio when switching buckets
  useEffect(() => {
    if (playingAudioId && !assets.some((a) => a.id === playingAudioId)) {
      audioRef.current?.pause();
      setPlayingAudioId(null);
    }
  }, [assets, playingAudioId]);

  const handleToggleAudio = useCallback(
    (e: React.MouseEvent, asset: Asset) => {
      e.stopPropagation();
      const el = audioRef.current;
      if (!el || !asset.audioFile) return;
      if (playingAudioId === asset.id) {
        el.pause();
        setPlayingAudioId(null);
      } else {
        const url = audioUrl(asset.audioFile);
        if (!url) return;
        el.src = url;
        el.currentTime = 0;
        el.play().catch(() => {});
        setPlayingAudioId(asset.id);
      }
    },
    [playingAudioId]
  );

  const handleNodeMouseEnter = useCallback(
    (asset: Asset) => {
      clearHoverTimer();
      if (asset.mediaKind !== "video" || !asset.proxyFile) {
        setHoveredVideoId(null);
        return;
      }
      hoverTimerRef.current = window.setTimeout(() => {
        setHoveredVideoId(asset.id);
      }, HOVER_INTENT_MS);
    },
    [clearHoverTimer]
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
        true
      );
    }
    dragRef.current = null;
    setIsPanning(false);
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

  return (
    <div
      ref={containerRef}
      className={`canvas-stage${isPanning ? " is-panning" : ""}`}
      style={{
        backgroundSize: `${dotStep}px ${dotStep}px`,
        backgroundPosition: `${camera.x % dotStep}px ${camera.y % dotStep}px`,
      }}
      onPointerDown={handleCanvasPointerDown}
      onPointerMove={handlePointerMove}
      onPointerUp={handlePointerUp}
      onPointerCancel={handlePointerUp}
    >
      <audio
        ref={audioRef}
        onEnded={() => setPlayingAudioId(null)}
        style={{ display: "none" }}
      />

      {assets.length === 0 ? (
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
          {visibleAssets.map((asset) => (
            <AssetNode
              key={asset.id}
              asset={asset}
              isSelected={asset.id === selectedId}
              isPlayingProxy={asset.id === hoveredVideoId}
              isPlayingAudio={asset.id === playingAudioId}
              archiveLabel={archiveLabel}
              pickActionLabel={pickActionLabel}
              showSrtStrip={showSrtStrip}
              onPointerDown={handleNodePointerDown}
              onMouseEnter={handleNodeMouseEnter}
              onMouseLeave={handleNodeMouseLeave}
              onTogglePick={handleTogglePick}
              onToggleAudio={handleToggleAudio}
              onAddToCut={handleAddToCut}
              onArchiveToAct={onArchiveToAct ? handleArchive : undefined}
              onSaveSrt={onSaveSrt}
            />
          ))}
        </div>
      )}
    </div>
  );
}
