import type { ReactElement } from "react";
import { Field, Input } from "@/components/kit/field";

// A setting that is one number. An emptied box reads as empty, not as NaN.
export function NumberSetting({
  label,
  help,
  error,
  min,
  max,
  step,
  value,
  onChange,
}: {
  readonly label: string;
  readonly help: string;
  readonly error: string | undefined;
  readonly min: number;
  readonly max: number;
  readonly step: number;
  readonly value: number;
  readonly onChange: (value: number) => void;
}): ReactElement {
  return (
    <Field label={label} help={help} error={error}>
      <Input
        type="number"
        min={min}
        max={max}
        step={step}
        value={Number.isFinite(value) ? value : ""}
        onChange={(event) => onChange(Number(event.target.value))}
      />
    </Field>
  );
}
