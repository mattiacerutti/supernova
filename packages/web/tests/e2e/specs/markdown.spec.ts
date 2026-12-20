import {expect, test} from "@tests/e2e/harness/fixtures";

test("shows hard breaks once and wraps soft breaks like list continuations", async ({app, model}) => {
  model.reply("First  \nSecond\\\nThird\ncontinues\n\n- Third\n  continues");
  await app.composer.send("Write a short verse");

  const verse = app.timeline.root.getByRole("paragraph").filter({hasText: "First"});
  // Playwright's text matchers normalize the very whitespace under test.
  expect(await verse.innerText()).toBe("First\nSecond\nThird continues");
  expect(await app.timeline.root.getByRole("listitem").innerText()).toBe("Third continues");
});

test("wraps streaming prose without waiting for the reply to finish", async ({app, model}) => {
  const held = model.hold({before: "Morning light\nfills the sky.", after: "\n\nDone."});
  await app.composer.send("Describe the sunrise");
  await held.started;

  const prose = app.timeline.root.locator(".session-markdown").filter({hasText: "Morning light"});
  expect(await prose.innerText()).toBe("Morning light fills the sky.");
  held.release();
  await expect(app.timeline.text("Done.")).toBeVisible();
  expect(await prose.getByRole("paragraph").first().innerText()).toBe("Morning light fills the sky.");
});

test("formats completed reasoning and intermediate replies while the turn is still running", async ({app, model}) => {
  const answer = model
    .useTools([{thinking: "**Inspecting the project**"}, {name: "bash", arguments: {command: "ls"}}])
    .useTools([{text: "Checking hidden files with `ls -a`."}, {name: "bash", arguments: {command: "ls -a"}}])
    .hold({before: "The project", after: " is empty."});
  await app.composer.send("Summarize the project");
  await answer.started;

  await expect(app.timeline.root).toContainText("The project");
  await expect(app.timeline.root.locator("strong")).toHaveText("Inspecting the project");
  await expect(app.timeline.root.locator("code").filter({hasText: "ls -a"})).toBeVisible();
  answer.release();
  await expect(app.timeline.text("The project is empty.")).toBeVisible();
});

test("formats the active paragraph and keeps raw HTML literal during streaming and after reload", async ({app, model}) => {
  const held = model.hold({before: "**Inspecting the project** with `ls`<br>next", after: " step"});
  await app.composer.send("Explain the next step");
  await held.started;

  const reply = app.timeline.root;
  await expect(reply.locator("strong")).toHaveText("Inspecting the project");
  await expect(reply.locator("code")).toHaveText("ls");
  await expect(reply).toContainText("<br>next");
  held.release();
  await expect(reply).toContainText("<br>next step");
  await app.reload();
  await expect(reply.locator("strong")).toHaveText("Inspecting the project");
  await expect(reply).toContainText("<br>next step");
});

for (const [kind, before, after] of [
  ["a shorter marker", "````md\n```ts\nfirst\n```", "\nlast\n````"],
  ["a nested fence", "- Example\n\n    ```ts\n    first", "\n    last\n    ```"],
  ["a non-breaking space after the marker", "~~~ts\nfirst\n~~~\u00a0\nmore", "\nlast\n~~~"],
] as const) {
  test(`defers highlighting and Copy for an open code block with ${kind}`, async ({app, model}) => {
    const held = model.hold({before, after});
    await app.composer.send("Show a Markdown example");
    await held.started;

    const copy = app.timeline.root.getByRole("button", {name: "Copy", exact: true});
    await expect(copy).toBeDisabled();
    await expect(app.timeline.root.locator("pre.shiki")).toHaveCount(0);
    held.release();
    await expect(copy).toBeEnabled();
    await expect(app.timeline.root.locator("pre.shiki")).toContainText("last");
  });
}

test.describe("copying streamed code", () => {
  test.use({permissions: ["clipboard-read", "clipboard-write"]});

  const code = "const first = 1;\n\nconst last = 2;";
  const glob = 'const pattern = "src/**/*";';
  for (const [kind, markdown, expected] of [
    ["fenced block", `\`\`\`ts\n${code}\n\`\`\``, code],
    ["fence inside a list", "- Example\n\n    ~~~ts\n    const first = 1;\n\n    const last = 2;\n    ~~~\n\n  Next step", code],
    ["indented block with a glob", `    ${glob}\n    \n    run();`, `${glob}\n\nrun();`],
  ] as const) {
    test(`preserves the exact contents: ${kind}`, async ({app, model, page}) => {
      const held = model.hold({before: markdown, after: "\n\nAll done."});
      await app.composer.send("Show an example");
      await held.started;

      const block = app.timeline.root.locator("pre");
      if (kind === "fence inside a list") await expect(app.timeline.root.getByRole("listitem")).toContainText("Next step");
      expect(await block.innerText()).toBe(expected);
      await block.hover();
      await app.timeline.root.getByRole("button", {name: "Copy", exact: true}).click();
      await expect(app.timeline.text("Copied")).toBeVisible();
      expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(expected);
      held.release();
      await expect(app.timeline.text("All done.")).toBeVisible();
      expect(await block.innerText()).toBe(expected);
    });
  }
});

test("keeps list numbering and uses checkboxes instead of redundant bullets", async ({app, model}) => {
  model.reply("3. Build\n4. Test\n\n- [x] Reviewed\n- [ ] Published\n- Notes");
  await app.composer.send("Continue the release plan");

  const items = app.timeline.root.getByRole("listitem");
  await expect(app.timeline.root.getByRole("list").filter({hasText: "Build"})).toHaveAttribute("start", "3");
  await expect(items.filter({hasText: "Reviewed"})).toHaveCSS("list-style-type", "none");
  await expect(items.filter({hasText: "Published"})).toHaveCSS("list-style-type", "none");
  await expect(items.filter({hasText: "Notes"})).toHaveCSS("list-style-type", "disc");
});

test("aligns table headings and values by column", async ({app, model}) => {
  model.reply("| Job | Status | Time |\n| :--- | :---: | ---: |\n| Build | OK | 3 s |");
  await app.composer.send("Show timings");

  for (const role of ["columnheader", "cell"] as const) {
    const cells = app.timeline.root.getByRole(role);
    await expect(cells.nth(0)).toHaveCSS("text-align", "left");
    await expect(cells.nth(1)).toHaveCSS("text-align", "center");
    await expect(cells.nth(2)).toHaveCSS("text-align", "right");
  }
});

test("keeps deeper headings distinct from body text at the same scale as level three", async ({app, model}) => {
  model.reply("Guide\n\n### Overview\n#### Installation\n##### Requirements\n###### Versions\nBody text");
  await app.composer.send("Outline the guide");

  const heading = (level: number) => app.timeline.root.getByRole("heading", {level});
  const style = (level: number) =>
    heading(level).evaluate((element) => {
      const {fontWeight, fontSize, marginTop, marginBottom} = getComputedStyle(element);
      return {fontWeight, fontSize, marginTop, marginBottom};
    });
  const reference = await style(3);
  await expect(app.timeline.text("Body text")).not.toHaveCSS("font-weight", reference.fontWeight);
  for (const level of [4, 5, 6]) expect(await style(level)).toEqual(reference);
});
