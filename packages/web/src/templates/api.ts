import type { DraftView, PlayDraftDocument } from "@app/slices/play-drafts/model.js";
import { draftViewSchema, playDraftDocumentSchema } from "@app/slices/play-drafts/schema.js";
import { templateNameMax } from "@app/slices/project-templates/schema.js";
import type { UseQueryOptions } from "@tanstack/react-query";
import { z } from "zod";
import type { Api } from "@/api";
import { jsonRequest, type Reply, replyOf } from "@/http";

const summarySchema = z.object({
  id: z.uuid(),
  name: z.string(),
  version: z.number().int().positive(),
  updatedAt: z.string(),
  // The channel the template belongs to (Channels); absent from an older server.
  channelId: z.string().optional(),
  // Which version its schedules run (the template studio's gate); absent from an older server.
  gate: z
    .object({
      head: z.number(),
      runs: z.number().nullable(),
      gated: z.boolean(),
      gate: z.enum(["legacy", "ready", "carried", "unchecked"]),
    })
    .optional(),
});
const templateSchema = summarySchema.extend({ document: playDraftDocumentSchema });
const templateReplySchema = z.union([
  templateSchema,
  z.object({ template: templateSchema }).transform((value) => value.template),
]);
export type TemplateSummary = z.infer<typeof summarySchema>;
export type ProjectTemplate = z.infer<typeof templateSchema>;
export type TemplateReply<T> = Reply<T>;
export const templatesKey = ["project-templates"] as const;
const root = (api: Api): string => `${api.origin}/api/project-templates`;

export async function listProjectTemplates(
  api: Api,
): Promise<TemplateReply<readonly TemplateSummary[]>> {
  return replyOf(
    await api.fetch(root(api)),
    z.object({ templates: z.array(summarySchema) }).transform((value) => value.templates),
  );
}
export function templatesQuery(api: Api): UseQueryOptions<readonly TemplateSummary[]> {
  return {
    queryKey: templatesKey,
    queryFn: async () => {
      const reply = await listProjectTemplates(api);
      if (!reply.ok) throw new Error(reply.message);
      return reply.value;
    },
  };
}
export async function readProjectTemplate(
  api: Api,
  id: string,
  // An earlier saved version (History); the current one when left out.
  version?: number,
): Promise<TemplateReply<ProjectTemplate>> {
  const query = version === undefined ? "" : `?version=${String(version)}`;
  return replyOf(
    await api.fetch(`${root(api)}/${encodeURIComponent(id)}${query}`),
    templateReplySchema,
  );
}
export async function saveProjectTemplate(
  api: Api,
  input: { readonly id: string; readonly name: string; readonly document: PlayDraftDocument },
): Promise<TemplateReply<ProjectTemplate>> {
  const body = z
    .object({ id: z.uuid(), name: z.string().trim().min(1), document: playDraftDocumentSchema })
    .parse(input);
  return replyOf(await api.fetch(root(api), jsonRequest("POST", body)), templateReplySchema);
}
export async function updateProjectTemplate(
  api: Api,
  id: string,
  input: {
    readonly baseVersion: number;
    readonly mutationId: string;
    readonly name: string;
    readonly document: PlayDraftDocument;
  },
): Promise<TemplateReply<ProjectTemplate>> {
  const body = z
    .object({
      baseVersion: z.number().int().positive(),
      mutationId: z.uuid(),
      name: z.string().trim().min(1),
      document: playDraftDocumentSchema,
    })
    .parse(input);
  return replyOf(
    await api.fetch(`${root(api)}/${encodeURIComponent(id)}`, jsonRequest("PUT", body)),
    templateReplySchema,
  );
}
export async function saveTemplateFromProject(
  api: Api,
  projectId: string,
  input: { readonly id: string; readonly name: string; readonly revisionId: string },
): Promise<TemplateReply<ProjectTemplate>> {
  const body = z
    .object({
      id: z.uuid(),
      name: z.string().trim().min(1).max(templateNameMax),
      revisionId: z.string().min(1).max(64),
    })
    .parse(input);
  return replyOf(
    await api.fetch(
      `${root(api)}/from-project/${encodeURIComponent(projectId)}`,
      jsonRequest("POST", body),
    ),
    templateReplySchema,
  );
}
export async function deleteProjectTemplate(
  api: Api,
  template: Pick<TemplateSummary, "id" | "version">,
): Promise<TemplateReply<null>> {
  const response = await api.fetch(
    `${root(api)}/${encodeURIComponent(template.id)}`,
    jsonRequest("DELETE", { baseVersion: template.version }),
  );
  if (response.ok) return { ok: true, value: null };
  return replyOf(response, z.null());
}
// A finished audiobook chapter's next chapter, as a new Play draft (`next-chapter.ts`).
export async function makeNextChapter(
  api: Api,
  projectId: string,
  draftId: string,
): Promise<TemplateReply<DraftView>> {
  return replyOf(
    await api.fetch(
      `${root(api)}/next-chapter/${encodeURIComponent(projectId)}`,
      jsonRequest("POST", { id: z.uuid().parse(draftId) }),
    ),
    z.union([
      draftViewSchema,
      z.object({ draft: draftViewSchema }).transform((value) => value.draft),
    ]),
  );
}
export async function instantiateProjectTemplate(
  api: Api,
  template: Pick<TemplateSummary, "id" | "version">,
  draftId: string,
): Promise<TemplateReply<DraftView>> {
  const body = z
    .object({ id: z.uuid(), version: z.number().int().positive() })
    .parse({ id: draftId, version: template.version });
  return replyOf(
    await api.fetch(
      `${root(api)}/${encodeURIComponent(template.id)}/instantiate`,
      jsonRequest("POST", body),
    ),
    z.union([
      draftViewSchema,
      z.object({ draft: draftViewSchema }).transform((value) => value.draft),
    ]),
  );
}
