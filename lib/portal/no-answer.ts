import { unstable_rethrow } from "next/navigation";

export const NO_ANSWER = "No answer came back, so it may or may not have gone through. Reload the page to check before you try again.";

/**
 * Runs a server action from a button. A reply that never arrives (a dropped
 * connection, a server timeout) becomes a message next to the button; without
 * this, React replaces the whole page with the error page. Redirects, such as
 * to the login page, still go through.
 */
export async function orNoAnswer<T>(run: () => Promise<T>, message = NO_ANSWER): Promise<T | { error: string }> {
  try {
    return await run();
  } catch (error) {
    unstable_rethrow(error);
    return { error: message };
  }
}

/** For reading only (a change may still go through after we stop waiting): also gives up after `ms`. */
export async function orNoAnswerWithin<T>(ms: number, run: () => Promise<T>, message: string): Promise<T | { error: string }> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const tooLong = new Promise<{ error: string }>((resolve) => {
    timer = setTimeout(() => resolve({ error: message }), ms);
  });
  try {
    return await Promise.race([orNoAnswer(run, message), tooLong]);
  } finally {
    clearTimeout(timer);
  }
}
