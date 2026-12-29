import type { Asset, TimelineClip } from "./types";

const isWindows =
  typeof navigator !== "undefined" && navigator.userAgent.includes("Windows");

export function mediaUrls(projectKey: string) {
  function mediaBase(bucket: "thumb" | "audio" | "video", filename: string): string {
    const encoded = encodeURIComponent(filename);
    return isWindows
      ? `http://mitty.localhost/${projectKey}/${bucket}/${encoded}`
      : `mitty://localhost/${projectKey}/${bucket}/${encoded}`;
  }

  function thumbUrl(filename: string | null): string | null {
    return filename ? mediaBase("thumb", filename) : null;
  }

  function videoSourceUrl(asset: Asset): string {
    return mediaBase("video", `${asset.id}_${asset.mtimeMs}`) + `?size=${asset.sizeBytes}`;
  }

  function audioUrl(filename: string | null): string | null {
    return filename ? mediaBase("audio", filename) : null;
  }

  /** The sound a timeline clip plays. Pictures from V1 stay muted. */
  function clipAudioUrl(clip: TimelineClip | null, assets: ReadonlyMap<string, Asset>): string | null {
    const asset = clip && assets.get(clip.assetId);
    if (asset?.mediaKind === "video") return videoSourceUrl(asset);
    return asset?.mediaKind === "audio" ? audioUrl(asset.audioFile) : null;
  }

  return { thumbUrl, videoSourceUrl, audioUrl, clipAudioUrl };
}
