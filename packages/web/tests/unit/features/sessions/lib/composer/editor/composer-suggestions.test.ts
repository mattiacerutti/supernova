import {describe, expect, it} from "vitest";
import type {SkillSuggestion} from "@supernova/contracts/services/workspace/schemas";
import {filterSkills} from "@/features/sessions/lib/composer/editor/composer-suggestions";

describe("skill suggestions", () => {
  const skills: SkillSuggestion[] = [
    ...Array.from({length: 55}, (_, index) => ({id: `skill-${index}`, kind: "skill" as const, name: `skill-${index}`, title: `Skill ${index}`, subtitle: "Example"})),
    {id: "audit", kind: "skill", name: "audit", title: "Audit", subtitle: "Detect security vulnerabilities"},
  ];
  it.each([
    {query: "   ", count: 50, first: "skill-0"},
    {query: "skill-54", count: 1, first: "skill-54"},
    {query: "vulnerabilities", count: 1, first: "audit"},
  ])("matches $query before limiting the menu", ({query, count, first}) => {
    const result = filterSkills(skills, query);
    expect(result).toHaveLength(count);
    expect(result[0]?.id).toBe(first);
  });
});
