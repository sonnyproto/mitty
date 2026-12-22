export interface SrtCue {
  startSec: number;
  endSec: number;
  text: string;
}

function parseTimestamp(raw: string): number {
  const m = raw.trim().match(/^(\d{1,2}):(\d{2}):(\d{2})[,.](\d{1,3})$/);
  if (!m) return 0;
  const h = Number(m[1]);
  const min = Number(m[2]);
  const s = Number(m[3]);
  const ms = Number(m[4].padEnd(3, "0"));
  return h * 3600 + min * 60 + s + ms / 1000;
}

export function parseSrt(raw: string | null | undefined): SrtCue[] {
  if (!raw || !raw.trim()) return [];
  const blocks = raw.replace(/\r\n/g, "\n").trim().split(/\n{2,}/);
  const cues: SrtCue[] = [];
  for (const block of blocks) {
    const lines = block.split("\n").map((l) => l.trim());
    const timeIdx = lines.findIndex((l) => l.includes("-->"));
    if (timeIdx === -1) continue;
    const [startRaw, endRaw] = lines[timeIdx].split("-->");
    const text = lines.slice(timeIdx + 1).join("\n").trim();
    if (!text) continue;
    cues.push({
      startSec: parseTimestamp(startRaw),
      endSec: parseTimestamp(endRaw),
      text,
    });
  }
  return cues;
}

export function activeSrtText(
  raw: string | null | undefined,
  sourceSec: number
): string | null {
  const cues = parseSrt(raw);
  const found = cues.filter(
    (c) => sourceSec >= c.startSec && sourceSec <= c.endSec
  );
  if (found.length === 0) return null;
  return found.map((c) => c.text).join("\n");
}

export function previewSrtSummary(raw: string | null | undefined): string {
  if (!raw || !raw.trim()) return "";
  const cues = parseSrt(raw);
  if (cues.length > 0) {
    return cues.map((c) => c.text.replace(/\n/g, " ")).join(" · ");
  }
  return raw.trim().replace(/\n+/g, " ");
}
