/// A package name boiled down to what identifies it, so "Team N Royal",
/// "Royal" and "Team N Royal Package" are the same package for filtering.
/// Mirrors packageNameKey() in the app (features/bookings/utils/package_filter.dart).
export const packageNameKey = (name) =>
  String(name ?? '')
    .toLowerCase()
    .replace(/[^a-z0-9]/g, '')
    .replace(/^(teamnmakeovers|teamnmakeup|teamn)/, '')
    .replace(/(package|packge|pcakge|pakage|pkg)$/, '');

/// A Mongo-safe regex matching any spelling of that package name: optional
/// "Team N (Makeovers)" prefix, the name's letters with any spacing or
/// punctuation between them, optional "Package" suffix. null when the name
/// has nothing to match on.
export const packageNameRegex = (name) => {
  const key = packageNameKey(name);
  if (!key) return null;
  const body = key.split('').join('[^a-z0-9]*');
  return new RegExp(
    `^[^a-z0-9]*(?:team[^a-z0-9]*n[^a-z0-9]*(?:makeovers?[^a-z0-9]*|makeup[^a-z0-9]*)?)?${body}[^a-z0-9]*(?:p[a-z]*[^a-z0-9]*g[a-z]*e?|pkg)?[^a-z0-9]*$`,
    'i'
  );
};
