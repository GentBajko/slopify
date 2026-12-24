## 2026-12-24 - Three fixes from an October branch, redone
key: fix/october-leftovers@89eda7f0

- OpenAI TTS-1 and TTS-1 HD carry OpenAI's listed rates ($15 and $30 per million characters, read 2026-12-24), so estimates include them. GPT-4o mini TTS is billed per token and still has none.
- A paused schedule whose runs have no price says its cost isn't known, with why, instead of "$0.00 a month when resumed" (`monthOf` in `schedule-sample.ts` counts active and paused schedules the same way).
- A plan limit's reading is forgotten once its window has reset (`planStandings` in `run-cost/week.ts`), so Home, Create and the autopilot warnings stop warning about it.
- Looking for project folders to rearrange is paced by its own cost (`kernel/paced.ts`): it held the server for about 3 seconds every 5 on a very large library.
