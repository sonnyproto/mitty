import { useEffect, useState, type ReactNode } from "react";
import { useProjectScope } from "../workspace/ProjectScope";
import type { Asset } from "../types";
import { Frame } from "./Frames";
import type { PreviewImages } from "./previewImages";

export const sourceKey = (asset?: Asset) =>
  JSON.stringify([asset?.relPath, asset?.id, asset?.mtimeMs, asset?.sizeBytes]);

export function aspectOf(asset?: Asset) {
  return asset?.width && asset.height ? asset.width / asset.height : 16 / 9;
}

// Keep ink in image coordinates, even when the 16:9 viewer letterboxes a still.
export function Still({ asset, path, loader, preview, children }: {
  asset?: Asset; path: string | null; loader: PreviewImages; preview?: boolean; children?: ReactNode;
}) {
  const { api, thumbUrl } = useProjectScope();
  const [url, setUrl] = useState<string | null>(null);
  const [loaded, setLoaded] = useState(false);
  const relPath = asset?.relPath;
  const key = sourceKey(asset);
  useEffect(() => {
    if (relPath) return loader.request(key, () => api.layerImage(relPath).then(thumbUrl), setUrl);
  }, [api, thumbUrl, loader, key, relPath]);
  const ratio = aspectOf(asset) / (16 / 9);
  return <>
    {!loaded && <Frame asset={asset} path={path} preview={preview} />}
    {url && <img src={url} hidden={!loaded} alt={asset?.name ?? ""} draggable={false}
      onLoad={() => setLoaded(true)} onError={() => { setLoaded(false); setUrl(null); }} />}
    {children && <div className="board-ink" style={{
      width: Math.min(1, ratio) * 100 + "%", height: Math.min(1, 1 / ratio) * 100 + "%",
    }}>{children}</div>}
  </>;
}
