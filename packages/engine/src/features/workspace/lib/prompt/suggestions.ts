import type {SkillSuggestions} from "@supernova/contracts/services/workspace/schemas";
import {generateStableId} from "@supernova/engine/lib/id-generator";
import type {Skill} from "@supernova/engine/features/workspace/lib/prompt/skills";

function titleCase(kebab: string): string {
  return kebab
    .split("-")
    .filter(Boolean)
    .map((part) => `${part[0]?.toUpperCase() ?? ""}${part.slice(1)}`)
    .join(" ");
}

export function skillSuggestions(skills: readonly Skill[]): SkillSuggestions {
  return skills.map((skill) => ({
    id: generateStableId("skl", [skill.name, skill.filePath]),
    kind: "skill" as const,
    name: skill.name,
    subtitle: skill.description,
    title: titleCase(skill.name),
  }));
}
