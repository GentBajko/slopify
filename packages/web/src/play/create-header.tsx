import type { ReactElement, RefObject } from "react";
import { Button } from "@/components/kit/button";
import { PageHeader } from "@/components/kit/layout";
import { exactTime, startedAt } from "@/lib/utils";
import { usePlaySession } from "@/play/draft-context";
import { DraftList } from "@/play/draft-list";

// Create's title row: the draft it reopened, Save as template and the drafts.
export function CreateHeader({
  heading,
  phone,
  onSaveTemplate,
}: {
  readonly heading: RefObject<HTMLHeadingElement | null>;
  readonly phone: boolean;
  readonly onSaveTemplate: () => void;
}): ReactElement {
  const session = usePlaySession();
  return (
    <PageHeader
      title={
        <span ref={heading} tabIndex={-1}>
          Create
        </span>
      }
      meta={
        session.restored === undefined ? undefined : (
          // Create reopened the draft this browser had open last: said, with the way out.
          <span className="inline-flex flex-wrap items-center gap-x-2">
            <span>
              Your draft from{" "}
              <time
                dateTime={session.restored.updatedAt}
                title={exactTime(session.restored.updatedAt)}
              >
                {startedAt(session.restored.updatedAt)}
              </time>
            </span>
            <span aria-hidden="true">·</span>
            <Button variant="quiet" size="small" onClick={() => void session.newDraft()}>
              New draft
            </Button>
          </span>
        )
      }
      actions={
        <>
          {phone ? null : (
            <Button variant="quiet" onClick={onSaveTemplate}>
              Save as template
            </Button>
          )}
          <DraftList {...(phone ? { onSaveTemplate } : {})} />
        </>
      }
      // On a phone the title and the Draft menu share one line.
      className="sl-page-header--one-line"
    />
  );
}
