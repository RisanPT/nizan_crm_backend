import { isTemporaryArtist, temporaryArtistVerdict, cleanMyWorks } from '../utils/temporaryArtist.js';

const CLEANERS = { 'my-works': cleanMyWorks };

/// Called by `protect` once the user is loaded. A temporary artist login (utils/temporaryArtist.js) gets its own works and the day-of
/// flow, everything else is refused. Returns true when it has answered the request itself.
export const applyTemporaryArtistGuard = (req, res) => {
  if (!isTemporaryArtist(req.user)) return false;

  const verdict = temporaryArtistVerdict(req.method, req.originalUrl);
  if (!verdict.ok) {
    res.status(verdict.status).json({ message: verdict.message, code: verdict.code });
    return true;
  }
  const clean = CLEANERS[verdict.clean];
  if (clean) {
    const send = res.json.bind(res);
    res.json = (body) => send(res.statusCode < 400 ? clean(body, req.user) : body);
  }
  return false;
};
