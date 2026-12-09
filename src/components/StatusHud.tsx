import type { PipelineStats } from "../types";

interface StatusHudProps {
  stats: PipelineStats;
  visibleCount: number;
  activeDecoders: number;
  zoom: number | null;
  onResetCamera?: () => void;
}

export function StatusHud({ stats, zoom, onResetCamera }: StatusHudProps) {
  const inflight = stats.pending + stats.thumbReady;
  const showProgress = Boolean(stats.projectRoot) && inflight > 0;
  const showZoom = Boolean(stats.projectRoot) && zoom !== null && onResetCamera;

  if (!showProgress && !showZoom) return null;

  return (
    <div className="canvas-corner-hud">
      {showProgress && (
        <span className="corner-pill corner-pill-live">
          Processing {stats.ready}/{stats.total}…
        </span>
      )}
      {showZoom && (
        <button
          type="button"
          className="corner-pill corner-pill-btn"
          onClick={onResetCamera}
          title="Reset canvas zoom & position"
        >
          {Math.round(zoom * 100)}%
        </button>
      )}
    </div>
  );
}
