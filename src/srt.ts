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

export function formatSrtTimestamp(sec: number): string {
  const clamped = Math.max(0, sec);
  const totalMs = Math.round(clamped * 1000);
  const h = Math.floor(totalMs / 3600000);
  const remH = totalMs % 3600000;
  const m = Math.floor(remH / 60000);
  const remM = remH % 60000;
  const s = Math.floor(remM / 1000);
  const ms = remM % 1000;
  return `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}:${String(
    s
  ).padStart(2, "0")},${String(ms).padStart(3, "0")}`;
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

/** Converts plain dialogue lines into valid timed `.srt` across clip duration. */
export function ensureTimedSrt(raw: string, durationSec: number): string {
  const trimmed = raw.trim();
  if (!trimmed) return "";
  if (trimmed.includes("-->")) return trimmed;

  const lines = trimmed
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
  if (lines.length === 0) return "";

  const total = Math.max(1.2, durationSec || 3.0);
  const slice = total / lines.length;
  return lines
    .map((line, i) => {
      const start = i * slice;
      const end = Math.min(total, (i + 1) * slice - 0.04);
      return `${i + 1}\n${formatSrtTimestamp(start)} --> ${formatSrtTimestamp(
        Math.max(start + 0.2, end)
      )}\n${line}`;
    })
    .join("\n\n");
}
