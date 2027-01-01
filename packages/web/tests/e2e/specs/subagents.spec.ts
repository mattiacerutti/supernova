import {expect, test} from "@tests/e2e/harness/fixtures";

function script(code: string) {
  return {name: "codemode", arguments: {code}};
}

test("same-name subagents stay inspectable while a sibling runs and after reload, but not from a fork", async ({app, model}) => {
  model.useTools([script(`return await Promise.all(['one','two'].map(prompt=>tools.agent({label:'Review',prompt})))`)]);
  model.reply("**finished**");
  const slow = model.hold({before: "in progress", after: " and done"});
  model.reply("Both reviewed.");
  await app.composer.send("Delegate reviews");
  await slow.started;
  const rows = app.timeline.tool(/^Open subagent Review$/);
  await expect(rows).toHaveCount(2);
  const pane = app.page.getByRole("region", {name: "Subagent Review"});
  const tabs = app.page.getByRole("tab", {name: "Subagent Review"});
  await rows.filter({hasText: "Ran subagent"}).click();
  await expect(pane).toContainText("finished");
  await expect(pane.getByText("Model", {exact: true})).toBeVisible();
  await expect(pane.getByText("Provider", {exact: true})).toBeVisible();
  await expect(pane.getByText("Thinking", {exact: true})).toBeVisible();
  await expect(pane.getByRole("button", {name: "Stop subagent"})).toHaveCount(0);
  const timelineBottom = await app.timeline.root.evaluate((element) => element.getBoundingClientRect().bottom);
  const childTimeline = pane.getByRole("region", {name: "Subagent timeline"});
  await expect.poll(() => childTimeline.evaluate((element) => element.getBoundingClientRect().bottom)).toBeCloseTo(timelineBottom, 0);
  await rows.filter({hasText: "Running subagent"}).click();
  await expect(pane).toContainText("in progress");
  await expect(tabs).toHaveCount(2);
  const stop = pane.getByRole("button", {name: "Stop subagent"});
  await expect(stop).toBeVisible();
  await expect.poll(() => childTimeline.evaluate((element) => element.getBoundingClientRect().bottom)).toBeCloseTo(timelineBottom, 0);
  const top = await stop.evaluate((button) => button.getBoundingClientRect().top);
  const mainStop = app.page.getByRole("button", {name: "Stop streaming"});
  expect(await mainStop.evaluate((button) => button.getBoundingClientRect().top)).toBeCloseTo(top, 0);
  const editor = app.composer.editor;
  const height = await editor.evaluate((element) => element.clientHeight);
  await editor.fill("A longer draft\nwith several\nlines of text");
  await expect.poll(() => editor.evaluate((element) => element.clientHeight)).toBeGreaterThan(height);
  await stop.click({trial: true});
  expect(await stop.evaluate((button) => button.getBoundingClientRect().top)).toBeCloseTo(top, 0);
  await editor.fill("");
  await app.page.getByRole("button", {name: "Hide workspace"}).click();
  await expect(pane).toHaveCount(0);
  await rows.filter({hasText: "Running subagent"}).click();
  await expect(pane).toContainText("in progress");
  await rows.filter({hasText: "Ran subagent"}).click();
  await expect(tabs).toHaveCount(2);
  await expect(pane).toContainText("finished");
  slow.release();
  await expect(app.timeline.text("Both reviewed.")).toBeVisible();
  expect(model.requests.at(-1)?.toolResults[0]).toContain("**finished**");
  await app.reload();
  await tabs.last().click();
  await expect(pane).toContainText("and done");
  await app.page.getByRole("button", {name: "Close Subagent Review"}).last().click();
  await app.timeline.expandWork("Ran 2 subagents");
  await app.timeline.tool(/^Ran script.*2 calls/).click();
  await expect(rows).toHaveCount(2);
  await app.timeline.forkFrom("Both reviewed.");
  await expect(app.timeline.forkDivider()).toBeVisible();
  await app.timeline.expandWork("Ran 2 subagents");
  await app.timeline.tool(/^Ran script.*2 calls/).click();
  await expect(rows).toHaveCount(0);
  await expect(app.timeline.tool(/^Ran subagent/).first()).toBeDisabled();
});

test("stopping a child rejects only its call and leaves its transcript openable", async ({app, model}) => {
  model.useTools([script(`return await Promise.all(['left','right'].map(prompt=>tools.agent({prompt}).catch(e=>String(e))))`)]);
  const a = model.hold({before: "partial A", after: " finished"});
  const b = model.hold({before: "partial B", after: " finished"});
  model.reply("One stopped.");
  await app.composer.send("Run a pair");
  await Promise.all([a.started, b.started]);
  await app.timeline.tool(/^Open subagent left/).click();
  const stop = app.page.getByRole("button", {name: "Stop subagent"});
  await stop.click();
  await expect(stop).toHaveCount(0);
  await app.timeline.tool(/^Open subagent right/).click();
  await expect(stop).toBeVisible();
  a.release();
  b.release();
  await expect(app.timeline.text("One stopped.")).toBeVisible();
  expect(model.requests.at(-1)?.toolResults[0]).toMatch(/aborted.*finished/);
  await app.reload();
  await app.timeline.expandWork("Ran 2 subagents · 1 failed");
  await app.timeline.tool(/^Ran script.*2 calls.*1 failed/).click();
  await app.timeline.tool(/^Open subagent left/).click();
  await expect(app.page.getByRole("region", {name: "Subagent timeline"})).toContainText("left");
});

test("stopping a script keeps its finished and interrupted subagents inspectable", async ({app, model}) => {
  model.useTools([script(`await tools.agent({prompt:'first'});await tools.agent({prompt:'second'})`)]);
  model.reply("ready");
  const running = model.hold({before: "working"});
  await app.composer.send("Delegate twice");
  await running.started;
  await app.timeline.tool(/^Open subagent second/).click();
  await expect(app.page.getByLabel("Subagent timeline")).toContainText("working");
  await app.composer.stop();
  running.release();
  await expect(app.page.getByRole("button", {name: "Stop subagent"})).toHaveCount(0);
  await app.reload();
  // An interrupted turn has no final response and shows its work summary directly.
  await app.timeline.tool(/^Ran 2 subagents · 1 failed/).click();
  await app.timeline.tool(/^Ran script.*2 calls/).click();
  await expect(app.timeline.tool(/^Open subagent second/)).toBeEnabled();
  await app.timeline.tool(/^Open subagent first/).click();
  await expect(app.page.getByRole("region", {name: "Subagent timeline"})).toContainText("ready");
});

test("only a created subagent can be opened after a rejected grant and an exhausted schema", async ({app, model}) => {
  model.useTools([script(`for(const options of [{tools:['unknown']},{schema:{type:'number'}}]) try{await tools.agent({prompt:'Check', ...options})}catch(e){text(String(e))}`)]);
  model.reply("wrong").reply("wrong again").reply("last attempt").reply("Unable to validate.");
  await app.composer.send("Check answers");
  await expect(app.timeline.text("Unable to validate.")).toBeVisible();
  await app.timeline.expandWork("Ran 1 subagent · called 1 tool · 2 failed");
  await app.timeline.tool(/^Ran script.*2 calls.*2 failed/).click();
  await expect(app.timeline.tool(/^Open subagent/)).toHaveCount(1);
  await app.timeline.tool(/^Open subagent Check/).click();
  await expect(app.page.getByLabel("Subagent timeline")).toContainText("last attempt");
  expect(model.requests.at(-1)?.toolResults[0]).toContain("three attempts");
});

test("a validation retry stays in the child and only the validated answer reaches the script", async ({app, model}) => {
  model.useTools([script(`const value=await tools.agent({prompt:'answer',schema:{type:'integer'}});return value+1`)]);
  model.reply("not an integer").reply("41").reply("Checked.");
  await app.composer.send("Try a number");
  await expect(app.timeline.text("Checked.")).toBeVisible();
  expect(model.requests[2]?.prompt).toContain("corrected JSON");
  expect(model.requests[3]?.toolResults[0]).toContain("42");
  expect(model.requests[3]?.toolResults[0]).not.toContain("not an integer");
  await app.timeline.expandWork("Ran 1 subagent");
  await app.timeline.tool(/^Ran script.*1 call/).click();
  await app.timeline.tool(/^Open subagent answer/).click();
  await expect(app.page.getByLabel("Subagent timeline")).toContainText("not an integer");
});
