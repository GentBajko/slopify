import { fixFor } from "@app/slices/fixes/rules.js";
import { paceSteps } from "@app/slices/voices/model.js";
import { type QueryClient, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { PlusIcon } from "lucide-react";
import { type ReactElement, useRef, useState } from "react";
import { useApp } from "@/app-context";
import { StatusSlot } from "@/components/kit/action-bar";
import { Button, ButtonRow } from "@/components/kit/button";
import { Field, HelpLine, Input, Select, Textarea } from "@/components/kit/field";
import { helpScope } from "@/components/kit/info-tip";
import { Rule } from "@/components/kit/layout";
import { FileLink } from "@/components/kit/link";
import { Lightbox, MediaFrame, MediaGrid } from "@/components/kit/media";
import { SectionHead } from "@/components/kit/section-head";
import { Badge, Chip } from "@/components/kit/status";
import { Switch } from "@/components/kit/switch";
import { FixActions } from "@/fixes/fix-actions";
import { limitCount } from "@/lib/limit-count";
import { OptionPicker } from "@/play/pickers";
import { ServiceGroup } from "@/play/service-group";
import { VoicePicker } from "@/play/voice-picker";
import { providersQuery, voicesQuery } from "@/queries";
import {
  type CastKind,
  type CastMember,
  type CastVoice,
  castKindLabels,
  castKinds,
  channelKey,
  channelQuery,
  channelsKey,
  createCastMember,
  deleteCastImage,
  generateCastImage,
  pictureUrl,
  saveCastMember,
  uploadCastImage,
} from "./api";
import { DuplicateCastButton } from "./cast-duplicate";

// The longest picture description the server takes.
const pictureMax = 4000;

// The editor beside the cast that adds or edits one member: its kind, name, aliases and
// description, and once it is saved, its reference pictures - uploaded, or made from a prompt.
// `wide` lays the fields out in two columns, for the empty cast where the form is the page.
export function CastEditor({
  channelId,
  member,
  open,
  onClose,
  onCreated,
  wide = false,
}: {
  readonly wide?: boolean;
  readonly channelId: string;
  // Undefined while adding a new member.
  readonly member: CastMember | undefined;
  readonly open: boolean;
  // Close, when there is something to go back to (the first member of an empty cast has none).
  readonly onClose?: (() => void) | undefined;
  readonly onCreated: (id: string) => void;
}): ReactElement | null {
  const { api } = useApp();
  const client = useQueryClient();
  const [kind, setKind] = useState<CastKind>(member?.kind ?? "character");
  const [name, setName] = useState(member?.name ?? "");
  const [aliases, setAliases] = useState<readonly string[]>(member?.aliases ?? []);
  const [alias, setAlias] = useState("");
  const [description, setDescription] = useState(member?.description ?? "");
  const [voice, setVoice] = useState<CastVoice | undefined>(member?.voice);
  const [host, setHost] = useState(member?.host === true);
  // Add to cast is never drawn greyed: pressed with no name, it says so and puts the cursor there.
  const [unnamed, setUnnamed] = useState(false);
  const nameField = useRef<HTMLInputElement>(null);
  const refresh = () => refreshChannel(client, channelId);
  const save = useMutation({
    mutationFn: async () => {
      const input = {
        kind,
        name: name.trim(),
        aliases,
        description,
        // Only a complete voice is saved; clearing the provider removes it.
        voice:
          voice !== undefined && voice.provider !== "" && voice.model !== "" && voice.voice !== ""
            ? voice
            : null,
        host,
      };
      return member === undefined
        ? createCastMember(api, channelId, crypto.randomUUID(), input)
        : saveCastMember(api, member.id, { ...input, baseVersion: member.version });
    },
    onSuccess: async (saved) => {
      await refresh();
      if (member === undefined) onCreated(saved.id);
    },
  });
  const addAlias = () => {
    const value = alias.trim();
    if (value === "" || aliases.some((one) => one.toLowerCase() === value.toLowerCase())) return;
    setAliases([...aliases, value]);
    setAlias("");
  };
  if (!open) return null;
  return (
    <section aria-label={member === undefined ? "New cast member" : `Edit ${member.name}`}>
      <SectionHead
        kicker={member === undefined ? undefined : castKindLabels[member.kind]}
        title={member === undefined ? "New cast member" : member.name}
        meta={
          member === undefined
            ? "Name it first, then give it a picture or two."
            : "Used whenever a title or an image brief names it or one of its aliases."
        }
      >
        {member === undefined ? null : (
          <DuplicateCastButton channelId={channelId} member={member} onCreated={onCreated} />
        )}
        {onClose === undefined ? null : (
          <Button variant="quiet" size="small" onClick={onClose}>
            Close
          </Button>
        )}
      </SectionHead>
      {member !== undefined && !member.images.some((image) => image.state === "ready") ? (
        <p className="m-0 mt-2 text-small text-waiting">
          No picture yet, so it is not sent with any image. Upload one or make one below.
        </p>
      ) : null}
      <form
        id="cast-member-form"
        aria-label="Cast member"
        className="mt-4 flex flex-col gap-4"
        noValidate
        onSubmit={(event) => {
          event.preventDefault();
          if (name.trim() === "") {
            setUnnamed(true);
            nameField.current?.focus();
            return;
          }
          save.mutate();
        }}
      >
        <div
          className={
            wide
              ? "grid grid-cols-1 items-start gap-x-8 gap-y-4 min-[1024px]:grid-cols-2"
              : "contents"
          }
        >
          <div className={wide ? "flex min-w-0 flex-col gap-4" : "contents"}>
            <div className="grid grid-cols-1 gap-4 min-[600px]:grid-cols-[160px_minmax(0,1fr)]">
              <Field
                label="Kind"
                help="Characters and creatures get tall pictures; places and objects wide ones."
              >
                <Select
                  value={kind}
                  onChange={(event) =>
                    setKind(castKinds.find((one) => one === event.target.value) ?? "character")
                  }
                  options={castKinds.map((one) => ({ value: one, label: castKindLabels[one] }))}
                />
              </Field>
              <Field label="Name" help="A video or image that names it reuses its pictures.">
                <Input
                  ref={nameField}
                  value={name}
                  maxLength={200}
                  required
                  placeholder="Ronald the Rat"
                  onChange={(event) => {
                    setName(event.target.value);
                    setUnnamed(false);
                  }}
                />
              </Field>
            </div>
            <Field
              label="Aliases"
              help="Other names that count as it, such as plurals or titles. Press Enter to add each one."
            >
              <div className="flex gap-2">
                <Input
                  value={alias}
                  maxLength={200}
                  placeholder="Another name, such as the Last Pharaoh"
                  onChange={(event) => setAlias(event.target.value)}
                  onKeyDown={(event) => {
                    if (event.key === "Enter") {
                      event.preventDefault();
                      addAlias();
                    }
                  }}
                />
                {/* Offered once there is a name to add, rather than drawn greyed before. */}
                {alias.trim() === "" ? null : (
                  <Button onClick={addAlias}>
                    <PlusIcon aria-hidden="true" className="size-4" strokeWidth={1.75} />
                    Add alias
                  </Button>
                )}
              </div>
            </Field>
            {aliases.length > 0 ? (
              <ul aria-label="Aliases added" className="m-0 flex list-none flex-wrap gap-2 p-0">
                {aliases.map((one) => (
                  <li key={one}>
                    <Chip
                      removeLabel={`Remove alias ${one}`}
                      onRemove={() => setAliases(aliases.filter((value) => value !== one))}
                    >
                      {one}
                    </Chip>
                  </li>
                ))}
              </ul>
            ) : null}
            <Field
              label="Description for the image model"
              help="Sent with its pictures whenever an image shows it."
            >
              <Textarea
                rows={3}
                value={description}
                maxLength={2000}
                placeholder="What they look like, in a sentence."
                onChange={(event) => setDescription(event.target.value)}
              />
            </Field>
          </div>
          <div className={wide ? "flex min-w-0 flex-col gap-4" : "contents"}>
            <CastVoiceFields channelId={channelId} value={voice} onChange={setVoice} />
            <div className="flex flex-col items-start gap-1">
              <Switch
                label="One of the channel's hosts"
                help="New podcasts and interviews in this channel start with it as a host."
                checked={host}
                onChange={setHost}
              />
              {host && (voice === undefined || voice.voice === "") ? (
                <p className="m-0 text-small text-waiting">
                  A host joins new podcasts and interviews only with a voice. Pick one under Voice
                  above.
                </p>
              ) : null}
            </div>
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-3">
          <StatusSlot tone={save.error || unnamed ? "error" : "info"}>
            {save.error?.message ??
              (unnamed
                ? "Give it a name first."
                : save.isPending
                  ? "Saving…"
                  : save.isSuccess
                    ? "Saved."
                    : undefined)}
          </StatusSlot>
          <Button
            type="submit"
            form="cast-member-form"
            variant={member === undefined ? "primary" : "secondary"}
            disabled={save.isPending}
            disabledReason="Saving…"
          >
            {member === undefined ? "Add to cast" : "Save"}
          </Button>
        </div>
      </form>
      {member === undefined ? (
        // What a member is made of, before it has a name: its pictures come next.
        <section aria-label="Reference pictures" className="mt-6">
          <Rule className="mb-6" />
          <SectionHead
            as="h3"
            title="Reference pictures"
            meta="Up to 4, uploaded or made with an image service, once it is added to the cast."
          />
        </section>
      ) : (
        <Pictures channelId={channelId} member={member} />
      )}
    </section>
  );
}

function Pictures({
  channelId,
  member,
}: {
  readonly channelId: string;
  readonly member: CastMember;
}): ReactElement {
  const { api } = useApp();
  const client = useQueryClient();
  const providers = useQuery(providersQuery(api));
  const file = useRef<HTMLInputElement>(null);
  const promptField = useRef<HTMLTextAreaElement>(null);
  const [provider, setProvider] = useState("");
  const [model, setModel] = useState("");
  const [prompt, setPrompt] = useState(
    `${member.name}${member.description.trim() ? `, ${member.description.trim()}` : ""}. A clear reference picture on a plain background, the whole ${member.kind === "place" ? "place" : member.kind === "object" ? "object" : "figure"} in view.`,
  );
  const refresh = () => refreshChannel(client, channelId);
  const upload = useMutation({
    mutationFn: (picked: File) => uploadCastImage(api, member.id, picked),
    onSettled: refresh,
  });
  const generate = useMutation({
    mutationFn: () => generateCastImage(api, member.id, { prompt, provider, model }),
    onSettled: refresh,
  });
  const remove = useMutation({
    mutationFn: (imageId: string) => deleteCastImage(api, member.id, imageId),
    onSettled: refresh,
  });
  const error = upload.error ?? generate.error ?? remove.error;
  // The made pictures, full size in the lightbox.
  const ready = member.images.flatMap((image, index) =>
    image.state === "ready" && image.sha256 !== null
      ? [{ id: image.id, number: index + 1, src: pictureUrl(api, image.sha256) }]
      : [],
  );
  const [open, setOpen] = useState<number | null>(null);
  return (
    <section aria-label="Reference pictures" className="mt-6">
      <Rule className="mb-6" />
      <SectionHead
        as="h3"
        title="Reference pictures"
        meta={`Up to 4. Sent with every image whose brief, or the video's title, names ${member.name}.`}
      />
      {member.images.length > 0 ? (
        <MediaGrid list density="compact" label={`Pictures of ${member.name}`} className="mt-3">
          {member.images.map((image, index) => (
            <li key={image.id} className="min-w-0">
              <MediaFrame
                aspect="square"
                alt={`${member.name}, reference ${String(index + 1)}`}
                {...(image.state === "ready" && image.sha256 !== null
                  ? { src: pictureUrl(api, image.sha256) }
                  : {})}
                {...(image.state === "generating" ? { generating: "Making the picture…" } : {})}
                onOpen={() => setOpen(ready.findIndex((one) => one.id === image.id))}
                openLabel={`Open picture ${String(index + 1)} of ${member.name} full size`}
                {...(image.state === "failed"
                  ? { badge: <Badge tone="failed">Failed</Badge> }
                  : {})}
                actions={
                  <Button
                    variant="secondary"
                    size="small"
                    aria-label={`Delete picture ${String(index + 1)} of ${member.name}`}
                    disabled={remove.isPending || image.state === "generating"}
                    disabledReason="Wait until the picture is made"
                    onClick={() => remove.mutate(image.id)}
                  >
                    Delete
                  </Button>
                }
              />
              {image.state === "failed" && image.error ? (
                <PictureFailure
                  error={image.error}
                  retry={
                    provider === "" || model === "" || prompt.trim() === ""
                      ? undefined
                      : { run: () => generate.mutate(), busy: generate.isPending }
                  }
                  onReword={() => promptField.current?.focus()}
                />
              ) : null}
            </li>
          ))}
        </MediaGrid>
      ) : (
        <p className="m-0 mt-3 text-small text-ink-3">No pictures yet.</p>
      )}
      <Lightbox
        items={ready.map((one) => ({
          src: one.src,
          alt: `${member.name}, reference ${String(one.number)}`,
        }))}
        index={open}
        onIndex={setOpen}
        onClose={() => setOpen(null)}
        actions={(_, index) => {
          const one = ready[index];
          return one === undefined ? null : (
            <FileLink
              href={one.src}
              download
              size="small"
              aria-label={`Download picture ${String(one.number)} of ${member.name}`}
            >
              Download
            </FileLink>
          );
        }}
      />
      <div className="mt-4 flex flex-wrap items-center gap-3">
        <input
          ref={file}
          type="file"
          accept="image/png,image/jpeg"
          className="sr-only"
          tabIndex={-1}
          aria-hidden="true"
          onChange={(event) => {
            const picked = event.target.files?.[0];
            event.target.value = "";
            if (picked) upload.mutate(picked);
          }}
        />
        <Button disabled={upload.isPending} onClick={() => file.current?.click()}>
          Upload a picture
        </Button>
        <span className="text-small text-ink-3">PNG or JPEG, up to 10 MB.</span>
      </div>
      <div className="mt-4 flex flex-col gap-4">
        <div className="flex flex-col gap-2" {...helpScope}>
          <p className="sl-kicker m-0">Make a picture</p>
          <HelpLine>
            A plain background with the whole figure in view makes the best reference.
          </HelpLine>
          <ServiceGroup
            family="image"
            label="Drawn by"
            providers={providers.data?.providers ?? []}
            provider={provider}
            model={model}
            serviceField="cast.picture.provider"
            modelField="cast.picture.model"
            serviceProblem={undefined}
            modelProblem={undefined}
            onService={(next) => {
              setProvider(next);
              setModel("");
            }}
            onModel={setModel}
          />
        </div>
        <Field
          label="Picture to make"
          help={`Starts from the name and description; change it as you like. ${limitCount(prompt.length, pictureMax, "characters")}.`}
        >
          <Textarea
            ref={promptField}
            rows={3}
            value={prompt}
            maxLength={pictureMax}
            onChange={(event) => setPrompt(event.target.value)}
          />
        </Field>
        <div>
          <Button
            disabled={generate.isPending || provider === "" || model === "" || prompt.trim() === ""}
            disabledReason="Pick an image service and model, and describe the picture"
            onClick={() => generate.mutate()}
          >
            Make the picture · 1 image call
          </Button>
        </div>
      </div>
      <StatusSlot tone={error ? "error" : "info"} className="mt-2">
        {error?.message ??
          (upload.isPending
            ? "Uploading…"
            : generate.isSuccess
              ? "The picture is being made; it appears here when it is ready."
              : undefined)}
      </StatusSlot>
    </section>
  );
}

// How this member speaks when a multi-voice run casts them: the Speakers panel on Play offers
// every member with a voice, and a run takes the voice as it is when the run starts.
// The voices listed are the ones that speak the channel's language, with Show all voices for
// the rest, as on Play.
function CastVoiceFields({
  channelId,
  value,
  onChange,
}: {
  readonly channelId: string;
  readonly value: CastVoice | undefined;
  readonly onChange: (next: CastVoice | undefined) => void;
}): ReactElement {
  const { api } = useApp();
  const providers = useQuery(providersQuery(api));
  const voices = useQuery(voicesQuery(api));
  const channel = useQuery(channelQuery(api, channelId));
  const language = channel.data?.channel.brand.language ?? "en";
  const voice = value ?? { provider: "", model: "", voice: "" };
  return (
    <fieldset
      className="m-0 flex flex-col gap-3 border-0 border-t border-line p-0 pt-4"
      {...helpScope}
    >
      <legend className="sl-kicker">Voice</legend>
      <HelpLine>
        For videos with several voices: pick this member under Speakers on Create, and it reads with
        this voice in every video.
      </HelpLine>
      <ServiceGroup
        family="tts"
        label="Read by"
        providers={providers.data?.providers ?? []}
        provider={voice.provider}
        model={voice.model}
        serviceField="cast.voice.provider"
        modelField="cast.voice.model"
        serviceProblem={undefined}
        modelProblem={undefined}
        onService={(provider) =>
          onChange(provider === "" ? undefined : { provider, model: "", voice: "" })
        }
        onModel={(model) => onChange({ ...voice, model })}
      >
        <VoicePicker
          provider={voice.provider}
          providers={providers.data?.providers ?? []}
          voices={voices.data?.voices ?? []}
          language={language}
          value={voice.voice}
          problem={undefined}
          onPick={(picked) => onChange({ ...voice, voice: picked })}
        />
      </ServiceGroup>
      <div className="grid grid-cols-1 gap-3 min-[600px]:grid-cols-2">
        <OptionPicker
          label="Pace"
          value={String(voice.pace ?? 1)}
          placeholder="Pick a pace"
          options={paceSteps.map((step) => ({
            value: String(step),
            label: step === 1 ? "Normal" : `${String(step)}×`,
          }))}
          problem={undefined}
          onPick={(pace) => {
            const { pace: _old, ...rest } = voice;
            onChange(Number(pace) === 1 ? rest : { ...rest, pace: Number(pace) });
          }}
        />
      </div>
      {value === undefined ? null : (
        <Button variant="quiet" onClick={() => onChange(undefined)}>
          Remove the voice
        </Button>
      )}
    </fieldset>
  );
}

// A picture that could not be made: the provider's words and the fix-it the same rules as a
// failed project step name (`slices/fixes/rules.ts`). A signed-out CLI ends with Check again
// making the picture once more; a refused prompt is reworded in the box below.
export function PictureFailure({
  error,
  retry,
  onReword,
}: {
  readonly error: string;
  readonly retry: { readonly run: () => void; readonly busy: boolean } | undefined;
  readonly onReword: () => void;
}): ReactElement {
  const fix = fixFor({ stage: "images", reason: error });
  return (
    <>
      <p className="m-0 mt-1 text-small text-danger">{error}</p>
      {fix === undefined ? null : (
        <ButtonRow className="mt-2">
          <FixActions
            fix={fix}
            retry={retry}
            variant="secondary"
            size="small"
            edit={
              fix.kind === "refused" ? (
                <Button variant="secondary" size="small" onClick={onReword}>
                  Reword the picture
                </Button>
              ) : undefined
            }
          />
        </ButtonRow>
      )}
    </>
  );
}

// The channel and the list that counts its cast, read again after a change.
function refreshChannel(client: QueryClient, channelId: string): Promise<unknown> {
  return Promise.all([
    client.invalidateQueries({ queryKey: channelKey(channelId) }),
    client.invalidateQueries({ queryKey: channelsKey }),
  ]);
}
