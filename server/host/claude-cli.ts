/**
 * What is known of the messages of Claude Code, the program that talks and works for this app.
 *
 * The app starts the Claude Code that the user has installed and signed in themselves. It has no sign-in of its own, never
 * asks for a password or a key, and does not look at where Claude Code keeps its own.
 * @module host/claude-cli
 */

/** A failure that mentions any of these comes from a Claude Code that is not signed in, and is mended by signing in, not by another try. */
export const CLAUDE_LOGIN_FAILURE = /\blog(?:ged|ging)?[ -]?in\b|\boauth|\bauthenticat|\bunauthenticated|\bunauthorized|\bcredential|\binvalid api key|\b401\b/i
