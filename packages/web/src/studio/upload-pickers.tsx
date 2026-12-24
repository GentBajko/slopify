import type { Slot } from "@app/slices/studio/releases.js";
import type { ReactNode } from "react";
import { Checkbox, Select } from "@/components/kit/field";
import { slotTime } from "./slot-time.js";
import type { PackView } from "./use-pack-change.js";
// The video's release date, from the posting plan's free times.
export function ReleasePicker({
  schedule,
  choices,
  saving,
  onPick,
}: {
  readonly schedule: PackView["schedule"];
  readonly choices: NonNullable<PackView["slotChoices"]>;
  readonly saving: boolean;
  readonly onPick: (slot: Slot | null) => void;
}): ReactNode {
  return (
    <span className="flex items-center gap-1">
      <Select
        aria-label="Release date"
        value={schedule === undefined ? "" : `${schedule.row}|${schedule.longAt}`}
        disabled={saving}
        onChange={(event) => {
          const [row, longAt] = event.currentTarget.value.split("|");
          onPick(row === undefined || longAt === undefined ? null : { row, longAt });
        }}
        options={[
          { value: "", label: "No date (set it in Studio yourself)" },
          ...(schedule === undefined
            ? []
            : [
                {
                  value: `${schedule.row}|${schedule.longAt}`,
                  label: slotTime(schedule.longAt),
                },
              ]),
          ...choices.map((one) => ({
            value: `${one.row}|${one.longAt}`,
            label: slotTime(one.longAt),
          })),
        ]}
      />
    </span>
  );
}

// Which of the channel's playlists this project goes into.
export function PlaylistPicker({
  choices,
  saving,
  onPick,
}: {
  readonly choices: PackView["playlistChoices"];
  readonly saving: boolean;
  readonly onPick: (names: readonly string[]) => void;
}): ReactNode {
  return (
    <span className="flex flex-col gap-1">
      {choices.map((choice) => (
        <label key={choice.name} className="flex min-h-8 items-center gap-2">
          <Checkbox
            checked={choice.chosen}
            disabled={saving}
            onChange={(event) => {
              const on = event.currentTarget.checked;
              onPick(
                choices
                  .filter((one) => (one.name === choice.name ? on : one.chosen))
                  .map((one) => one.name),
              );
            }}
          />
          {choice.name}
        </label>
      ))}
    </span>
  );
}
