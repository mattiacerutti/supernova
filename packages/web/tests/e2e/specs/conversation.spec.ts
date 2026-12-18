import {expect, test} from "@tests/e2e/harness/fixtures";
import {ScriptedModel} from "@tests/e2e/harness/model-server";

test.describe("a conversation", () => {
  test("streams the answer, titles the session, and survives a reload", async ({app, model}) => {
    model.reply("Here is the plan.");

    await app.composer.send("Plan the refactor");

    await expect(app.page).toHaveURL(/\/session\/(?!new)[^/?]+$/);
    await expect(app.timeline.text("Here is the plan.")).toBeVisible();
    await expect(app.sessionTitle()).toHaveText(ScriptedModel.title);
    await expect(app.sidebar.session(ScriptedModel.title)).toBeVisible();
    await expect(app.page.getByRole("button", {name: "Send message"})).toBeVisible();

    await app.reload();
    await app.timeline.expectExchange("Plan the refactor", "Here is the plan.");
  });

  test("shows code in an answer highlighted for its language, and after a reload", async ({app, model}) => {
    model.reply("Here it is:\n\n```ts\nconst answer: number = 42;\n```");

    await app.composer.send("Show me the code");

    // Highlighting replaces the plain block once it is ready; each token is its own colored span.
    const token = (text: string) => app.timeline.root.locator("pre.shiki .line > span").filter({hasText: new RegExp(`^\\s*${text}\\s*$`)});
    await expect(token("const")).toBeVisible();
    const keywordColor = await token("const").evaluate((element) => getComputedStyle(element).color);
    const numberColor = await token("42").evaluate((element) => getComputedStyle(element).color);
    expect(keywordColor).not.toBe(numberColor);

    await app.reload();
    await expect(token("const")).toHaveCSS("color", keywordColor);
  });

  test("sends the whole conversation to the model on the next turn", async ({app, model}) => {
    model.reply("First answer.").reply("Second answer.");

    await app.composer.send("First question");
    await expect(app.timeline.text("First answer.")).toBeVisible();
    await app.composer.send("Second question");
    await expect(app.timeline.text("Second answer.")).toBeVisible();

    const [, second] = model.requests;
    expect(second?.messages.filter((message) => message.role !== "system" && message.role !== "developer").map((message) => message.role)).toEqual(["user", "assistant", "user"]);
    expect(second?.prompt).toBe("Second question");
  });

  test("shows a stream as it arrives, once, while the user switches sessions and back", async ({app, model}) => {
    model.reply("Other answer.");
    await app.composer.send("Other session");
    await expect(app.timeline.text("Other answer.")).toBeVisible();
    await app.sidebar.rename(ScriptedModel.title, "Other");

    await app.page.getByRole("button", {exact: true, name: /^New session in /}).click();
    const held = model.hold({before: "Partial answer", after: " finished."});
    await app.composer.send("Long question");
    await held.started;
    await expect(app.timeline.text(/Partial answer/)).toBeVisible();

    await app.sidebar.open("Other");
    await app.sidebar.open(ScriptedModel.title);
    await expect(app.timeline.text("Long question")).toHaveCount(1);

    held.release();
    await expect(app.timeline.text("Partial answer finished.")).toBeVisible();
    await app.timeline.expectExchange("Long question");
  });

  test("reconnects to a running answer after a reload; the server owns it, not the page", async ({app, model}) => {
    const held = model.hold({before: "Started", after: " and completed."});
    await app.composer.send("Keep going");
    await held.started;

    await app.reload();
    await expect(app.page.getByRole("button", {name: "Stop streaming"})).toBeVisible();
    held.release();

    await expect(app.timeline.text("Started and completed.")).toBeVisible();
    await app.timeline.expectExchange("Keep going", "Started and completed.");
  });

  test("Stop returns a message to the composer while its chat is still loading", async ({app, model, project}) => {
    model.reply("First answer").reply("Second answer");
    await app.composer.send("First question");
    await expect(app.timeline.text("First answer")).toBeVisible();
    await app.sidebar.rename(ScriptedModel.title, "First chat");
    await project.project.startSession();
    await app.composer.send("Second question");
    await expect(app.timeline.text("Second answer")).toBeVisible();

    // Start with a cold chat reference, then hold the server's replies until after Stop.
    let paused = false;
    const queued: Array<() => void> = [];
    await app.page.routeWebSocket(/\/ws$/, (ws) => {
      ws.connectToServer().onMessage((message) => {
        if (paused) queued.push(() => ws.send(message));
        else ws.send(message);
      });
    });
    await app.reload();
    await expect(app.timeline.text("Second answer")).toBeVisible();
    await expect(app.composer.editor).toBeEditable();
    paused = true;
    await app.sidebar.open("First chat");
    await app.composer.send("Do not send");
    await app.composer.stop();
    await expect(app.composer.editor).toHaveText("Do not send");
    paused = false;
    for (const deliver of queued) deliver();
    await expect(app.timeline.text("First answer")).toBeVisible();
    await expect(app.composer.editor).toHaveText("Do not send");
    await expect(app.timeline.text("Do not send")).toHaveCount(0);
    expect(model.requests).toHaveLength(2);
  });

  test("stops an answer and keeps what streamed, then takes the next message", async ({app, model}) => {
    const held = model.hold({before: "Half an answer"});
    await app.composer.send("Start something");
    await held.started;
    await expect(app.timeline.text(/Half an answer/)).toBeVisible();

    await app.composer.stop();
    model.reply("Fresh answer.");
    await app.composer.send("Something else");

    await expect(app.timeline.text("Fresh answer.")).toBeVisible();
    await app.timeline.expectExchange("Start something", "Something else");
  });

  test("shows a provider's error and takes the next message", async ({app, model}) => {
    // Not a retryable failure (rate limits and overload are retried), so it ends the turn at once.
    model.fail("Invalid API key for this model.", 401);
    await app.composer.send("Try this");

    await expect(app.timeline.text(/Invalid API key for this model\./)).toBeVisible();
    await expect(app.page.getByRole("button", {name: "Send message"})).toBeVisible();

    model.reply("Worked this time.");
    await app.composer.send("Try again");
    await expect(app.timeline.text("Worked this time.")).toBeVisible();
  });

  test("keeps a running chat behind Show more until it finishes, then marks it unseen on the first page", async ({app, model, project}) => {
    const first = model.hold({after: {name: "bash", arguments: {command: "pwd"}}});
    await app.composer.send("Question A");
    await first.started;
    await app.sidebar.rename(ScriptedModel.title, "Session A");

    for (let i = 1; i <= 5; i++) {
      await project.project.startSession();
      model.reply(`Answer ${i}`);
      await app.composer.send(`Question ${i}`);
      await expect(app.timeline.text(`Answer ${i}`)).toBeVisible();
    }
    const more = app.sidebar.root.getByRole("button", {name: "Show more"});
    await expect(more).toBeVisible();
    await expect(app.sidebar.session("Session A")).toHaveCount(0);

    const finished = app.sidebar.session("Session A").getByRole("status", {name: "Finished while closed"});
    const answer = model.hold({after: "Answer for A."});
    first.release();
    await answer.started;
    await app.reload();
    await expect(more).toBeVisible();
    await expect(app.sidebar.session("Session A")).toHaveCount(0);
    await more.click();
    await expect.poll(() => app.sidebar.titles()).toEqual([...Array(5).fill(ScriptedModel.title), "Session A"]);
    await expect(finished).toBeHidden();
    await app.sidebar.root.getByRole("button", {name: "Show less"}).click();
    await expect(app.sidebar.session("Session A")).toHaveCount(0);
    answer.release();
    await expect(finished).toBeVisible();
    await expect.poll(() => app.sidebar.titles()).toEqual(["Session A", ...Array(4).fill(ScriptedModel.title)]);
    await app.reload();
    await expect(finished).toBeVisible();
    await app.sidebar.open("Session A");
    await expect(app.timeline.text("Answer for A.")).toBeVisible();
    await expect(app.timeline.text("Question 5")).toHaveCount(0);
    await app.composer.editor.hover();
    await expect(finished).toHaveCount(0);
  });
});
