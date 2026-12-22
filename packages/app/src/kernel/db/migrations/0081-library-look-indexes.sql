-- What the looks over every project read: the project list, Home, the calendar, "what needs
-- attention" (`slices/admission`, `slices/uploads/repo.ts`, `slices/reviews/holds.ts`,
-- `slices/agents/attention.ts`). Each went to the rows themselves, thousands of pages spread over
-- the whole file; on a database far larger than the memory left for it that was half a minute of
-- waiting for the disk, on the one thread that answers every page. These hold what they read, side
-- by side. Indexes only: no row changes.

-- A step a run admitted (`admission/admitted-work.ts`).
CREATE INDEX IF NOT EXISTS revision_work_admitted
  ON revision_work(project_id, state, dispatch_state, stage_id, id)
  WHERE recipe_context IS NOT NULL;

-- An output of a version an edit left outdated, by the step that makes it.
CREATE INDEX IF NOT EXISTS revision_outputs_outdated
  ON revision_outputs(revision_id, json_extract(descriptor, '$.stageKind'))
  WHERE selected = 1 AND state = 'outdated';

-- A review's refusal nobody has acted on.
CREATE INDEX IF NOT EXISTS review_verdicts_flagged
  ON review_verdicts(project_id, revision_id)
  WHERE passed = 0 AND action IS NULL;

-- A project as a list row reads it (`admission/heads.ts`), without its whole configuration.
CREATE INDEX IF NOT EXISTS projects_listing ON projects(
  created_at, id, title, format, updated_at,
  CASE WHEN json_valid(config) THEN json_extract(config, '$.sources') END,
  CASE WHEN json_valid(config) THEN json_extract(config, '$.articlePrompt') END,
  CASE WHEN json_valid(config) THEN json_extract(config, '$.voices.book') END
);

-- Which versions hold a step, asked of every step above. In place of the index on the step
-- alone, which sent each question on to the row.
CREATE INDEX IF NOT EXISTS revision_work_reservations_held
  ON revision_work_reservations(work_id, project_id, revision_id);
DROP INDEX IF EXISTS revision_work_reservations_work;

-- What each project made, by role.
CREATE INDEX IF NOT EXISTS outputs_role
  ON outputs(role, project_id, duration_ms, created_at);
