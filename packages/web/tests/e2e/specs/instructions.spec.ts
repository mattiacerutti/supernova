import {expect, test} from "@tests/e2e/harness/fixtures";
import type {ModelRequest} from "@tests/e2e/harness/model-server";

function systemPrompt(request: ModelRequest | undefined): string {
  const system = request?.messages.find((message) => message.role === "system")?.content;
  return typeof system === "string" ? system : (system ?? []).map((part) => part.text ?? "").join("");
}

test.describe("a project's instructions and skills", () => {
  test.describe("with AGENTS.md and a skill", () => {
    test.use({
      projectFiles: {"AGENTS.md": "Always answer in French.", "CLAUDE.md": "Never read me."},
      projectSkills: [{name: "release-notes", description: "Writes release notes", instructions: "Group changes by kind."}],
    });

    test("removes a malformed skill from the open menu until its description is repaired", async ({app, project}) => {
      await app.composer.type("$release");
      const suggestion = app.composer.suggestion("Release Notes");
      await expect(suggestion).toBeVisible();
      const file = ".agents/skills/release-notes/SKILL.md";
      await project.write(file, "---\nname: release-notes\ndescription: [unfinished\n---\n");
      await expect(app.page.getByText("No items", {exact: true})).toBeVisible();
      await project.write(file, "---\nname: release-notes\ndescription: Group releases\n---\n");
      await expect(suggestion).toContainText("Group releases");
    });

    test("warns and sends the draft if a selected skill disappears before submission", async ({app, model, project}) => {
      await app.composer.type("use $release");
      await app.composer.suggestion("Release Notes").click();
      await project.remove(".agents/skills/release-notes/SKILL.md");
      model.reply("Sent without the skill.");
      await app.composer.submit();
      await expect(app.page.getByText("Could not read skill release-notes. Continuing without it.")).toBeVisible();
      await expect(app.timeline.text("Sent without the skill.")).toBeVisible();
      expect(model.requests[0]?.prompt).toContain("use release-notes");
      expect(model.requests[0]?.prompt).not.toContain("Group changes by kind.");
    });

    test("the model receives the project's AGENTS.md, not its CLAUDE.md, and the skill's name and description", async ({app, model}) => {
      model.reply("D'accord.");

      await app.composer.type("hello");
      await app.composer.submit();

      await expect(app.timeline.text("D'accord.")).toBeVisible();
      const system = systemPrompt(model.requests[0]);
      expect(system).toContain("Always answer in French.");
      expect(system).not.toContain("Never read me.");
      expect(system).toContain("<name>release-notes</name>");
      expect(system).toContain("<description>Writes release notes</description>");
      // Only its location: the model reads the instructions when it uses the skill.
      expect(system).not.toContain("Group changes by kind.");
    });
  });

  test("updates an open skill menu and the next request without interrupting the current turn", async ({app, model, project}) => {
    const request = model.hold({before: "Looking now.", after: {name: "read", arguments: {path: "notes.txt"}}});
    model.reply("Finished reading.");
    await project.write("notes.txt", "Example");
    await app.composer.send("Read the notes");
    await request.started;
    try {
      await app.composer.type("use $audit");
      await expect(app.page.getByText("No items", {exact: true})).toBeVisible();
      await project.write("AGENTS.md", "Answer in iambic pentameter.");
      await project.write(".agents/skills/audit/SKILL.md", "---\nname: audit\ndescription: Check the notes\n---\nCount each line.");
      await expect(app.composer.suggestion("Audit")).toContainText("Check the notes");
      expect(model.requests).toHaveLength(1);
      expect(systemPrompt(model.requests[0])).not.toContain("iambic pentameter");
    } finally {
      request.release();
    }
    await expect(app.timeline.text("Finished reading.")).toBeVisible();
    expect(JSON.stringify(model.requests[1]?.messages)).toContain("Answer in iambic pentameter.");
    expect(JSON.stringify(model.requests[1]?.messages)).toContain("Check the notes");

    await project.write(".agents/skills/audit/SKILL.md", "---\nname: audit\ndescription: Check again\n---\nCount paragraphs instead.");
    await expect(app.composer.suggestion("Audit")).toContainText("Check again");
    await app.composer.editor.press("Enter");
    model.reply("Counted.");
    await app.composer.submit();
    await expect(app.timeline.text("Counted.")).toBeVisible();
    expect(model.requests[2]?.prompt).toContain("Count paragraphs instead.");
  });

  test.describe("when skills can't be loaded", () => {
    test.use({projectFiles: {".agents/skills": "not a directory", "AGENTS.md": "Answer in Finnish."}});

    test("warns without blocking a send and recovers in the same chat", async ({app, model, project}) => {
      model.reply("First answer.");
      await app.composer.send("Start anyway");
      await expect(app.page.getByText("Could not load instructions and skills. Continuing without them for now.")).toBeVisible();
      await expect(app.timeline.text("First answer.")).toBeVisible();
      expect(systemPrompt(model.requests[0])).not.toContain("Answer in Finnish.");
      await app.composer.type("use $fixed");
      await project.remove(".agents/skills");
      await project.write(".agents/skills/fixed/SKILL.md", "---\nname: fixed\ndescription: Working now\n---\nConfirm recovery.");
      await app.composer.suggestion("Fixed").click();
      model.reply("Recovered.");
      await app.composer.submit();
      await expect(app.timeline.text("Recovered.")).toBeVisible();
      expect(JSON.stringify(model.requests[1]?.messages)).toContain("Answer in Finnish.");
      expect(model.requests[1]?.prompt).toContain("Confirm recovery.");
    });
  });

  test.describe("with only CLAUDE.md", () => {
    test.use({projectFiles: {"CLAUDE.md": "Answer in one word."}});

    test("the model receives CLAUDE.md where the project has no AGENTS.md", async ({app, model}) => {
      model.reply("Sure.");

      await app.composer.type("hello");
      await app.composer.submit();

      await expect(app.timeline.text("Sure.")).toBeVisible();
      expect(systemPrompt(model.requests[0])).toContain("Answer in one word.");
    });
  });

  test.describe("with skills only in Pi's folder", () => {
    test.use({projectFiles: {".pi/skills/pi-only/SKILL.md": "---\nname: pi-only\ndescription: From Pi's folder\n---\nPi body\n"}});

    test("offers no skill from .pi, in the composer or to the model", async ({app, model}) => {
      model.reply("Fine.");

      await app.composer.type("use $pi-on");
      await expect(app.composer.suggestion("Pi Only")).toHaveCount(0);
      await app.composer.submit();

      await expect(app.timeline.text("Fine.")).toBeVisible();
      expect(systemPrompt(model.requests[0])).not.toContain("pi-only");
    });
  });
});
