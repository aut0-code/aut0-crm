import { reactRouterProvider, type RouterProvider } from "ra-core";
import { useCallback, useContext } from "react";
import { UNSAFE_DataRouterContext as DataRouterContext } from "react-router";

const LOGIN_PATH = "/login";

type Navigate = ReturnType<RouterProvider["useNavigate"]>;

/**
 * Leaves for the login page in one step. ra-core's logout navigates there, then
 * empties the query cache. By default React Router keeps the old page mounted
 * for a moment, so that page checks its session again, fails and logs out a
 * second time, which sends the next user to the page the previous one left.
 */
const useNavigate = (): Navigate => {
  const navigate = reactRouterProvider.useNavigate();
  const router = useContext(DataRouterContext)?.router;
  return useCallback<Navigate>(
    (to, options) => {
      if (router && typeof to === "object" && to.pathname === LOGIN_PATH) {
        // The microtask waits for the emptied cache, which would otherwise drop
        // the login page's first query. Inside nested <Routes>, React Router's
        // own navigate ignores flushSync.
        queueMicrotask(
          () => void router.navigate(to, { ...options, flushSync: true }),
        );
        return;
      }
      navigate(to, options);
    },
    [navigate, router],
  );
};

export const routerProvider: RouterProvider = {
  ...reactRouterProvider,
  useNavigate,
};
