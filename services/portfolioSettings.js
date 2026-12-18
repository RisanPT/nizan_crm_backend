// The Portfolio automation settings (models/PortfolioAutomation.js), read with their defaults (utils/portfolioAutomation.js settingsOf).
// Cached for a minute: the tick and every edit move read it.
import PortfolioAutomation from '../models/PortfolioAutomation.js';
import { settingsOf } from '../utils/portfolioAutomation.js';

let cache = null;
let cachedAt = 0;

export const loadPortfolioSettings = async ({ fresh = false } = {}) => {
  if (!fresh && cache && Date.now() - cachedAt < 60_000) return cache;
  const doc = await PortfolioAutomation.findOne({ key: 'main' }).lean();
  cache = settingsOf(doc ?? {});
  cachedAt = Date.now();
  return cache;
};

export const _resetPortfolioSettings = () => {
  cache = null;
  cachedAt = 0;
};
