const OAUTH_RETURN_PARAMS = [
  "code",
  "error",
  "error_code",
  "error_description",
];

/** The consent that Settings asks Google for returns with a state and a route. */
export const isSignInReturn = (): boolean =>
  !new URLSearchParams(window.location.search).has("state") &&
  !window.location.hash.startsWith("#/");

export const removeOAuthReturn = (hash = window.location.hash): void => {
  const url = new URL(window.location.href);
  OAUTH_RETURN_PARAMS.forEach((name) => url.searchParams.delete(name));
  url.hash = hash;
  window.history.replaceState(window.history.state, "", url);
};
