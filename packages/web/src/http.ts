import type { FieldError } from "@app/slices/admission/rules.js";
import { z } from "zod";

// One concern: turning a `Response` into a value or into the Error the query library's
// error channel carries. `api.ts` and `project/api.ts` both answer the same server, so
// they read a refusal the same way and neither invents a sentence of its own.

// RFC 9457 as `edge/http/problem.ts` writes it, with the `fields` extension member the
// admission rules add.
export interface Problem {
  readonly title: string;
  readonly status: number;
  readonly detail?: string;
  readonly fields?: readonly FieldError[];
}

// A refused save is an expected outcome, so it comes back as a value carrying the
// server's own `fields[]` for the editor to mark. One type for prompts and entries, because
// they share one rule set and `edge/http/entries.ts` reuses the prompt routes' refusal
// mapping.
export type SaveResult<T> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly fields: readonly FieldError[] };

// A request that carries JSON.
export function jsonRequest(method: string, body: unknown): RequestInit {
  return {
    method,
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  };
}

export async function read<T>(response: Response): Promise<T> {
  if (!response.ok) {
    throw await failure(response);
  }
  return (await response.json()) as T;
}

// A file served by `/files/...`, read as text: the research notes, the article, the
// sources and glossary, and the instructions behind each stage's toggle. Nothing on the
// project page reads a file any other way.
export async function readText(response: Response): Promise<string> {
  if (!response.ok) {
    throw await failure(response);
  }
  return await response.text();
}

export async function saved<T>(response: Response): Promise<SaveResult<T>> {
  if (response.ok) {
    return { ok: true, value: (await response.json()) as T };
  }
  const problem = await problemOf(response);
  const fields = problem?.fields ?? [];
  // 400 marks the lint that got past the editor, 409 the name the unique index refused. Both
  // name their fields; anything else is a fault and throws.
  if ((response.status === 400 || response.status === 409) && fields.length > 0) {
    return { ok: false, fields };
  }
  throw errorOf(response, problem);
}

// React Query's error channel is an Error, so an expected failure crosses into it as
// one. The problem's own `detail` is the sentence the server wrote for the user; nothing
// is invented here and nothing is swallowed.
export async function failure(response: Response): Promise<Error> {
  return errorOf(response, await problemOf(response));
}

// Split from `failure` so a caller that already read the problem document to decide
// whether the outcome was expected can still raise the same error for one that was not:
// a response body may be read only once.
export function errorOf(response: Response, problem: Problem | undefined): Error {
  if (problem === undefined) {
    return new Error(unexplained(response.status));
  }
  const fields = problem.fields ?? [];
  const listed = fields.map((field) => `${field.field}: ${field.message}`).join("; ");
  const detail = problem.detail ?? problem.title;
  return new Error(listed === "" ? detail : `${detail} ${listed}`);
}

export async function problemOf(response: Response): Promise<Problem | undefined> {
  if (!(response.headers.get("content-type") ?? "").includes("problem+json")) {
    return undefined;
  }
  return (await response.json()) as Problem;
}

// Which kind of installation this page talks to, learnt from the start-at-login view
// (`rememberInstall`) while the server still answered. Unknown until then.
export type InstallKind = "native" | "docker";
let installKind: InstallKind | undefined;

export function rememberInstall(kind: InstallKind | undefined): void {
  installKind = kind;
}

// Said when the browser could not reach the server at all: the app stopped, its container is
// restarting, or an update is replacing it. The request never got an answer to explain, so the
// sentence names the fix for the installation the page last heard from.
export function unreachable(): string {
  if (installKind === "docker")
    return "Slopify isn't responding. Check that its Docker container is running (Docker Desktop, or docker ps in a terminal) and start it if it stopped, then reload this page.";
  if (installKind === "native")
    return "Slopify isn't responding. It stopped, or it is restarting after an update: wait a moment, or start it again with npx @gentbajko/slopify in a terminal, then reload this page.";
  return "Slopify isn't responding. Check that Slopify is still running (started with npx @gentbajko/slopify, or its Docker container), then reload this page.";
}

// A reply that is not the server's own problem document: a gateway in front of a stopped app,
// or a fault that escaped before the server could write a sentence for it.
function unexplained(status: number): string {
  if (status === 502 || status === 503 || status === 504) {
    return unreachable();
  }
  return `Slopify hit an unexpected error (${String(status)}). Reload the page and try again. If it keeps happening, open Settings → About and press Download diagnostics, at the foot of the page.`;
}

// `fetch` rejects with a bare TypeError ("Failed to fetch", "Load failed", "NetworkError ...")
// when nothing answered. The error stays a TypeError so callers that tell a lost connection from
// a refusal still can; only its sentence changes. Aborts are DOMExceptions and pass through.
export function reachingFetch(inner: typeof fetch): typeof fetch {
  return async (input, init) => {
    try {
      return await inner(input, init);
    } catch (cause) {
      if (cause instanceof TypeError) {
        throw new TypeError(unreachable(), { cause });
      }
      throw cause;
    }
  };
}

// Joins a message that may or may not end in a full stop to the sentence that follows it.
export function sentence(message: string): string {
  const trimmed = message.trim();
  return /[.!?]$/.test(trimmed) ? trimmed : `${trimmed}.`;
}

// Said when a reply arrived but is not shaped the way this page expects, which in practice
// means the tab is older than the server that answered it (an update landed while it was open).
export const unrecognised =
  "Slopify answered in a way this page doesn't understand, usually because Slopify was updated while the page was open. Reload the page and try again.";

// Parses a successful reply, turning a schema mismatch into the sentence above rather than a
// dump of validation paths. The original error stays on `cause` for the console.
export function understood<T>(schema: { parse: (raw: unknown) => T }, raw: unknown): T {
  try {
    return schema.parse(raw);
  } catch (cause) {
    throw new Error(unrecognised, { cause });
  }
}

// A successful reply in the shape this page expects; a refusal throws the server's sentence.
export async function readAs<T>(
  schema: { parse: (raw: unknown) => T },
  response: Response,
): Promise<T> {
  if (!response.ok) throw await failure(response);
  return understood(schema, await response.json());
}

// The refusals a page shows beside what it asked for: invalid, not found, changed meanwhile.
const refusalStatuses: readonly number[] = [400, 404, 409];

// Every member a domain's refusal carries, so one parser reads them all and each API file keeps
// only the typed wrapper it needs.
const refusalSchema = z.object({
  title: z.string(),
  status: z.number().optional(),
  detail: z.string().optional(),
  reason: z.string().optional(),
  currentVersion: z.number().int().positive().nullable().optional(),
  currentRevisionId: z.string().nullable().optional(),
  reviewId: z.uuid().optional(),
  fields: z.array(z.object({ field: z.string(), message: z.string() })).optional(),
  errors: z.array(z.object({ path: z.string(), message: z.string() })).optional(),
});

export interface Refusal {
  readonly reason: string | undefined;
  readonly message: string;
  readonly fields: readonly FieldError[];
  readonly currentVersion: number | null;
  readonly currentRevisionId: string | null;
  readonly reviewId: string | undefined;
}

export interface RefusalOptions {
  readonly statuses?: readonly number[];
  // Whether a problem outside `statuses` still shows the server's own sentence.
  readonly explain?: boolean;
}

export async function jsonOf(response: Response): Promise<unknown> {
  try {
    return await response.json();
  } catch {
    throw errorOf(response, undefined);
  }
}

export function refusalFrom(
  response: Response,
  raw: unknown,
  options: RefusalOptions = {},
): Refusal {
  const parsed = refusalSchema.safeParse(raw);
  if (!parsed.success) throw errorOf(response, undefined);
  const value = parsed.data;
  if (!(options.statuses ?? refusalStatuses).includes(response.status)) {
    if (options.explain === false) throw errorOf(response, undefined);
    throw errorOf(response, {
      title: value.title,
      status: value.status ?? response.status,
      ...(value.detail === undefined ? {} : { detail: value.detail }),
      ...(value.fields === undefined ? {} : { fields: value.fields }),
    });
  }
  return {
    reason: value.reason,
    message: value.detail ?? value.title,
    fields:
      value.fields ?? value.errors?.map((one) => ({ field: one.path, message: one.message })) ?? [],
    currentVersion: value.currentVersion ?? null,
    currentRevisionId: value.currentRevisionId ?? null,
    reviewId: value.reviewId,
  };
}

// A JSON reply, or a refusal the page can show. Anything else is a fault and throws.
export async function refusable<T>(
  response: Response,
  schema: { parse: (raw: unknown) => T },
  options?: RefusalOptions,
): Promise<
  { readonly ok: true; readonly value: T } | { readonly ok: false; readonly refusal: Refusal }
> {
  const raw = await jsonOf(response);
  if (response.ok) return { ok: true, value: understood(schema, raw) };
  return { ok: false, refusal: refusalFrom(response, raw, options) };
}

// The same for a caller that shows only the refusal's sentence and its reason.
export type Reply<T> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly message: string; readonly reason: string };

export async function replyOf<T>(response: Response, schema: z.ZodType<T>): Promise<Reply<T>> {
  const result = await refusable(response, schema);
  if (result.ok) return result;
  return {
    ok: false,
    message: result.refusal.message,
    reason: result.refusal.reason ?? "invalid-request",
  };
}
