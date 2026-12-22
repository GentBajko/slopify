## 2026-12-22 - Projects and lists open faster on a large library
key: fix/app-responsiveness

- The looks over every project (project list, Home, calendar, `needs_attention`) read from indexes that hold what they need (migration 0081). Before, each went to rows spread over the whole database, which waited on the disk whenever they were not in memory. Building the indexes takes a few seconds, once, on the first start after the update.
- A project's cost reads only the account's calls around its own (`run-cost/plan-readings.ts`, `plan-use.ts`), with the same answers. A step's progress report no longer asks for it every second.
- The project page loads a section when it is first opened and keeps it from then on (`project/section-opened.tsx`). Images and YouTube stay mounted for their commands and copy buttons, and hold back their pictures and the release calendar.
- The release calendar behind Swap with… builds an upload pack only for projects with a video. A project page that never opens YouTube still reads it, after 10 seconds, because that read gives finished videos their release times.
- The page asks for its saved version without the parts it never shows (`?for=page`). Compare with previous looks up one picture instead of fetching up to 25 whole versions.
- Picture grids show small copies (`?preview=1`, `storage/previews.ts`). The first showing uses the originals while the copies are made. They live in the data folder's `cache/previews`, 512 MB at most.
- Backup & storage works out its sizes in a worker thread (`storage/usage-worker.ts`).
