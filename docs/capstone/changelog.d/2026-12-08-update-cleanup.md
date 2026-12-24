# An update cleans up after itself completely

- **Updating Slopify no longer leaves gigabytes behind.** After an update, Slopify already kept only the new version, the one before it and one database backup, so you can still roll back. It kept two other things forever: npm's download cache from every install, which grew to several gigabytes, and the small `-shm`/`-wal` files beside older database backups. Both now go once the update is in place. What you need to roll back stays.
- Technical: `pruneUpdateArtifacts` (`updater/plan.ts`) also removes `updates/npm-cache` and every `before-*.db-shm`/`-wal` whose backup is not the retained one.
