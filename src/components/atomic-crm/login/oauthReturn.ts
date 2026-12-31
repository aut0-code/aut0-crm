const OAUTH_RETURN_PARAMS = [
  "code",
  "error",
  "error_code",
  "error_description",
];

export const removeOAuthReturn = (hash = window.location.hash): void => {
  const url = new URL(window.location.href);
  OAUTH_RETURN_PARAMS.forEach((name) => url.searchParams.delete(name));
  url.hash = hash;
  window.history.replaceState(window.history.state, "", url);
};
