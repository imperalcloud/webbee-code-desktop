/**
 * The one set of sizes of everything in a chat (owner 12-14: "sizes in the chat must be ideal ... everything
 * canonical"): Webbee's answers, agents' messages, stop notices and errors share one column; the person's own
 * line is narrower. The feed itself keeps the whole width of the window (owner 12-12); only the text column is held
 * to a reading measure, so a line stays readable on a wide screen (about 90 characters, not 200).
 */
export const ANSWER_COLUMN = 'min-w-0 max-w-[min(92%,52rem)]';
export const USER_COLUMN = 'min-w-0 max-w-[min(85%,40rem)]';
/** the gutter where Webbee's avatar stands, kept empty for everything else in her column */
export const AVATAR_GUTTER = 'w-8 shrink-0 hidden sm:flex justify-center mr-1';
/** one text size for every message body */
export const MESSAGE_TEXT = 'text-[13.5px] leading-relaxed';
