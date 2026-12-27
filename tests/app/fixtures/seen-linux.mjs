// What the setup knows of WSL, except that a check says what the search for Claude Code finds there: `verify-claude-home.mjs` puts this in its place.
export * from '../../../server/setup/linux.ts'
/** What there is. */
export const seen = { wsl: undefined }
export const lookAtWsl = () => Promise.resolve(seen.wsl)
