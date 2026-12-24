import type {
  ScheduleCreate,
  ScheduleSummary,
  ScheduleUpdate,
} from "@app/slices/schedules/model.js";
import { type FormEvent, useRef, useState } from "react";
import { useApp } from "@/app-context";
import { createSchedule, updateSchedule } from "./api";
import {
  firstProblem,
  problemSummary,
  type ScheduleProblems,
  scheduleFieldIds,
} from "./form-checks";

// Moves focus to a field the checks refused; a group (weekdays, topics) focuses its first box.
function focusField(id: string): void {
  const target = document.getElementById(id);
  if (target === null) return;
  const box =
    target instanceof HTMLFieldSetElement
      ? target.querySelector<HTMLElement>("input, select, textarea")
      : target;
  (box ?? target).focus();
  target.scrollIntoView?.({ block: "center", behavior: "smooth" });
}

// Saving the schedule form. A save whose answer was lost keeps its identity, so Retry save can't
// make a second schedule, and the fields stay locked until it is known.
export function useScheduleSave({
  editing,
  pending,
  check,
  build,
  onError,
  onBusy,
  onSaved,
}: {
  readonly editing: ScheduleSummary | null;
  // Another change of the schedules is still being sent.
  readonly pending: boolean;
  readonly check: () => ScheduleProblems;
  readonly build: () => ScheduleCreate;
  readonly onError: (message: string) => void;
  readonly onBusy: (busy: boolean) => void;
  readonly onSaved: () => void;
}) {
  const { api } = useApp();
  const [saving, setSaving] = useState(false);
  const [uncertain, setUncertain] = useState(false);
  // After a Save the form's own checks refused, every field shows its problem as it is typed,
  // and the problem goes as soon as the field is fixed.
  const [tried, setTried] = useState(false);
  const active = useRef(false);
  const attempt = useRef<ScheduleCreate | ScheduleUpdate | null>(null);

  async function submit(event: FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault();
    if (active.current || pending) return;
    if (!attempt.current) {
      const found = check();
      const first = firstProblem(found);
      if (first !== undefined) {
        setTried(true);
        onError(problemSummary(found));
        focusField(scheduleFieldIds[first]);
        return;
      }
    }
    active.current = true;
    setSaving(true);
    onBusy(true);
    try {
      if (!attempt.current) {
        const input = build();
        attempt.current = editing
          ? { ...input, baseVersion: editing.version, mutationId: crypto.randomUUID() }
          : input;
      }
      const request = attempt.current;
      const { id, ...body } = request;
      const reply =
        "mutationId" in body
          ? await updateSchedule(api, id, body)
          : await createSchedule(api, request);
      if (!reply.ok) {
        attempt.current = null;
        setUncertain(false);
        onError(
          reply.reason === "conflict"
            ? `${reply.message} Your inputs are kept here. To load the latest saved version, cancel editing and press Edit again.`
            : reply.message,
        );
        return;
      }
      attempt.current = null;
      setUncertain(false);
      setTried(false);
      onSaved();
    } catch (error) {
      setUncertain(attempt.current !== null);
      onError(error instanceof Error ? error.message : "The schedule wasn't saved. Try again.");
    } finally {
      active.current = false;
      setSaving(false);
      onBusy(attempt.current !== null);
    }
  }
  return { saving, uncertain, tried, submit };
}
