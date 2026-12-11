// (The website form has its own fixed-window limiter: utils/rateLimiter.js.) A sliding-window rate limiter kept in memory (one backend process, as PM2 runs it). Each key (a bot client, a login attempt) may do
// `limit` things in any `windowMs` stretch; the next one is refused with the seconds to wait. `now` is injectable so tests need no clock.

export const createRateLimiter = ({ limit, windowMs, now = () => Date.now() }) => {
  const hits = new Map(); // key -> timestamps (ms) inside the window, oldest first

  const prune = (key, t) => {
    const list = (hits.get(key) ?? []).filter((x) => x > t - windowMs);
    if (list.length) hits.set(key, list);
    else hits.delete(key);
    return list;
  };

  return {
    /** Counts one hit when allowed. Returns { allowed, limit, remaining, retryAfterSeconds } (retryAfterSeconds is 0 when allowed). */
    hit(key) {
      const t = now();
      const list = prune(key, t);
      if (list.length >= limit) {
        return { allowed: false, limit, remaining: 0, retryAfterSeconds: Math.max(1, Math.ceil((list[0] + windowMs - t) / 1000)) };
      }
      list.push(t);
      hits.set(key, list);
      return { allowed: true, limit, remaining: limit - list.length, retryAfterSeconds: 0 };
    },
    reset(key) {
      if (key === undefined) hits.clear();
      else hits.delete(key);
    },
    /** Keys that still have hits in the window (the memory the limiter is holding). */
    size() {
      const t = now();
      for (const key of [...hits.keys()]) prune(key, t);
      return hits.size;
    },
  };
};

const positiveInt = (v, fallback) => {
  const n = Math.floor(Number(v));
  return Number.isFinite(n) && n >= 1 ? n : fallback;
};

/** Limits from the environment, with safe defaults: 60 calls a minute per client, 10 login tries per 5 minutes. */
export const rateLimitConfig = (env = process.env) => ({
  api: { limit: positiveInt(env.BOT_RATE_LIMIT_MAX, 60), windowMs: positiveInt(env.BOT_RATE_LIMIT_WINDOW_SECONDS, 60) * 1000 },
  login: { limit: positiveInt(env.BOT_LOGIN_MAX, 10), windowMs: positiveInt(env.BOT_LOGIN_WINDOW_SECONDS, 300) * 1000 },
});
