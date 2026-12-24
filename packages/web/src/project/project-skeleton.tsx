import type { ReactElement } from "react";
import { Workspace } from "@/components/kit/layout";

// The final layout's shape, not a spinner: title row, main column, status column.
export function SkeletonWorkspace(): ReactElement {
  return (
    <div role="status" aria-label="Loading project" className="sl-project">
      <div className="flex flex-col gap-2">
        <span className="h-3 w-20 rounded-control bg-sunken" />
        <span className="h-8 w-80 max-w-full rounded-control bg-sunken" />
      </div>
      <Workspace
        aside={
          <div className="flex flex-col gap-2">
            {["a", "b", "c", "d", "e"].map((row) => (
              <span key={row} className="h-8 rounded-control bg-sunken" />
            ))}
          </div>
        }
      >
        <span className="h-[480px] rounded-control bg-sunken" />
      </Workspace>
    </div>
  );
}
