// Runs the jobs of one [key] one after another, and different keys side by side: two people entering the same work's payment at the same
// moment are checked one by one. In memory, because the server is one process (ecosystem.config.cjs). tests/teamCollection.test.js.
const tails = new Map();

export const oneAtATime = async (key, job) => {
  const run = (tails.get(key) ?? Promise.resolve()).then(job);
  const tail = run.catch(() => {}); // a failed job never stops the next one
  tails.set(key, tail);
  try {
    return await run;
  } finally {
    if (tails.get(key) === tail) tails.delete(key);
  }
};

/** How many keys are busy (for the test). */
export const busyKeys = () => tails.size;
