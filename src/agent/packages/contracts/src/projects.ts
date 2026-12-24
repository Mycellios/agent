import * as z from "zod";

export const ProjectId = z.string().uuid();
export const ProjectName = z.string().trim().min(1).max(100);
export const ProjectSummary = z.object({
  id: ProjectId, name: ProjectName,
  canRemove: z.literal(true).optional(),
  conversations: z.array(z.object({
    threadId: z.string(), botId: z.string(), title: z.string(), unread: z.boolean(),
  })),
});
export type ProjectSummary = z.infer<typeof ProjectSummary>;

export const DirectModel = z.object({
  billing: z.enum(["free", "credits"]).optional(),
  credentialId: z.string().min(1).max(200), provider: z.string().min(1).max(120), id: z.string().min(1).max(300),
});
export type DirectModel = z.infer<typeof DirectModel>;
export const DirectChatRow = z.object({ id: z.string().uuid(), projectId: ProjectId.nullable(), title: z.string() });
export type DirectChatRow = z.infer<typeof DirectChatRow>;
export const DirectHistory = z.object({
  model: DirectModel,
  messages: z.array(z.object({ role: z.enum(["user", "assistant"]), text: z.string() })),
});
export type DirectHistory = z.infer<typeof DirectHistory>;
