import {expect, test} from "@tests/e2e/harness/fixtures";
import {ScriptedModel} from "@tests/e2e/harness/model-server";

test("archive, inspect without resuming, restore and delete a pinned conversation", async ({app, model}) => {
  const {page} = app;
  model.reply("Preserved response.");
  await app.composer.send("Remember this");
  await expect(app.timeline.text("Preserved response.")).toBeVisible();
  const url = page.url();
  await app.sidebar.rename(ScriptedModel.title, "Keep notes");
  await app.sidebar.act("Keep notes", "Pin chat");
  await app.sidebar.act("Keep notes", "Archive chat");
  await expect(app.sidebar.session("Keep notes")).toHaveCount(0);
  await page.goto("/settings/chats");
  const search = page.getByRole("textbox", {name: "Search archived chats"});
  await search.fill("does not match");
  await expect(page.getByText("No matching chats.")).toBeVisible();
  await search.fill("NOTES");
  await page.getByText("Keep notes", {exact: true}).click();
  const dialog = page.getByRole("dialog");
  await expect(dialog.getByText("Preserved response.")).toBeVisible();
  await expect(dialog.getByText("Remember this")).toBeVisible();
  await expect(dialog.getByRole("textbox")).toHaveCount(0);
  await dialog.getByRole("button", {name: "Restore chat"}).click();
  await expect(dialog).toHaveCount(0);
  await page.goto(url);
  await expect(app.timeline.text("Preserved response.")).toBeVisible();
  await expect(app.sidebar.session("Keep notes").getByRole("img", {name: "Pinned session"})).toBeVisible();
  await app.sidebar.act("Keep notes", "Delete chat…");
  await dialog.getByRole("button", {name: "Delete chat"}).click();
  await expect(page.getByRole("heading", {name: /What should we build in/})).toBeVisible();
  await app.reload();
  await expect(app.sidebar.session("Keep notes")).toHaveCount(0);
});

test("a running chat cannot be archived or deleted", async ({app, model}) => {
  const held = model.hold({before: "Busy", after: " done."});
  await app.composer.send("Wait");
  await held.started;
  try {
    const row = app.sidebar.session(ScriptedModel.title);
    await row.hover();
    await row.getByRole("button", {name: `Chat actions for ${ScriptedModel.title}`, exact: true}).click();
    await expect(app.page.getByRole("menuitem", {name: "Archive chat"})).toBeDisabled();
    await expect(app.page.getByRole("menuitem", {name: "Delete chat…"})).toBeDisabled();
  } finally {
    held.release();
  }
  await expect(app.timeline.text("Busy done.")).toBeVisible();
});

test("cleanup previews take effect only after confirmation and survive reload", async ({app}) => {
  const {page} = app;
  await page.goto("/settings/chats");
  const deletion = page.getByRole("button", {name: "Delete chats automatically"});
  const dialog = page.getByRole("dialog");
  await deletion.click();
  await page.getByRole("menuitem", {name: "30 days"}).click();
  await dialog.getByRole("button", {name: "Continue"}).click();
  await expect(dialog.getByText("Confirm permanent deletion")).toBeVisible();
  await dialog.getByRole("button", {name: "Cancel"}).click();
  await expect(deletion).toHaveText("Never");
  await deletion.click();
  await page.getByRole("menuitem", {name: "7 days"}).click();
  await dialog.getByRole("button", {name: "Continue"}).click();
  await dialog.getByRole("button", {name: "Enable automatic deletion"}).click();
  await expect(deletion).toHaveText("7 days");
  await page.reload();
  await expect(deletion).toHaveText("7 days");
  await deletion.click();
  await page.getByRole("menuitem", {name: /Never/}).click();
  await expect(deletion).toHaveText("Never");
  await expect(dialog).toHaveCount(0);
});
