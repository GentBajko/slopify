## 2026-12-26 - A project without an article shows none
key: fix/images-only-page@1e61de29

- With Article off a run still makes a blank article for its other steps to read. That step now reads as off (`standingState` in `kernel/runner/graph.ts`), so an images project opens on Images and has no Article section, unless making the blank one fails.
- The blank `article.md` and `article.txt` are left out of the project page, All files and the file list (`blankArticle` in `storage/repo.ts`).
- The blank `article.md` sits in `Working/Article` instead of `Upload` (`layoutVersion` 3 in `storage/arrange.ts` moves the ones already made).
- A project that makes no video no longer mentions one under Images or in the dialogs that make its pictures again (`noVideo` in `project/confirmations.ts`).
- A set of images whose images failed now reads Failed instead of Done with problems: the blank article counted as the run's main output (`headline` in `kernel/runner/graph.ts` now ends with images).
