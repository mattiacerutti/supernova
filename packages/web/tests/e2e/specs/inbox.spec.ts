import {expect, test} from "@tests/e2e/harness/fixtures";

test("steers before queued work, edits in place and retains the ordinary draft across delivery", async ({app, model}) => {
  const held = model.hold({before: "Starting", after: " done."});
  const group = model.hold({before: "Both corrections", after: " done."});
  model.reply("First task finished.").reply("Second task finished.");

  await app.composer.send("Begin");
  await held.started;

  const {editor} = app.composer;
  const button = (name: string) => app.page.getByRole("button", {name, exact: true});
  await expect(app.timeline.text(/Starting/)).toBeVisible();

  for (const [index, text] of ["Task A", "Task B", "Correction one", "Correction two"].entries()) {
    await editor.fill(text);
    await expect(button("Steer")).toBeEnabled();
    await editor.press(index < 2 ? "Alt+Enter" : "Enter");
    await expect(app.page.getByText(`${index + 1} pending message${index ? "s" : ""}`, {exact: true})).toBeVisible();
  }

  await app.reload();
  await button("Expand pending messages").click();
  await editor.fill("Keep my draft");
  await button("Edit Task A").click();
  await expect(editor).toHaveText("Task A");
  await expect(editor).toBeFocused();

  await editor.press("ControlOrMeta+a");
  await editor.pressSequentially("Edited task");
  await expect(editor).toHaveText("Edited task");
  await button("Save").click();
  await expect(editor).toHaveText("Keep my draft");

  await button("Expand pending messages").click();
  const handle = button("Move Task B");
  await handle.click();
  await handle.press("Space");
  await expect(handle).toHaveAttribute("aria-pressed", "true");

  const movement = app.page.getByText(/was moved over droppable area/);
  await expect(movement).toBeAttached();
  const initial = await movement.textContent();
  await handle.press("ArrowDown");
  await expect(movement).not.toHaveText(initial!);
  await handle.press("Space");
  await expect(app.page.getByRole("button", {name: /^Move /}).first()).toHaveAccessibleName("Move Task B");

  held.release();
  await group.started;

  const stack = button("2 messages");
  await expect(stack).toHaveAttribute("aria-expanded", "false");
  await expect(app.timeline.text("Correction one")).toBeHidden();
  await expect(app.timeline.text("Correction two")).toBeVisible();
  await stack.click();
  await expect(app.timeline.text("Correction one")).toBeVisible();

  group.release();
  await expect(app.timeline.text("Second task finished.")).toBeVisible();
  await expect(stack).toHaveAttribute("aria-expanded", "true");
  await expect(app.timeline.text("Correction one")).toBeVisible();

  expect(model.requests).toHaveLength(4);
  expect(model.requests.slice(-2).map((request) => request.prompt)).toEqual(["Task B", "Edited task"]);
  await expect(editor).toHaveText("Keep my draft");
});

test("a shared reply stacks three prompts without merging their message actions", async ({app, model}) => {
  const held = model.hold({before: "Starting", after: " done."});
  model.reply("All three addressed.");

  await app.composer.send("Begin");
  await held.started;
  await expect(app.timeline.text(/Starting/)).toBeVisible();

  const messages = ["Keep the URLs", "Preserve the query", "Test redirects"];
  for (const [index, text] of messages.entries()) {
    await app.composer.editor.fill(text);
    await app.composer.editor.press("Enter");
    await expect(app.page.getByText(`${index + 1} pending message${index ? "s" : ""}`, {exact: true})).toBeVisible();
  }

  held.release();
  await expect(app.timeline.text("All three addressed.")).toBeVisible();

  const stack = app.timeline.root.getByRole("button", {name: "3 messages", exact: true});
  await expect(stack).toHaveAttribute("aria-expanded", "false");
  await expect(app.timeline.text("Keep the URLs")).toBeHidden();
  await expect(app.timeline.text("Test redirects")).toBeVisible();

  await stack.focus();
  await stack.press("Enter");
  await expect(stack).toHaveAttribute("aria-expanded", "true");
  for (const text of messages) await expect(app.timeline.text(text)).toBeVisible();
  await stack.press("Space");
  await expect(app.timeline.text("Preserve the query")).toBeHidden();

  await stack.click();
  const middle = app.timeline.root.getByRole("article").filter({hasText: "Preserve the query"});
  await middle.hover();
  await expect(middle.getByRole("button", {name: "Copy message"})).toBeVisible();
  await middle.getByRole("button", {name: "Revert to this message"}).click();

  await expect(stack).toHaveCount(0);
  await expect(app.timeline.text("Keep the URLs")).toBeVisible();
  await expect(app.timeline.text("All three addressed.")).toHaveCount(0);
  await expect(app.composer.editor).toHaveText("Preserve the query");
  expect(model.requests).toHaveLength(2);
});

test("shows only Cancel and Save in the toolbar while editing a pending message", async ({app, model}) => {
  const held = model.hold({before: "Busy"});
  await app.composer.send("Begin");
  await held.started;
  await expect(app.timeline.text(/Busy/)).toBeVisible();

  await app.composer.editor.fill("Next task");
  await app.composer.editor.press("Alt+Enter");

  const button = (name: string) => app.page.getByRole("button", {name, exact: true});
  await button("Expand pending messages").click();
  await button("Edit Next task").click();
  await expect(button("Save")).toBeVisible();

  const controls = ["Attach files", "Show context usage", "Select model", "Select reasoning level", "Stop streaming"];
  for (const name of controls) await expect(button(name)).toBeHidden();

  for (const width of [1250, 390]) {
    await app.page.setViewportSize({width, height: 800});
    await expect(button("Save")).toBeInViewport({ratio: 1});
    await expect(button("Cancel")).toBeInViewport({ratio: 1});
  }

  await button("Cancel").click();
  for (const name of controls) await expect(button(name)).toBeVisible();
  await app.composer.stop();
});

test("bounds pointer drags to queued rows and holds the drop while the server replies", async ({app, model}) => {
  const held = model.hold({before: "Busy"});
  await app.composer.send("Begin");
  await held.started;
  await expect(app.timeline.text(/Busy/)).toBeVisible();

  const {page} = app;
  for (const [index, text] of ["Task A", "Task B", "Task C", "Correction"].entries()) {
    await app.composer.editor.fill(text);
    await app.composer.editor.press(index === 3 ? "Enter" : "Alt+Enter");
    await expect(page.getByText(`${index + 1} pending message${index ? "s" : ""}`, {exact: true})).toBeVisible();
  }

  const replies = await app.reloadWithReplyGate();
  const expand = page.getByRole("button", {name: "Expand pending messages"});
  await expand.click();
  const group = page.getByRole("group", {name: "Queued messages"});
  const handle = group.getByRole("button", {name: "Move Task B", exact: true});
  await handle.hover();

  const top = (await group.getByText("Task C", {exact: true}).boundingBox())!.y;
  const bottom = (await group.getByText("Task A", {exact: true}).boundingBox())!.y;
  const start = (await handle.boundingBox())!;
  const x = start.x + start.width / 2;

  await page.mouse.down();
  const overlay = page.getByText("Task B", {exact: true}).last();
  for (const target of [top, bottom]) {
    await page.mouse.move(x, target + (target === top ? -120 : 120), {steps: 10});
    await expect(page.getByText("Task B", {exact: true})).toHaveCount(2);
    await expect.poll(async () => Math.abs((await overlay.boundingBox())!.y - target)).toBeLessThan(1);
  }

  replies.pause();
  await page.mouse.up();
  const first = group.getByRole("button", {name: /^Move /}).first();
  await expect(first).toHaveAccessibleName("Move Task B");
  await replies.waitForReply();
  await expect(page.getByText("Task B", {exact: true})).toHaveCount(1);
  await expect(first).toHaveAccessibleName("Move Task B");

  replies.release();
  // The held reply can be for opening the inbox, before the reorder has even been dispatched.
  await expect(first).toBeEnabled();
  await app.reload();
  await expand.click();
  await expect(first).toHaveAccessibleName("Move Task B");
  await app.composer.stop();
});

test("keeps commands and newline shortcuts out of the busy inbox", async ({app, model}) => {
  const held = model.hold({before: "Busy"});
  await app.composer.send("Begin");
  await held.started;
  await expect(app.timeline.text(/Busy/)).toBeVisible();

  const {editor} = app.composer;
  await editor.fill("/undo");
  await editor.press("Alt+Enter");
  await expect(editor).toHaveText("/undo");

  await editor.press("ControlOrMeta+a");
  await editor.pressSequentially("First");
  for (const key of ["Shift+Enter", "Control+Enter", "Meta+Enter"]) {
    await editor.press(key);
    await editor.pressSequentially("next");
  }
  await expect(editor).toHaveText("Firstnextnextnext");
  await expect(app.page.getByText(/pending message/)).toHaveCount(0);

  model.reply("Multiline received.");
  await editor.press("Enter");
  await expect(app.page.getByText("1 pending message")).toBeVisible();

  held.release();
  await expect(app.timeline.text("Multiline received.")).toBeVisible();
  expect(model.requests.at(-1)?.prompt).toBe("First\nnext\nnext\nnext");
});

test("stacks steers by tool round while streaming and inside Worked for", async ({app, model}) => {
  const tool = {name: "bash", arguments: {command: "pwd"}};
  const first = model.hold({after: tool});
  const second = model.hold({after: tool});
  model.reply("All done.");

  await app.composer.send("Check the project");
  await first.started;

  const steer = async (texts: string[]) => {
    for (const [index, text] of texts.entries()) {
      await app.composer.editor.fill(text);
      await app.page.getByRole("button", {name: "Steer", exact: true}).click();
      await expect(app.page.getByText(`${index + 1} pending message${index ? "s" : ""}`, {exact: true})).toBeVisible();
    }
  };

  await steer(["Keep the URLs", "Preserve the query", "Check redirects"]);
  first.release();
  await second.started;

  const stack = app.timeline.root.getByRole("button", {name: /Steered.*3 messages/});
  await expect(stack).toHaveAttribute("aria-expanded", "false");
  await expect(app.timeline.text("Check redirects")).toBeVisible();
  await expect(app.timeline.text("Keep the URLs")).toBeHidden();
  await stack.click();
  await expect(app.timeline.text("Keep the URLs")).toBeVisible();

  await steer(["Check mobile", "Check desktop"]);
  second.release();
  await expect(app.timeline.text("All done.")).toBeVisible();

  const work = app.timeline.root.getByRole("button", {name: /Worked for/});
  await expect(work).toHaveAttribute("aria-expanded", "false");
  await expect(stack).toBeHidden();
  await work.click();
  await expect(stack).toHaveAttribute("aria-expanded", "true");

  const later = app.timeline.root.getByRole("button", {name: /Steered.*2 messages/});
  await expect(later).toHaveAttribute("aria-expanded", "false");
  await later.click();
  await expect(app.timeline.text("Check mobile")).toBeVisible();

  const correction = app.timeline.root.getByRole("article").filter({hasText: "Preserve the query"});
  await correction.hover();
  await expect(correction.getByRole("button", {name: "Copy message"})).toBeVisible();
  await expect(correction.getByRole("button", {name: "Revert to this message"})).toHaveCount(0);

  await stack.click();
  await expect(app.timeline.text("Keep the URLs")).toBeHidden();
  await expect(app.timeline.text("Check mobile")).toBeVisible();
  expect(model.requests).toHaveLength(3);
});

test("folds a steered user bubble inside Worked for", async ({app, model}) => {
  const held = model.hold({after: {name: "bash", arguments: {command: "pwd"}}});
  model.reply("Corrected.");

  await app.composer.send("Look around");
  await held.started;

  await app.composer.editor.fill("Use the current folder");
  await app.page.getByRole("button", {name: "Steer", exact: true}).click();
  await expect(app.page.getByText("1 pending message")).toBeVisible();

  held.release();
  await expect(app.timeline.text("Corrected.")).toBeVisible();

  const work = app.timeline.root.getByRole("button", {name: /Worked for/});
  const correction = app.timeline.root.getByRole("article").filter({hasText: "Use the current folder"});
  await expect(work).toHaveAttribute("aria-expanded", "false");
  await expect(correction).toHaveCount(0);

  await work.click();
  await expect(work).toHaveAttribute("aria-expanded", "true");
  await expect(app.timeline.text("Use the current folder")).toHaveCount(1);
  const label = correction.getByText("Steered", {exact: true});
  await expect(label).toBeVisible();
  await expect(label.locator("svg")).toBeVisible();

  await correction.hover();
  await expect(correction.getByRole("button", {name: "Copy message"})).toBeVisible();
  await expect(correction.getByRole("button", {name: "Revert to this message"})).toHaveCount(0);

  await work.click();
  await expect(work).toHaveAttribute("aria-expanded", "false");
  await expect(correction).toHaveCount(0);

  await app.reload();
  await expect(work).toHaveAttribute("aria-expanded", "false");
  await expect(correction).toHaveCount(0);
  await work.click();
  await expect(label).toBeVisible();

  await app.composer.command("undo");
  await expect(app.composer.editor).toHaveText("Look around");
  await expect(correction).toHaveCount(0);
  expect(model.requests).toHaveLength(2);
});

test("discards dirty edits if the message runs before Save", async ({app, model}) => {
  const held = model.hold({after: "Done."});
  model.reply("Task complete.");

  await app.composer.send("Begin");
  await held.started;

  const {editor} = app.composer;
  await editor.fill("Next task");
  await expect(app.page.getByRole("button", {name: "Steer", exact: true})).toBeEnabled();
  await editor.press("Alt+Enter");

  await app.page.getByRole("button", {name: "Expand pending messages"}).click();
  await app.page.getByRole("button", {name: "Edit Next task"}).click();
  await expect(editor).toHaveText("Next task");
  await expect(editor).toBeFocused();
  await editor.pressSequentially("Not saved");

  held.release();
  await expect(app.page.getByText("Your unsaved edit was discarded.")).toBeVisible();
  await expect(editor).toHaveText("");
  await expect(app.timeline.text("Task complete.")).toBeVisible();
  expect(model.requests.at(-1)?.prompt).toBe("Next task");
});

test("delivery closes an untouched edit without a warning or loss of the ordinary draft", async ({app, model}) => {
  const held = model.hold({before: "Busy"});
  model.reply("All done.");

  await app.composer.send("Begin");
  await held.started;
  await expect(app.timeline.text(/Busy/)).toBeVisible();

  const {editor} = app.composer;
  await editor.fill("Next task");
  await editor.press("Alt+Enter");
  await app.page.getByRole("button", {name: "Expand pending messages"}).click();

  await editor.fill("Keep this");
  await app.page.getByRole("button", {name: "Edit Next task"}).click();
  await expect(editor).toHaveText("Next task");

  held.release();
  await expect(app.timeline.text("All done.")).toBeVisible();
  await expect(editor).toHaveText("Keep this");
  await expect(app.page.getByText("Your unsaved edit was discarded.")).toHaveCount(0);
});

test("two tabs cannot overwrite a concurrent edit and Cancel restores the original draft", async ({app, model, context}) => {
  const held = model.hold({after: "Done."});
  model.reply("Task complete.");

  await app.composer.send("Begin");
  await held.started;

  const {editor} = app.composer;
  await app.composer.attach({name: "notes.txt", mimeType: "text/plain", buffer: Buffer.from("notes & details")});
  await expect(app.page.getByRole("button", {name: "Remove notes.txt"})).toBeVisible();
  await editor.fill("Initial");
  await app.page.keyboard.down("Alt");
  await app.page.getByRole("button", {name: "Queue message"}).click({modifiers: ["Alt"]});
  await app.page.keyboard.up("Alt");

  const other = await context.newPage();
  await other.goto(app.page.url());
  await editor.fill("Saved draft");
  for (const page of [app.page, other]) {
    await page.getByRole("button", {name: "Expand pending messages"}).click();
    await page.getByRole("button", {name: /^Edit Initial/}).click();
    await expect(page.getByRole("textbox", {name: "Message"})).toHaveText("Initial");
  }

  const second = other.getByRole("textbox", {name: "Message"});
  await expect(second).toBeFocused();
  await second.press("ControlOrMeta+a");
  await second.pressSequentially("From second tab");
  await other.getByRole("button", {name: "Save", exact: true}).click();
  await expect(app.page.getByText(/From second tab/)).toBeVisible();

  await editor.press("ControlOrMeta+a");
  await editor.pressSequentially("Conflicting edit");
  await app.page.getByRole("button", {name: "Save", exact: true}).click();
  await expect(app.page.getByText(/message changed elsewhere/)).toBeVisible();
  await expect(editor).toHaveText("Conflicting edit");
  await app.page.getByRole("button", {name: "Cancel", exact: true}).click();
  await expect(editor).toHaveText("Saved draft");
  await other.close();

  held.release();
  await expect(app.timeline.text("Task complete.")).toBeVisible();
  expect(model.requests.at(-1)?.prompt).toContain("From second tab");
  expect(model.requests.at(-1)?.prompt).toContain("notes &amp; details");
});

test("forks a completed reply while busy without copying pending inputs", async ({app, model}) => {
  model.reply("First answer.");
  await app.composer.send("First");
  await expect(app.timeline.text("First answer.")).toBeVisible();

  const held = model.hold({before: "Busy"});
  await app.composer.send("Second");
  await held.started;
  await expect(app.timeline.text(/Busy/)).toBeVisible();

  await app.composer.editor.fill("Not copied");
  await app.composer.editor.press("Alt+Enter");
  await expect(app.page.getByText("1 pending message")).toBeVisible();

  await app.timeline.forkFrom("First answer.");
  await expect(app.timeline.text("First answer.")).toBeVisible();
  await expect(app.timeline.text("Second")).toHaveCount(0);
  await expect(app.page.getByText("1 pending message")).toHaveCount(0);

  await app.page.goBack();
  await expect(app.page.getByText("1 pending message")).toBeVisible();
  await app.composer.stop();
});

test("changes the next request's model without losing queued images", async ({app, model}) => {
  const held = model.hold({before: "Busy"});
  model.reply("Task complete.");

  await app.composer.send("Begin");
  await held.started;
  await expect(app.timeline.text(/Busy/)).toBeVisible();

  const {editor} = app.composer;
  const chooseText = async () => {
    await app.page.getByRole("button", {name: "Select model"}).click();
    await app.page.getByText("Text Only", {exact: true}).click();
  };

  await app.composer.attach({
    name: "sample.png",
    mimeType: "image/png",
    buffer: Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAAC0lEQVR4nGNgAAIAAAUAAXpeqz8AAAAASUVORK5CYII=", "base64"),
  });
  await expect(app.page.getByRole("button", {name: "Remove sample.png"})).toBeVisible();
  await editor.fill("Inspect");
  await editor.press("Alt+Enter");
  await expect(app.page.getByText("1 pending message")).toBeVisible();

  await editor.fill("Next task");
  await editor.press("Alt+Enter");
  await expect(app.page.getByText("2 pending messages")).toBeVisible();

  await chooseText();
  await expect(app.page.getByText(/cannot accept queued images/)).toBeVisible();

  await app.page.getByRole("button", {name: "Expand pending messages"}).click();
  await app.page.getByRole("button", {name: /^Remove Inspect/}).click();
  await expect(app.page.getByText("1 pending message")).toBeVisible();
  await chooseText();
  await expect(app.page.getByRole("button", {name: "Select model"})).toContainText("Text Only");

  held.release();
  await expect(app.timeline.text("Task complete.")).toBeVisible();
  expect(model.requests.map((request) => request.model)).toEqual(["scripted-model", "text-only"]);
});

test("a failed answer drops the queue without a second failure for each message", async ({app, model}) => {
  const held = model.hold({after: {name: "bash", arguments: {command: "pwd"}}});
  model.fail("Invalid API key for this model.", 401);

  await app.composer.send("Begin");
  await held.started;

  const {editor} = app.composer;
  await editor.fill("Later");
  await expect(app.page.getByRole("button", {name: "Steer", exact: true})).toBeEnabled();
  await editor.press("Alt+Enter");
  await expect(app.page.getByText("1 pending message")).toBeVisible();

  held.release();
  await expect(app.page.getByText(/Invalid API key/)).toBeVisible();
  await expect(app.page.getByText(/pending message|run_failed/)).toHaveCount(0);
  await expect(editor).toHaveText("");
});

test("the drawer only edits or removes pending inputs and Stop discards the rest", async ({app, model}) => {
  const held = model.hold({before: "Partial output"});
  await app.composer.send("Begin");
  await held.started;
  await expect(app.timeline.text(/Partial output/)).toBeVisible();

  const {editor} = app.composer;
  for (const [i, text] of ["Correction", "Later", "Remove me"].entries()) {
    await editor.fill(text);
    await editor.press(i === 0 ? "Enter" : "Alt+Enter");
    await expect(app.page.getByText(`${i + 1} pending message${i ? "s" : ""}`, {exact: true})).toBeVisible();
  }

  await app.page.getByRole("button", {name: "Expand pending messages"}).click();
  await app.page.getByRole("button", {name: "Remove Remove me"}).click();
  await expect(app.page.getByText("2 pending messages")).toBeVisible();

  for (const text of ["Correction", "Later"]) {
    const row = app.page.getByTitle(text, {exact: true}).locator("..");
    await expect(row.getByRole("button")).toHaveCount(2);
    await expect(row.getByRole("button", {name: `Edit ${text}`})).toBeEnabled();
    await expect(row.getByRole("button", {name: `Remove ${text}`})).toBeEnabled();
  }

  await app.composer.stop();
  await expect(app.page.getByText(/pending message/)).toHaveCount(0);
  await expect(app.timeline.text(/Partial output/)).toBeVisible();
  expect(model.requests.map((request) => request.prompt)).toEqual(["Begin"]);
});
