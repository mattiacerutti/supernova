import {expect, test} from "@tests/e2e/harness/fixtures";

function script(code: string) {
  return {name: "codemode", arguments: {code}};
}

test.use({projectFiles: {"notes.txt": "private intermediate result"}});

test("a script groups calls, reports the actual work and returns only selected output", async ({app, model, project}) => {
  const code = `const note = await tools.read({path: "notes.txt"});
await tools.write({path: "saved.txt", content: note});
return "Saved with models " + typeof models;`;
  model.useTools([script(code)], "Saved your note.");
  await app.composer.send("Copy my note");
  await expect(app.timeline.text("Saved your note.")).toBeVisible();
  expect(await project.read("saved.txt")).toContain("private intermediate result");
  const results = model.requests[1]!.toolResults;
  expect(results).toHaveLength(1);
  expect(results[0]).toContain("Saved with models undefined");
  expect(results[0]).not.toContain("private intermediate result");
  await app.reload();
  await app.timeline.expandWork("Edited 1 file · read 1 file");
  await expect(app.timeline.tool(/^Read\s*notes/)).toHaveCount(0);
  await app.timeline.tool(/^Ran script.*2 calls/).click();
  await expect(app.timeline.tool(/^Read\s*notes.txt/)).toBeVisible();
  await expect(app.timeline.tool(/^Wrote\s*saved.txt/)).toBeVisible();
  const source = app.timeline.tool(/^JavaScript$/);
  await source.click();
  await expect(app.page.getByRole("button", {name: "Copy", exact: true})).toBeVisible();
  await expect(app.timeline.root.locator("pre.shiki")).toContainText("const note = await tools.read");
  await source.click();
  await expect(source).toHaveAttribute("aria-expanded", "false");
  await app.timeline.tool(/^Output$/).click();
  await expect(app.timeline.text(/Saved with models undefined/)).toBeVisible();
});

test("long script calls keep their titles and count a file only once after reload", async ({app, model, project}) => {
  const code = `const content = "a".repeat(300);
await tools.write({content, path: "saved.txt"});
await tools.edit({edits: [{oldText: content, newText: "updated"}], path: "saved.txt"});
await tools.read({path: "./".repeat(110) + "saved.txt", offset: 1, limit: 2});
await tools.bash({command: "echo " + content + " done"});
await tools.web_fetch({url: "file:///" + content + "/offline"});`;
  model.useTools([script(code)], "Finished script.");
  await app.composer.send("Change and inspect the file");
  await expect(app.timeline.text("Finished script.")).toBeVisible();
  expect(await project.read("saved.txt")).toBe("updated");
  await app.reload();
  await app.timeline.expandWork("Ran 1 command · edited 1 file · read 1 file · fetched 1 page · 1 failed");
  await app.timeline.tool(/^Ran script.*5 calls/).click();
  const write = app.timeline.tool(/^Wrote\s*saved.txt/);
  await expect(write).toBeVisible();
  await expect(write).not.toContainText("content");
  await expect(app.timeline.tool(/^Edited\s*saved.txt/)).toBeVisible();
  await expect(app.timeline.tool(/^Read\s*saved.txt.*L1–2/)).toBeVisible();
  await expect(app.timeline.tool(/^Ran\s*echo .* done/)).toBeVisible();
  await expect(app.timeline.tool(/^Fetched\s*file:.*offline.*Failed/)).toBeVisible();
  await write.click();
  await expect(app.timeline.text(/"content":"aaaa/)).toBeVisible();
});

test("a script failure shows the nested error without double counting it", async ({app, model}) => {
  model.useTools([script('await tools.read({path: "absent.txt"})')], "File unavailable.");
  await app.composer.send("Try reading");
  await expect(app.timeline.text("File unavailable.")).toBeVisible();
  await app.timeline.expandWork("Read 1 file · 1 failed");
  await app.timeline.tool(/^Ran script.*1 call.*1 failed/).click();
  await expect(app.timeline.text(/Script error:/)).toBeVisible();
  await app.timeline.tool(/^Read\s*absent.txt.*Failed/).click();
  await expect(app.timeline.text(/ENOENT|not found|no such file/i).first()).toBeVisible();
});

test("Stop interrupts a running script after a nested call", async ({app, model}) => {
  model.useTools([script('await tools.read({path: "notes.txt"}); while (true) {}')]);
  await app.composer.send("Start a script");
  const scriptRow = app.timeline.tool(/^Running script.*1 call/);
  await expect(app.timeline.tool(/^Read\s*notes.txt/)).toBeVisible();
  await scriptRow.click();
  await expect(scriptRow).toHaveAttribute("aria-expanded", "false");
  await app.composer.stop();
  model.useTools([script('return "recovered"')], "Still working.");
  await app.composer.send("Run another script");
  await expect(app.timeline.text("Still working.")).toBeVisible();
  expect(model.requests.at(-1)?.toolResults[0]).toContain("recovered");
});

test("undo restores script values in the same session, but a fork starts with empty storage", async ({app, model}) => {
  model.useTools([script('store("key", "first value")')], "First saved.");
  await app.composer.send("Remember first");
  await expect(app.timeline.text("First saved.")).toBeVisible();
  model.useTools([script('store("key", "second value")')], "Second saved.");
  await app.composer.send("Remember second");
  await expect(app.timeline.text("Second saved.")).toBeVisible();
  await app.composer.command("undo");
  await expect(app.timeline.text("Second saved.")).toHaveCount(0);
  model.useTools([script('return load("key")')], "Recalled.");
  await app.composer.send("Recall");
  await expect(app.timeline.text("Recalled.")).toBeVisible();
  expect(model.requests.at(-1)?.toolResults[0]).toContain("first value");

  await app.timeline.forkFrom("First saved.");
  await expect(app.timeline.forkDivider()).toBeVisible();
  model.useTools([script('return load("key") ?? "empty store"')], "Checked fork.");
  await app.composer.send("Recall in the fork");
  await expect(app.timeline.text("Checked fork.")).toBeVisible();
  expect(model.requests.at(-1)?.toolResults[0]).toContain("empty store");
});
