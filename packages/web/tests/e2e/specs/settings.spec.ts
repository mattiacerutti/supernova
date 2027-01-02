import type {Page} from "@playwright/test";
import {expect, test} from "@tests/e2e/harness/fixtures";

async function openSettings(page: Page) {
  await page.getByRole("button", {name: "Settings"}).click();
  return page.getByRole("dialog", {name: "Settings"});
}

test.describe("settings", () => {
  test.beforeEach(async ({app, model}) => {
    model.reply("First answer.");
    await app.composer.send("First question");
    await expect(app.timeline.text("First answer.")).toBeVisible();
  });

  test("opens over the session and closes back to it without rebuilding it or leaving history", async ({app}) => {
    const {page} = app;
    const session = page.url();
    const historyLength = await page.evaluate(() => window.history.length);
    // A rebuilt page would render a new timeline without this mark.
    await app.timeline.root.evaluate((element) => element.setAttribute("data-e2e-kept", ""));

    const settings = await openSettings(page);
    await settings.getByRole("button", {name: "Appearance"}).click();
    await expect(settings.getByRole("heading", {level: 1, name: "Appearance"})).toBeVisible();
    await page.keyboard.press("Escape");

    await expect(settings).toBeHidden();
    await expect(page).toHaveURL(session);
    await expect(app.timeline.root).toHaveAttribute("data-e2e-kept", "");
    expect(await page.evaluate(() => window.history.length)).toBe(historyLength);
  });

  test("opens with the settings shortcut from the composer, on the section it was left on", async ({app}) => {
    const {page} = app;
    const settings = await openSettings(page);
    await settings.getByRole("button", {name: "Appearance"}).click();
    await settings.getByRole("button", {name: "Close settings"}).click();
    await expect(settings).toBeHidden();

    await app.composer.editor.click();
    await page.keyboard.press("ControlOrMeta+Comma");

    await expect(settings.getByRole("heading", {level: 1, name: "Appearance"})).toBeVisible();
  });

  test("remembers Queue as the default during a run and swaps Enter and click with Alt", async ({app, model}) => {
    const {page} = app;
    const {editor} = app.composer;
    const settings = await openSettings(page);
    await settings.getByRole("button", {name: "Chat", exact: true}).click();
    const action = settings.getByRole("button", {name: "When the agent is working"});
    await expect(action).toHaveText("Steer");
    await action.click();
    await page.getByRole("menuitem", {name: "Queue", exact: true}).click();
    await expect(action).toHaveText("Queue");
    await settings.getByRole("button", {name: "Close settings"}).click();
    await app.reload();

    const held = model.hold({before: "Working"});
    model.reply("Both corrections applied.").reply("Tests added.").reply("Docs updated.");
    await app.composer.send("Begin");
    await held.started;
    await expect(page.getByRole("button", {name: "Stop streaming"})).toBeVisible();

    const queue = page.getByRole("button", {name: "Queue message"});
    await editor.fill("Add tests");
    await expect(queue).toBeEnabled();
    await editor.press("Enter");
    await expect(page.getByText("1 pending message", {exact: true})).toBeVisible();

    await editor.fill("Update docs");
    await queue.click();
    await expect(page.getByText("2 pending messages", {exact: true})).toBeVisible();

    await editor.fill("Keep the existing API");
    await editor.press("Alt+Enter");
    await expect(page.getByText("3 pending messages", {exact: true})).toBeVisible();

    await editor.fill("Preserve aliases");
    await page.keyboard.down("Alt");
    await page.getByRole("button", {name: "Steer", exact: true}).click({modifiers: ["Alt"]});
    await page.keyboard.up("Alt");
    await expect(page.getByText("4 pending messages", {exact: true})).toBeVisible();

    held.release();
    await expect(app.timeline.text("Docs updated.")).toBeVisible();
    await expect(app.timeline.root.getByRole("button", {name: "2 messages", exact: true})).toBeVisible();
    expect(model.requests.slice(-3).map((request) => request.prompt)).toEqual(["Preserve aliases", "Add tests", "Update docs"]);
  });

  test("keeps the sections and the content inside the dialog in a narrow window", async ({app}) => {
    const {page} = app;
    await page.setViewportSize({height: 800, width: 640});
    await page.keyboard.press("ControlOrMeta+Comma");
    const settings = page.getByRole("dialog", {name: "Settings"});
    const close = settings.getByRole("button", {name: "Close settings"});
    await expect(close).toBeVisible();

    // The popup clips what overflows it, so visible is not enough: each control must sit within its bounds.
    const dialog = (await settings.boundingBox())!;
    for (const control of [close, settings.getByRole("button", {name: "Providers"}), settings.getByRole("button", {name: "Update", exact: true})]) {
      const box = (await control.boundingBox())!;
      expect(box.x).toBeGreaterThanOrEqual(dialog.x);
      expect(box.x + box.width).toBeLessThanOrEqual(dialog.x + dialog.width);
    }
  });
});
