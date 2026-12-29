import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";

export async function checkIdeaTabs({ a, b, tmp, cli }) {
  const ui = (...args) => cli("ui", ...args);
  const png = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";
  const file = join(tmp, "test-drop.png");
  writeFileSync(file, Buffer.from(png, "base64"));
  const count = root => cli("-p", root, "ideas", "get").boards[0].cards.length;
  for (const root of [a, b]) {
    ui("open", root);
    ui("go", "ideas");
    for (let i = 0; i < 50 && !ui("state").ideas?.revision; i++) await delay(80);
    assert.ok(ui("state").ideas?.boardId);
  }
  for (const [root, other] of [[a, b], [b, a]]) {
    ui("open", root);
    await delay(180);
    for (const action of [png, "drop:" + file]) {
      const before = count(root), background = count(other);
      assert.equal(ui("search", "tabtest:ideas:" + action), true);
      for (let i = 0; i < 60; i++) {
        await delay(80);
        if (!ui("state").busy && ui("state").ideas.cardCount === before + 1) break;
      }
      assert.equal(count(root), before + 1, "expected one foreground card");
      assert.equal(count(other), background, "background Ideas changed");
    }
  }
  console.log("PASS: image paste and WebView drop reach only the active Ideas page in either order");
}
