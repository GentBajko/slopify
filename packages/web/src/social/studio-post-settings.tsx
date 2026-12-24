import type { PlayDraftDocument } from "@app/slices/play-drafts/model.js";
import { type SocialSettings, socialPlatforms } from "@app/slices/social/model.js";

// How many shorts a draft makes, for the post's video picker; three when shorts are off.
export function shortsOf(
  shorts:
    | { readonly enabled?: boolean | undefined; readonly count?: string | undefined }
    | undefined,
): number {
  const count = Number(shorts?.count ?? "");
  return shorts?.enabled === true && Number.isInteger(count) && count > 0 ? count : 3;
}

type FormSocial = PlayDraftDocument["form"]["social"];

// The draft keeps plain arrays; the model's are read-only.
export function formSocial(settings: SocialSettings | undefined): FormSocial {
  if (settings === undefined) return undefined;
  const form: NonNullable<FormSocial> = {};
  for (const platform of socialPlatforms) {
    const choice = settings[platform];
    if (choice === undefined) continue;
    const { designs, ...media } = choice.media;
    form[platform] = {
      ...choice,
      media: designs === undefined ? media : { ...media, designs: [...designs] },
    };
  }
  return form;
}
