import type {App} from "@tests/e2e/harness/app";
import {expect, test} from "@tests/e2e/harness/fixtures";
import {ScriptedModel} from "@tests/e2e/harness/model-server";

test.describe("managing sessions", () => {
  test.beforeEach(async ({app, model}) => {
    model.reply("First answer.");
    await app.composer.send("First question");
    await expect(app.timeline.text("First answer.")).toBeVisible();
  });

  test("a rename is kept, and a later generated title never replaces it", async ({app, model}) => {
    await app.sidebar.rename(ScriptedModel.title, "My refactor");
    await expect(app.sessionTitle()).toHaveText("My refactor");

    model.reply("Second answer.");
    await app.composer.send("Second question");
    await expect(app.timeline.text("Second answer.")).toBeVisible();

    await app.reload();
    await expect(app.sessionTitle()).toHaveText("My refactor");
    await expect(app.sidebar.session("My refactor")).toBeVisible();
  });

  test("a pinned session lists first, and stays pinned after a reload", async ({app, model}) => {
    await app.sidebar.rename(ScriptedModel.title, "Older");
    await app.page.getByRole("button", {exact: true, name: /^New session in /}).click();
    model.reply("Newer answer.");
    await app.composer.send("Newer question");
    await expect(app.timeline.text("Newer answer.")).toBeVisible();
    await app.sidebar.rename(ScriptedModel.title, "Newer");
    await expect.poll(() => app.sidebar.titles()).toEqual(["Newer", "Older"]);

    await app.sidebar.act("Older", "Pin chat");
    await expect.poll(() => app.sidebar.titles()).toEqual(["Older", "Newer"]);
    await expect(app.sidebar.session("Older").getByRole("img", {name: "Pinned session"})).toBeVisible();

    await app.reload();
    await expect.poll(() => app.sidebar.titles()).toEqual(["Older", "Newer"]);
  });

  test("a fork copies the conversation up to a message into a new session and leaves the original", async ({app, model}) => {
    model.reply("Second answer.");
    await app.composer.send("Second question");
    await expect(app.timeline.text("Second answer.")).toBeVisible();
    await app.sidebar.rename(ScriptedModel.title, "Original");
    const original = app.page.url();

    await app.timeline.forkFrom("First answer.");

    await app.timeline.expectExchange("First question", "First answer.");
    await expect(app.timeline.text("Second question")).toHaveCount(0);
    // The fork keeps the source's title; only its marker tells them apart.
    const forked = app.sidebar.forkOf("Original");
    await expect(forked).toHaveCount(1);

    await app.composer.command("undo");
    await expect(app.timeline.text("First question")).toHaveCount(0);
    await expect(app.timeline.forkDivider()).toHaveCount(0);
    await app.composer.command("redo");
    await expect(app.timeline.forkDivider()).toBeVisible();
    await app.timeline.expectExchange("First question", "First answer.");

    await app.page.goto(original);
    await app.timeline.expectExchange("First question", "First answer.", "Second question", "Second answer.");
  });

  test("a fork marks where its copied history ends and its own turns begin", async ({app, model}) => {
    await app.timeline.forkFrom("First answer.");
    const divider = app.timeline.forkDivider();
    await expect(divider).toBeVisible();

    model.reply("Fork answer.");
    await app.composer.send("Fork question");
    await expect(app.timeline.text("Fork answer.")).toBeVisible();
    const dividerBox = (await divider.boundingBox())!;
    expect((await app.timeline.text("First answer.").boundingBox())!.y).toBeLessThan(dividerBox.y);
    expect((await app.timeline.text("Fork question").boundingBox())!.y).toBeGreaterThan(dividerBox.y);

    await app.reload();
    await expect(app.timeline.forkDivider()).toHaveCount(1);
  });

  test("a forked session's details open beside it on hover and keyboard focus, and a plain session has none", async ({app}) => {
    await app.sidebar.rename(ScriptedModel.title, "Original");
    await app.timeline.forkFrom("First answer.");
    // The card opens after a hover delay; a controlled clock moves past it instead of waiting.
    await app.page.clock.install();
    await app.reload();
    const fork = app.sidebar.forkOf("Original");
    const plain = app.sidebar.session("Original").filter({hasNot: app.sidebar.forkMarker()});
    const details = app.sidebar.details("Original");

    await fork.hover();
    await app.page.clock.runFor(1_000);
    await expect(details).toContainText("Forked session");
    await app.page.mouse.move(0, 0);
    await expect(details).toHaveCount(0);

    // Tooltips open on keyboard focus only, so the row is reached with the keyboard.
    await fork.getByRole("button").first().focus();
    await app.page.keyboard.press("Shift+Tab");
    await app.page.keyboard.press("Tab");
    await expect(fork.getByRole("button").first()).toBeFocused();
    await expect(details).toContainText("Forked session");
    await app.page.keyboard.press("Escape");

    await plain.hover();
    // Past the open delay, so a card that was going to open has.
    await app.page.clock.runFor(1_000);
    await expect(details).toHaveCount(0);
  });

  test("the sidebar's activity time keeps counting while nothing changes", async ({app}) => {
    await app.page.clock.install();
    await app.reload();
    const row = app.sidebar.session(ScriptedModel.title);
    await expect(row.getByText("now", {exact: true})).toBeVisible();

    await app.page.clock.runFor("02:00");

    // Labels refresh on wall-clock minute boundaries, so two minutes later the label reads 1m or 2m.
    await expect(row.getByText(/^[12]m$/)).toBeVisible();
  });

  test("archiving a session removes it from the sidebar and returns to a new session", async ({app}) => {
    await app.sidebar.rename(ScriptedModel.title, "To archive");

    await app.sidebar.act("To archive", "Archive chat");

    await expect(app.page.getByRole("heading", {name: /What should we build in/})).toBeVisible();
    await expect(app.sidebar.session("To archive")).toHaveCount(0);
    await app.reload();
    await expect(app.sidebar.session("To archive")).toHaveCount(0);
  });
});

test.describe("starting a session", () => {
  test("focuses the composer on a new session, so typing needs no click", async ({app}) => {
    await expect(app.composer.editor).toBeFocused();
    await app.page.keyboard.type("Start building");
    await expect(app.composer.editor).toHaveText("Start building");
  });

  test("focuses the composer on a new session opened from the command palette", async ({app, model, project}) => {
    model.reply("Answer.");
    await app.composer.send("First");
    await expect(app.timeline.text("Answer.")).toBeVisible();

    await app.page.keyboard.press("ControlOrMeta+k");
    await app.page.getByRole("textbox", {name: "Search sessions and actions"}).fill("New session");
    await app.page.getByText("New session in…", {exact: true}).click();
    await app.page.getByRole("dialog").getByText(project.project.name, {exact: true}).click();
    await expect(app.page.getByRole("dialog")).toHaveCount(0);

    await expect(app.composer.editor).toBeFocused();
    await app.page.keyboard.type("From the palette");
    await expect(app.composer.editor).toHaveText("From the palette");
  });

  test("keeps one draft per project until it is sent, then starts a fresh one", async ({app, model, project}) => {
    model.reply("Other answer.");
    await app.composer.send("Other session");
    await expect(app.timeline.text("Other answer.")).toBeVisible();
    await project.project.startSession();
    await app.composer.editor.fill("Half-written");
    const draft = app.page.url();

    await app.sidebar.open(ScriptedModel.title);
    await project.project.startSession();
    expect(app.page.url(), "the draft is the project's one new session").toBe(draft);
    await expect(app.composer.editor).toBeFocused();
    await app.page.keyboard.type(" more");
    await expect(app.composer.editor).toHaveText("Half-written more");

    model.reply("Draft answer.");
    await app.composer.submit();
    await expect(app.timeline.text("Draft answer.")).toBeVisible();
    await expect(app.page).toHaveURL(`/session/${new URL(draft).searchParams.get("draft")}`);

    await project.project.startSession();
    expect(app.page.url(), "the next new session gets its own id").not.toBe(draft);
    await expect(app.composer.editor).toHaveText("");
    await expect(app.composer.editor).toBeFocused();
  });

  test.describe("in a new worktree", () => {
    const chooseWorktree = async (app: App) => {
      await app.page.getByRole("button", {name: "Select workspace"}).click();
      await app.page.getByRole("menu").getByRole("menuitem", {name: "New worktree"}).click();
    };

    test.use({projectFiles: {"README.md": "# Readme\n"}, projectGit: true});

    test("runs the session in its own checkout, leaving the project's untouched", async ({app, model, project}) => {
      model.useTools([{name: "write", arguments: {path: "from-worktree.txt", content: "w\n"}}], "Wrote it.");

      await chooseWorktree(app);
      await app.composer.send("Write a file");

      await expect(app.timeline.text("Wrote it.")).toBeVisible();
      await expect(app.sidebar.session(ScriptedModel.title).getByText(/^Worktree session on supernova\//)).toBeAttached();
      expect(await project.read("from-worktree.txt"), "the project's own checkout is untouched").toBeUndefined();
    });

    test("leaving a worktree while models are loading doesn't report a failure", async ({app, model, project}) => {
      model.reply("Ready to work.");
      await chooseWorktree(app);
      await app.composer.send("Open the checkout");
      await expect(app.timeline.text("Ready to work.")).toBeVisible();
      await project.project.startSession();

      let paused = false;
      const queued: Array<() => void> = [];
      await app.page.routeWebSocket(/\/ws$/, (ws) => {
        ws.connectToServer().onMessage((message) => {
          if (paused) queued.push(() => ws.send(message));
          else ws.send(message);
        });
      });
      await app.reload();
      await expect(app.composer.editor).toBeEditable();
      paused = true;
      await app.sidebar.open(ScriptedModel.title);
      await expect.poll(() => queued.length).toBeGreaterThan(0);
      await project.project.startSession();
      paused = false;
      for (const deliver of queued) deliver();
      await app.composer.type("$missing");
      await expect(app.page.getByText("No items", {exact: true})).toBeVisible();
      await expect(app.page.getByText("Unable to load models")).toHaveCount(0);
    });

    test("the composer follows the worktree's skills and files, not the project's", async ({app, model, project}) => {
      model.useTools(
        [
          {name: "write", arguments: {path: "checkout-only.txt", content: "local"}},
          {name: "write", arguments: {path: ".agents/skills/publish/SKILL.md", content: "---\nname: publish\ndescription: Publish this checkout\n---\nShip it."}},
        ],
        "Checkout ready."
      );
      await chooseWorktree(app);
      await app.composer.send("Set up my checkout");
      await expect(app.timeline.text("Checkout ready.")).toBeVisible();
      await app.composer.type("use $pub");
      await app.composer.suggestion("Publish").click();
      await app.composer.type("on @checkout-on");
      await app.composer.suggestion("checkout-only.txt").click();
      model.reply("Published.");
      await app.composer.submit();
      await expect(app.timeline.text("Published.")).toBeVisible();
      expect(model.requests.at(-1)?.prompt).toContain("Ship it.");
      expect(model.requests.at(-1)?.prompt).toContain("@checkout-only.txt");

      await project.project.startSession();
      await app.composer.type("$pub");
      await expect(app.page.getByText("No items", {exact: true})).toBeVisible();
    });

    test("that cannot be created returns to the new-session screen with the message kept", async ({app, project}) => {
      await chooseWorktree(app);
      // The base branch disappears between choosing it and sending, as when another tool deletes it.
      await project.git("branch", "-m", "main", "renamed");

      await app.composer.attach({buffer: Buffer.from("Keep this"), mimeType: "text/plain", name: "plan.txt"});
      await app.composer.send("Build the thing");

      await expect(app.page.getByText("Unable to start the session")).toBeVisible();
      await expect(app.page.getByRole("heading", {name: /What should we build in/})).toBeVisible();
      await expect(app.composer.editor).toHaveText("Build the thing");
      await expect(app.page.getByRole("button", {name: "Remove plan.txt"})).toBeVisible();
      await expect(app.sidebar.session(ScriptedModel.title)).toHaveCount(0);
    });
  });
});
