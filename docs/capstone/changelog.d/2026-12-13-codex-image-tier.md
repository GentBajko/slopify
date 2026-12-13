# Codex pictures can use Codex's Fast tier

- `SLOPIFY_CODEX_IMAGE_TIER=fast` asks Codex for its Fast tier on every picture turn: quicker pictures at a higher share of your plan. On one account, Fast with five pictures at once made about 115 pictures an hour, but each took about 1.7 times as much of the weekly Codex allowance. `flex` is accepted too. Unset keeps Codex's default.
- Technical: `codexImageServiceTier` (`adapters/image/codex.ts`) reads the variable and `codexImageArgs` passes `-c service_tier="priority"` (or `"flex"`). Any other value is ignored rather than passed to the CLI.
