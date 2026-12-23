import type {ComposerSuggestionItem} from "@supernova/contracts/services/workspace/procedures";
import {generateStableId} from "@supernova/agent-runtime/lib/id-generator";
import type {Skill} from "@supernova/agent-runtime/features/workspace/lib/prompt/skills";

function titleCase(kebab: string): string {
  return kebab
    .split("-")
    .filter(Boolean)
    .map((part) => `${part[0]?.toUpperCase() ?? ""}${part.slice(1)}`)
    .join(" ");
}

export function toComposerSuggestions(skills: readonly Skill[]): ComposerSuggestionItem[] {
  return skills.map((skill) => ({
    id: generateStableId("skl", [skill.name, skill.filePath]),
    kind: "skill" as const,
    name: skill.name,
    subtitle: skill.description,
    title: titleCase(skill.name),
  }));
}
