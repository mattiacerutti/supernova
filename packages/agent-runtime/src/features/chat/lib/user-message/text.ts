import type {UserMessageAttachmentPart, UserMessageContentPart, UserMessageReferencePart} from "@supernova/contracts/services/chat/schemas";
import type {Resources, Skill} from "@supernova/agent-runtime/features/chat/lib/prompt/resources";

function contentFromParts(contentParts: readonly UserMessageContentPart[]): string {
  return contentParts
    .map((part) => {
      if (part.type === "text") return part.text;
      if (part.type === "reference") return part.value;
      return "";
    })
    .join("");
}

function escapeXml(value: string): string {
  return value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;").replaceAll("'", "&apos;");
}

function textAttachmentBlock(attachment: UserMessageAttachmentPart): string | undefined {
  if (!attachment.contentBase64) return;

  const content = Buffer.from(attachment.contentBase64, "base64").toString("utf8");
  return `<attachment id="${escapeXml(attachment.id)}" name="${escapeXml(attachment.name)}" mime="${escapeXml(attachment.mime)}" size="${attachment.size}">\n${escapeXml(content)}\n</attachment>`;
}

function textAttachmentBlocks(contentParts: readonly UserMessageContentPart[]): string[] {
  return contentParts
    .filter((part): part is UserMessageAttachmentPart => part.type === "attachment" && part.kind === "text")
    .map(textAttachmentBlock)
    .filter((block): block is string => Boolean(block));
}

async function skillBlock(input: {resources: Resources; skill: Skill}): Promise<string> {
  const content = await input.resources.readSkillContent(input.skill);
  return [`<skill>`, `<name>${input.skill.name}</name>`, `<path>${input.skill.filePath}</path>`, content.trim(), `</skill>`].join("\n");
}

async function skillBlocks(input: {contentParts: readonly UserMessageContentPart[]; projectPath: string; resources: Resources}): Promise<string[]> {
  const skillReferences = input.contentParts.filter((part): part is UserMessageReferencePart => part.type === "reference" && part.kind === "skill");
  if (skillReferences.length === 0) return [];

  const skillsByName = new Map((await input.resources.listSkills(input.projectPath)).map((skill) => [skill.name, skill]));
  const seen = new Set<string>();
  const blocks: string[] = [];

  for (const reference of skillReferences) {
    const skill = skillsByName.get(reference.value);
    if (!skill || seen.has(skill.filePath)) continue;

    const block = await skillBlock({resources: input.resources, skill}).catch(() => undefined);
    if (!block) continue;

    seen.add(skill.filePath);
    blocks.push(block);
  }

  return blocks;
}

export async function messageText(input: {contentParts: readonly UserMessageContentPart[]; projectPath: string; resources: Resources}): Promise<string> {
  const content = contentFromParts(input.contentParts);

  const skills = await skillBlocks(input);
  const attachments = textAttachmentBlocks(input.contentParts);

  return [content, ...skills, ...attachments].filter((part) => part.length > 0).join("\n\n");
}
