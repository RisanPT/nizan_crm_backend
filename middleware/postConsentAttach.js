import { withPostConsent } from '../services/postConsent.js';

/**
 * After portfolioLinkGuard: for a viewer who may take the works out of the app (req.opensPortfolioOutside — the Creative Director,
 * admin, Marketing, leadership), every Dropbox work in the answer carries the bride's "OK to post" (`consent`, utils/postConsent.js).
 * Nobody else gets it. If it cannot be read, the answer goes out as it is.
 */
export const postConsentAttach = (req, res, next) => {
  if (!req.opensPortfolioOutside) return next();
  const json = res.json.bind(res);
  res.json = (body) => {
    withPostConsent(body).then(
      (b) => json(b),
      () => json(body),
    );
    return res;
  };
  next();
};
