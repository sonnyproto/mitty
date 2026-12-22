// Keep the console binary separate from the GUI subsystem on Windows.
// Don't replace another program called mitty (or local changes to an install).
import { createHash } from "node:crypto";
import { homedir } from "node:os";
import { join, resolve, delimiter, dirname } from "node:path";
import {
  chmodSync, constants, copyFileSync, existsSync, lstatSync, mkdirSync,
  readFileSync, renameSync, writeFileSync,
} from "node:fs";

const ext = process.platform === "win32" ? ".exe" : "";
const source = resolve(process.env.CARGO_TARGET_DIR || "src-tauri/target", "release", "mitty-cli" + ext);
const dir = resolve(process.env.MITTY_BIN_DIR || join(homedir(), ".local", "bin"));
const dest = join(dir, "mitty" + ext);
const hash = file => createHash("sha256").update(readFileSync(file)).digest("hex");
mkdirSync(dir, { recursive: true });
const files = [{ from: source, to: dest, stamp: join(dir, ".mitty-cli.sha256") }];
// MSVC links the loader statically. MinGW needs the adjacent DLL at runtime.
const loader = join(dirname(source), "WebView2Loader.dll");
if (process.platform === "win32" && existsSync(loader)) {
  files.unshift({ from: loader, to: join(dir, "WebView2Loader.dll"), stamp: join(dir, ".mitty-webview2.sha256") });
}
for (const file of files) {
  const existing = lstatSync(file.to, { throwIfNoEntry: false });
  if (!existing) continue;
  if (existing.isFile() && hash(file.to) === hash(file.from)) {
    file.skip = true;
    continue;
  }
  if (!existing.isFile() || !existsSync(file.stamp) || readFileSync(file.stamp, "utf8") !== hash(file.to)) {
    throw new Error("Refusing to replace an unmanaged binary: " + file.to + ". Choose another MITTY_BIN_DIR.");
  }
}
for (const { from, to, stamp, skip } of files) {
  if (skip) continue;
  const tmp = to + ".install-" + process.pid;
  copyFileSync(from, tmp, constants.COPYFILE_EXCL);
  chmodSync(tmp, 0o755);
  renameSync(tmp, to);
  writeFileSync(stamp + ".new-" + process.pid, hash(to), { flag: "wx" });
  renameSync(stamp + ".new-" + process.pid, stamp);
}
console.log("Installed " + dest);
if (!process.env.PATH?.split(delimiter).includes(dir)) {
  console.log("Invoke it by absolute path or add this directory to PATH: " + dir);
}
