import type {UserMessageAttachmentPart, UserMessageContentPart} from "@supernova/contracts/services/chat/schemas";
import type {Prompt} from "@supernova/engine/features/workspace/contract";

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

export async function messageText(parts: readonly UserMessageContentPart[], prompt: Pick<Prompt, "readSkill">): Promise<string> {
  const names = new Set<string>();
  for (const part of parts) {
    if (part.type === "reference" && part.kind === "skill") names.add(part.value);
  }
  const blocks = [contentFromParts(parts)];
  for (const name of names) {
    const skill = await prompt.readSkill(name);
    if (skill) blocks.push(`<skill>\n<name>${name}</name>\n<path>${skill.filePath}</path>\n${skill.content.trim()}\n</skill>`);
  }
  return [...blocks, ...textAttachmentBlocks(parts)].filter(Boolean).join("\n\n");
}
