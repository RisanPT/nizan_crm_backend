// Phase B: what GET /api/bot/agent-config?market= answers the agent service. Rules only (the settings: utils/agentSettings.js).
// The two switches are reported as they ACT: while the admin has stopped the sales agent, `mode` is manual and quotesEnabled and sendEnabled
// read false (the stored values are unchanged and shown in the console). `stopped` says why.
// Option B: `market=unknown` asks for a lead that has NO market yet. Its mode is marketlessLeadMode (manual or hybrid, never automatic);
// model, effort and languages are null (the service's own defaults) and quotesEnabled and sendEnabled are always false (no market = no
// price, no send). A missing or empty market is still a 400, as before: the bot must say `unknown` on purpose.
// Voice-notes step: voiceNotesEnabled per market (false for `unknown`, and while the sales agent is stopped).
import { MARKETS, UNKNOWN_MARKET, effectiveMode, getPath, leadSalesMode } from './agentSettings.js';

export const validateConfigQuery = (q = {}) => {
  const market = String(q.market ?? '').toLowerCase();
  return MARKETS.includes(market) || market === UNKNOWN_MARKET
    ? { ok: true, market, errors: [] }
    : { ok: false, market: '', errors: [`"market" must be one of ${MARKETS.join(', ')}, or ${UNKNOWN_MARKET} (a lead without a market).`] };
};

/** { market, model, effort, enabledLanguages, mode, quotesEnabled, sendEnabled, stopped, callsEnabled, callingHours, maxCallAttempts, voiceNotesEnabled }. null = use the service's own default. */
export const botConfigOf = (settings, market) => {
  const stopped = getPath(settings, 'stopped.sales') === true;
  if (market === UNKNOWN_MARKET) {
    return { market, model: null, effort: null, enabledLanguages: null, mode: leadSalesMode(settings, ''), quotesEnabled: false, sendEnabled: false, stopped, callsEnabled: false, callingHours: null, maxCallAttempts: null, voiceNotesEnabled: false };
  }
  const hours = getPath(settings, `callingHours.${market}`);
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
    // Calls step: outbound calls read off while stopped (inbound calls are always recorded by the CRM).
    callsEnabled: !stopped && getPath(settings, `callsEnabled.${market}`) === true,
    callingHours: hours ? { start: hours.start, end: hours.end } : null,
    maxCallAttempts: getPath(settings, `maxCallAttempts.${market}`) ?? null,
    // Voice-notes step: transcribing a customer's voice note. Reads false while stopped (the stored value is unchanged).
    voiceNotesEnabled: !stopped && getPath(settings, `voiceNotesEnabled.${market}`) === true,
  };
};
