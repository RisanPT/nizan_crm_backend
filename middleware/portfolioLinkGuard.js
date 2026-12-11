import { opensPortfolioOutside } from '../utils/portfolioAccess.js';
import { withoutDropboxLinks } from '../utils/artistPortfolio.js';
import { canEnterCreative } from '../controllers/contentController.js';

/**
 * On the portfolio's answers (/api/artist-portfolio, the training lists): for a viewer who may not open the works outside the app (the
 * artists, the Artist Head, HR, the review panel — utils/portfolioAccess.js opensPortfolioOutside), every Dropbox work goes out without
 * its Dropbox link. Decided once per request, after `protect`; `req.opensPortfolioOutside` tells the handlers.
 */
export const portfolioLinkGuard = async (req, res, next) => {
  try {
    req.opensPortfolioOutside = opensPortfolioOutside(req.user, { creative: await canEnterCreative(req.user) });
  } catch {
    req.opensPortfolioOutside = false; // unsure: protected
  }
  if (!req.opensPortfolioOutside) {
    const json = res.json.bind(res);
    res.json = (body) => json(withoutDropboxLinks(body));
  }
  next();
};
