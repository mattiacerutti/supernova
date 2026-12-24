import {arr, lit, obj, type Static, str} from "@earendil-works/chord";

export const SkillSuggestion = obj({
  id: str(),
  kind: lit("skill"),
  name: str(),
  subtitle: str(),
  title: str(),
});
export const SkillSuggestions = arr(SkillSuggestion);

export type SkillSuggestion = Static<typeof SkillSuggestion>;
export type SkillSuggestions = Static<typeof SkillSuggestions>;
