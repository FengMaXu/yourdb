/** Classes shared by the chat's user rows, agent turns and the clarification card. */

/** An agent row: full-width editorial column flush with the conversation stream. */
export const AGENT_ROW = 'flex w-full min-w-0';

/** A user row: bubble pushed to the right, up to 80% of the list. */
export const USER_ROW = 'ml-auto flex max-w-[80%] items-start justify-end self-end max-[720px]:max-w-full';

/** The full-width column for agent content. */
export const MESSAGE_COLUMN = 'min-w-0 flex-1';

/** An agent's answer text; Chinese reads a little looser. */
export const AGENT_BODY = 'mt-0.5 py-1 text-[0.95rem] leading-[1.66] text-foreground in-[:lang(zh-CN)]:leading-[1.75]';
