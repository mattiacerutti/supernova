import {expect, test} from "@tests/e2e/harness/fixtures";

test.describe("turn navigation", () => {
  test.use({projectFiles: {"notes.md": "original\n"}, projectGit: true});

  test("undo and redo survive a reload and leave both agent and manual edits alone", async ({app, model, project}) => {
    model.reply("Nothing to change.");
    await app.composer.send("Look first");
    await expect(app.timeline.text("Nothing to change.")).toBeVisible();

    model.useTools([{name: "write", arguments: {path: "notes.md", content: "rewritten\n"}}], "Rewrote the notes.");
    await app.composer.send("Rewrite the notes");
    await expect(app.timeline.text("Rewrote the notes.")).toBeVisible();
    expect(await project.read("notes.md")).toBe("rewritten\n");

    await app.composer.command("undo");
    await expect(app.timeline.text("Rewrite the notes")).toHaveCount(0);
    await expect(app.page.getByRole("button", {name: "Expand rolled back messages"})).toBeVisible();
    await expect(app.composer.editor).toHaveText("Rewrite the notes");
    await app.reload();
    expect(await project.read("notes.md")).toBe("rewritten\n");
    await project.git("restore", "--", "notes.md");
    await expect(app.timeline.text("Rewrite the notes")).toHaveCount(0);
    await app.composer.command("redo");
    await app.timeline.expectExchange("Look first", "Rewrite the notes", "Rewrote the notes.");
    await app.reload();
    await app.timeline.expectExchange("Look first", "Rewrite the notes");
    expect(await project.read("notes.md")).toBe("original\n");
  });

  test("reverting to a message hides that turn and later turns without removing files", async ({app, model, project}) => {
    model.useTools([{name: "write", arguments: {path: "a.txt", content: "a\n"}}], "Wrote a.");
    await app.composer.send("Write a");
    await expect(app.timeline.text("Wrote a.")).toBeVisible();
    model.useTools([{name: "write", arguments: {path: "b.txt", content: "b\n"}}], "Wrote b.");
    await app.composer.send("Write b");
    await expect(app.timeline.text("Wrote b.")).toBeVisible();

    const message = app.timeline.root.locator("article").filter({hasText: "Write a"});
    await message.hover();
    await message.getByRole("button", {name: "Revert to this message"}).click();

    await expect(app.timeline.text("Write a")).toHaveCount(0);
    await expect(app.timeline.text("Write b")).toHaveCount(0);
    await expect(app.composer.editor).toHaveText("Write a");
    expect(await project.read("a.txt")).toBe("a\n");
    expect(await project.read("b.txt")).toBe("b\n");
    expect(await project.read("notes.md")).toBe("original\n");
  });

  test("a new message after an undo replaces the undone turn, so there is nothing to redo", async ({app, model}) => {
    model.reply("First.").reply("Second.").reply("Replacement.");
    await app.composer.send("One");
    await expect(app.timeline.text("First.")).toBeVisible();
    await app.composer.send("Two");
    await expect(app.timeline.text("Second.")).toBeVisible();

    await app.composer.command("undo");
    await expect(app.timeline.text("Two")).toHaveCount(0);
    await app.composer.send("Instead");
    await expect(app.timeline.text("Replacement.")).toBeVisible();

    await expect(app.page.getByRole("button", {name: "Expand rolled back messages"})).toBeHidden();
    await app.timeline.expectExchange("One", "Instead");
    await expect(app.timeline.text("Two")).toHaveCount(0);
  });
});
