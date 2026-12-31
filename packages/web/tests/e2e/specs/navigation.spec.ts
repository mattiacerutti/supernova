import {App} from "@tests/e2e/harness/app";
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

  test("opening a missing session reports the failure instead of waiting for a chat", async ({app}) => {
    await app.page.goto("/session/missing");
    await expect(app.page.getByText("Unable to load this session.")).toBeVisible();
  });

  test("another window follows undo and redo without replacing its draft", async ({app, context, model}) => {
    model.reply("First answer.").reply("Second answer.");
    await app.composer.send("One");
    await expect(app.timeline.text("First answer.")).toBeVisible();
    await app.composer.send("Two");
    await expect(app.timeline.text("Second answer.")).toBeVisible();

    const other = new App(await context.newPage());
    await other.page.goto(app.page.url());
    await expect(other.timeline.text("Second answer.")).toBeVisible();
    await other.composer.editor.fill("Still drafting");
    await app.composer.command("undo");
    await expect(other.timeline.text("Second answer.")).toHaveCount(0);
    await expect(other.timeline.text("First answer.")).toBeVisible();
    await expect(other.composer.editor).toHaveText("Still drafting");
    await app.composer.command("redo");
    await expect(other.timeline.text("Second answer.")).toBeVisible();
    await expect(other.composer.editor).toHaveText("Still drafting");
    await other.page.close();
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
