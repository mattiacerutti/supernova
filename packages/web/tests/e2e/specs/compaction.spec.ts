import {expect, test} from "@tests/e2e/harness/fixtures";

test.describe("manual compaction", () => {
  test.use({projectFiles: {".supernova/settings.json": JSON.stringify({compaction: {enabled: false, keepRecentTokens: 1}})}});

  test("finishes before the next message and stays in the timeline when that message is undone", async ({app, model}) => {
    model.reply("First answer.");
    await app.composer.send("First question");
    await expect(app.timeline.text("First answer.")).toBeVisible();
    const summary = model.hold({after: "Saved the important details."});
    await app.composer.command("compact");
    await summary.started;
    await expect(app.timeline.root.getByRole("status")).toContainText("Compacting context");
    await expect(app.page.getByRole("button", {name: "Send message"})).toHaveCount(0);

    await app.composer.editor.fill("Draft only");
    await app.composer.editor.press("Alt+Enter");
    await expect(app.composer.editor).toHaveText("Draft only");
    await expect(app.page.getByText(/pending message/)).toHaveCount(0);

    summary.release();
    const marker = app.timeline.root.getByRole("button", {name: /^Compacted for/});
    await expect(marker).toBeVisible();

    model.reply("Second answer.");
    await app.composer.send("Second question");
    await expect(app.timeline.text("Second answer.")).toBeVisible();
    await app.composer.command("undo");
    await expect(app.timeline.text("Second question")).toHaveCount(0);
    await marker.click();
    await expect(app.timeline.text("Saved the important details.")).toBeVisible();
  });

  test("shows a failed summary without losing the conversation", async ({app, model}) => {
    model.reply("First answer.");
    await app.composer.send("First question");
    await expect(app.timeline.text("First answer.")).toBeVisible();
    model.fail("Cannot summarize this chat.", 401);
    await app.composer.command("compact");
    await expect(app.page.getByText(/Cannot summarize this chat\./)).toBeVisible();
    await expect(app.timeline.text(/^Compacted for/)).toHaveCount(0);
    model.reply("Still here.");
    await app.composer.send("Continue");
    await app.timeline.expectExchange("First answer.", "Still here.");
  });

  test("Stop cancels compaction without adding a marker", async ({app, model}) => {
    model.reply("Original answer.");
    await app.composer.send("Original question");
    await expect(app.timeline.text("Original answer.")).toBeVisible();
    const summary = model.hold();
    await app.composer.command("compact");
    await summary.started;
    await app.page.getByRole("button", {name: "Stop compaction"}).click();
    await expect(app.page.getByRole("button", {name: "Send message"})).toBeVisible();
    await expect(app.timeline.text(/^Compacted for/)).toHaveCount(0);
    model.reply("Continued.");
    await app.composer.send("Continue");
    await expect(app.timeline.text("Continued.")).toBeVisible();
  });
});
