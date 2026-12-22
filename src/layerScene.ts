import type { Asset, ResolvedLayer, TimelineClip } from "./types";

export type NextShot = { shot: TimelineClip; layers: ResolvedLayer[]; at: number };

export interface Plane {
  key: string;
  layer: ResolvedLayer;
  asset?: Asset;
  offset: number;
  box: Box;
}

type Box = { x: number; y: number; width: number; height: number };

// The CSS handles and GPU use the same normalized center and extent. Unknown
// dimensions retain the entire frame as a hit area until the source loads.
export function layerBox(layer: ResolvedLayer, asset?: Asset): Box {
  const scale = layer.scale / 100;
  return contain({ x: layer.x / 100, y: layer.y / 100, width: scale, height: scale },
    asset?.width ?? 0, asset?.height ?? 0);
}

export function contain(box: Box, width: number, height: number): Box {
  if (!width || !height) return box;
  const ratio = (width / height) / (16 / 9);
  return {
    x: box.x, y: box.y,
    width: Math.min(box.width, box.height * ratio),
    height: Math.min(box.height, box.width / ratio),
  };
}

export function planeStyle(box: Box) {
  return {
    left: box.x * 100 + "%", top: box.y * 100 + "%",
    width: box.width * 100 + "%", height: box.height * 100 + "%",
  };
}

export function layerPlane(shot: TimelineClip, layer: ResolvedLayer, asset?: Asset): Plane {
  const offset = shot.inSec - shot.startSec - layer.anchorSec;
  // Continuous splits share a decoder. Separate in-points of the same video
  // require two independent clocks, even if the layers have the same ID.
  const key = JSON.stringify([layer.id, layer.assetId, asset?.mtimeMs, asset?.sizeBytes,
    asset?.mediaKind === "video" ? Math.round(offset * 1e6) : null]);
  return { key, layer, asset, offset, box: layerBox(layer, asset) };
}

// At most one extra original source. Prefer the upcoming base picture,
// skipping any continuous decoder that will already be in the right place.
export function standbyPlane(next: NextShot | null, active: Plane[], assets: Map<string, Asset>) {
  if (!next) return null;
  let candidate: Plane | null = null;
  for (const layer of next.layers) {
    const asset = assets.get(layer.assetId);
    if (asset?.mediaKind !== "video") continue;
    const plane = layerPlane(next.shot, layer, asset);
    if (active.some(item => item.key === plane.key)) continue;
    if (layer.id === "base") return plane;
    candidate ??= plane;
  }
  return candidate;
}
