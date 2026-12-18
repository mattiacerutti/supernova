// Installed as a Playwright spec in the disposable build, alongside the agent's scenario.
import {writeFileSync} from "node:fs";
import {expect, test} from "@tests/e2e/harness/fixtures";
import scenario from "./scenario";

const viewport = {width: process.env.LAYOUT === "split" ? 800 : 1280, height: 800};
test.use({
  viewport,
  video: "off",
  trace: "off",
  colorScheme: "dark",
  reducedMotion: "no-preference",
  projectFiles: scenario.projectFiles ?? {},
  projectGit: scenario.projectGit ?? false,
});

test("record the production app", async ({app, model, page, project, baseURL}) => {
  const play = await scenario.setup({app, model, page, project, expect});
  const origin = new URL(baseURL!).origin;
  expect(new URL(page.url()).origin).toBe(origin);
  await page.evaluate(() => document.fonts.ready.then(() => undefined));
  await page.waitForTimeout(500);
  const prefix = process.env.CLIP!;
  const start = Date.now();
  await page.screencast.start({path: `${prefix}.webm`, size: viewport, fps: 30, quality: 95});
  let marker: number | undefined;
  try {
    await page.waitForTimeout(500);
    await play(() => {
      if (marker !== undefined) throw new Error("Mark the triggering action exactly once");
      marker = Date.now() - start;
    });
    if (marker === undefined) throw new Error("Call mark() immediately before the action under comparison");
    await page.waitForTimeout(700);
    expect(new URL(page.url()).origin).toBe(origin);
    expect(page.viewportSize()).toEqual(viewport);
  } finally {
    await page.screencast.stop();
  }
  writeFileSync(`${prefix}.ms`, String(marker));
});
