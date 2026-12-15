// Phase B: what GET /api/bot/agent-config?market= answers the agent service. Rules only (the settings: utils/agentSettings.js).
// The two switches are reported as they ACT: while the admin has stopped the sales agent, `mode` is manual and quotesEnabled and sendEnabled
// read false (the stored values are unchanged and shown in the console). `stopped` says why.
import { MARKETS, effectiveMode, getPath } from './agentSettings.js';

export const validateConfigQuery = (q = {}) => {
  const market = String(q.market ?? '').toLowerCase();
  return MARKETS.includes(market) ? { ok: true, market, errors: [] } : { ok: false, market: '', errors: [`"market" must be one of ${MARKETS.join(', ')}.`] };
};

/** { market, model, effort, enabledLanguages, mode, quotesEnabled, sendEnabled, stopped }. null = use the service's own default. */
export const botConfigOf = (settings, market) => {
  const stopped = getPath(settings, 'stopped.sales') === true;
  const langs = getPath(settings, `enabledLanguages.${market}`);
  return {
    market,
    model: getPath(settings, `model.${market}`) ?? null,
    effort: getPath(settings, `effort.${market}`) ?? null,
    enabledLanguages: Array.isArray(langs) ? [...langs] : null,
    mode: effectiveMode(settings, 'sales', market),
    quotesEnabled: !stopped && getPath(settings, `quotesEnabled.${market}`) === true,
    sendEnabled: !stopped && getPath(settings, `sendEnabled.${market}`) === true,
    stopped,
  };
};
