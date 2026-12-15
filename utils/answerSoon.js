// A long run started from a screen (Sync now, Check for missed leads) answers the request when it is done — or, past [waitMs], answers
// "still running" (HTTP 202) and goes on in the background. The app waits 60 s at most for an answer (and a proxy in front may cut the
// request there too), while a 90-day sync can take minutes; the screen then follows the run through its status and shows the result.

export const STILL_RUNNING = Symbol('still running');

let waitMs = 25_000;
/** Test seam: how long a request waits for its run before answering "still running". */
export const _setAnswerWait = (ms) => {
  waitMs = ms;
};

/** → the run's own result, or STILL_RUNNING. A run that fails after the answer was sent is logged as [what]. */
export const answerSoon = (work, what) => {
  let timer;
  let answered = false;
  const late = new Promise((resolve) => {
    timer = setTimeout(() => {
      answered = true;
      resolve(STILL_RUNNING);
    }, waitMs);
    timer.unref?.();
  });
  // before the answer, the caller sees the failure itself; after it nobody awaits the run, so it is logged
  work.catch((err) => {
    if (answered) console.error(`[${what}] failed:`, err?.message ?? err);
  });
  return Promise.race([work, late]).finally(() => clearTimeout(timer));
};
