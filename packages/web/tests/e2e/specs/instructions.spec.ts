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
