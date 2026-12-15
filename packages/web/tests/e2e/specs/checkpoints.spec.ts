import {expect, test} from "@tests/e2e/harness/fixtures";

test.describe("checkpoints", () => {
  test.use({projectFiles: {"notes.md": "original\n"}, projectGit: true});

  test("undo restores the files a turn changed, redo puts them back, and both survive a reload", async ({app, model, project}) => {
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
    await expect.poll(() => project.read("notes.md")).toBe("original\n");

    await app.reload();
    await expect(app.timeline.text("Rewrite the notes")).toHaveCount(0);
    await app.composer.command("redo");
    await app.timeline.expectExchange("Look first", "Rewrite the notes", "Rewrote the notes.");
    await expect.poll(() => project.read("notes.md")).toBe("rewritten\n");

    await app.reload();
    await app.timeline.expectExchange("Look first", "Rewrite the notes");
  });

  test("a conflicting undo waits for consent and cancel keeps the conversation and files", async ({app, model, project}) => {
    model.useTools([{name: "write", arguments: {path: "notes.md", content: "first\n"}}], "First edit.");
    await app.composer.send("Edit once");
    await expect(app.timeline.text("First edit.")).toBeVisible();
    model.useTools([{name: "write", arguments: {path: "notes.md", content: "second\n"}}], "Second edit.");
    await app.composer.send("Edit again");
    await expect(app.timeline.text("Second edit.")).toBeVisible();
    await expect(app.timeline.root.getByRole("button", {name: "Revert to this message"}).last()).toBeAttached();
    await project.git("restore", "--", "notes.md");

    const dialog = app.page.getByRole("dialog", {name: "Discard changes?"});
    await app.composer.command("undo");
    await dialog.getByRole("button", {name: "Cancel"}).click();
    await expect(app.timeline.text("Edit again")).toBeVisible();
    expect(await project.read("notes.md")).toBe("original\n");
    await app.composer.command("undo");
    await dialog.getByRole("button", {name: "Discard and continue"}).click();
    await expect(app.timeline.text("Edit again")).toHaveCount(0);
    await expect.poll(() => project.read("notes.md")).toBe("first\n");
  });

  test("reverting to a message rolls back that turn and every later one, files included", async ({app, model, project}) => {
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
    await expect.poll(async () => [await project.read("a.txt"), await project.read("b.txt")]).toEqual([undefined, undefined]);
    expect(await project.read("notes.md")).toBe("original\n");
  });

  test("Stop keeps a tool's changes undoable and redoable", async ({app, model, project}) => {
    const write = model.hold({after: {name: "write", arguments: {path: "notes.md", content: "partial\n"}}});
    const answer = model.hold({before: "Working on it"});
    await app.composer.send("Edit the notes");
    await write.started;
    write.release();
    await answer.started;
    expect(await project.read("notes.md")).toBe("partial\n");
    await expect(app.page.getByRole("button", {name: "Revert to this message"})).toHaveCount(0);
    await app.composer.stop();

    await app.composer.command("undo");
    await expect.poll(() => project.read("notes.md")).toBe("original\n");
    await app.composer.command("redo");
    await expect.poll(() => project.read("notes.md")).toBe("partial\n");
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
