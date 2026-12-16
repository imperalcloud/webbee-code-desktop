/**
 * The one set of sizes of everything in a chat (owner 12-14: "sizes in the chat must be ideal ... everything
 * canonical"): Webbee's answers, agents' messages, stop notices and errors share one column; the person's own
 * line is narrower. The feed and its columns keep the whole width of the window (owner 12-12, again 12-16).
 */
export const ANSWER_COLUMN = 'min-w-0 max-w-[92%]';
export const USER_COLUMN = 'min-w-0 max-w-[85%]';
/** the gutter where Webbee's avatar stands, kept empty for everything else in her column */
export const AVATAR_GUTTER = 'w-8 shrink-0 hidden sm:flex justify-center mr-1';
/** the person's line runs to the window's right edge, like the answers use the whole width (owner 12-16, later:
 * "not the whole width as it was, only a big gap on the right" - the reading measure is gone) */
export const USER_ROW_MEASURE = 'w-full';
/** one text size for every message body */
export const MESSAGE_TEXT = 'text-[13.5px] leading-relaxed';
