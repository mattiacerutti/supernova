import {readFile} from "node:fs/promises";
import type {ContextFile} from "@supernova/agent-runtime/features/workspace/lib/prompt/instructions";
import {loadContextFiles} from "@supernova/agent-runtime/features/workspace/lib/prompt/instructions";
import type {Skill} from "@supernova/agent-runtime/features/workspace/lib/prompt/skills";
import {loadSkills} from "@supernova/agent-runtime/features/workspace/lib/prompt/skills";

export type {ContextFile, Skill};

export interface ProjectResources {
  readonly contextFiles: readonly ContextFile[];
  readonly skills: readonly Skill[];
}

/** Read from disk at each call, so an edit shows at once; it is a few directory reads. */
export interface Resources {
  readonly load: (projectPath: string) => Promise<ProjectResources>;
  readonly listSkills: (projectPath: string) => Promise<readonly Skill[]>;
  readonly readSkillContent: (skill: Skill) => Promise<string>;
}

export function createResources(input: {readonly home: () => string}): Resources {
  return {
    load: async (projectPath) => {
      const home = input.home();
      const {skills, diagnostics} = loadSkills({cwd: projectPath, home});
      for (const diagnostic of diagnostics) console.warn(`[skills] ${diagnostic.path}: ${diagnostic.message}`);
      return {contextFiles: loadContextFiles({cwd: projectPath, home}), skills};
    },
    listSkills: async (projectPath) => loadSkills({cwd: projectPath, home: input.home()}).skills,
    readSkillContent: (skill) => readFile(skill.filePath, "utf8"),
  };
}
