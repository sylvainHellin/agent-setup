/**
 * Limits on what travels between sessions: message length, the sender's cwd, session ids.
 */

/** Counted in code points. */
export const MAX_MESSAGE_CHARS = 8_000;
export const MAX_CWD_CHARS = 512;
/** A short id, a fragment or a full session id: letters, digits, dashes. */
export const ID_RE = /^[A-Za-z0-9-]{1,64}$/;

export const codePoints = (s: string) => [...s].length;
