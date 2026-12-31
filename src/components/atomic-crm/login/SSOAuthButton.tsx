import {
  useEffect,
  useState,
  type ComponentProps,
  type MouseEvent,
  type ReactNode,
} from "react";
import { LoaderCircle } from "lucide-react";
import { useLogin, useNotify } from "ra-core";
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";

export const GOOGLE_REDIRECT_TIMEOUT_MS = 10_000;

type GoogleLoginParams = { googleDomain: string; isInvitation?: boolean };
type SSOLoginParams = { ssoDomain: string } | GoogleLoginParams;

const useSSOLogin = (loginParams: SSOLoginParams, redirectTo?: string) => {
  const login = useLogin();
  const notify = useNotify();
  const [isPending, setIsPending] = useState(false);

  const start = () => {
    setIsPending(true);
    const returnTo = redirectTo ?? window.location.toString();
    login(loginParams, returnTo).catch((error) => {
      setIsPending(false);
      // The authProvide always reject for OAuth login but there will be no error
      // if the call actually succeeds. This is to avoid react-admin redirecting
      // immediately to the provided redirect prop before users are redirected to
      // the OAuth provider.
      if (error) {
        notify(
          typeof error === "string"
            ? error
            : typeof error === "undefined" || !error.message
              ? "ra.auth.sign_in_error"
              : error.message,
          {
            type: "error",
            messageArgs: {
              _:
                typeof error === "string"
                  ? error
                  : error && error.message
                    ? error.message
                    : undefined,
            },
          },
        );
      }
    });
  };

  return { isPending, setIsPending, start };
};

export const SSOAuthButton = ({
  children,
  loginParams,
  redirect: redirectTo,
  ...props
}: SSOAuthButtonProps) => {
  const { isPending, start } = useSSOLogin(loginParams, redirectTo);

  const handleClick = (event: MouseEvent<HTMLButtonElement>) => {
    event.preventDefault();
    start();
  };

  return (
    <Button type="button" onClick={handleClick} disabled={isPending} {...props}>
      {children}
      {isPending ? (
        <Spinner className="size-4" data-icon="inline-start" />
      ) : null}
    </Button>
  );
};

export type SSOAuthButtonProps = {
  loginParams: SSOLoginParams;
  redirect?: string;
} & ComponentProps<typeof Button>;

const GoogleMark = () => (
  <svg
    aria-hidden="true"
    width="20"
    height="20"
    viewBox="0 0 48 48"
    className="shrink-0"
  >
    <path
      fill="var(--google-red)"
      d="M24 9.5c3.54 0 6.71 1.22 9.21 3.6l6.85-6.85C35.9 2.38 30.47 0 24 0 14.62 0 6.51 5.38 2.56 13.22l7.98 6.19C12.43 13.72 17.74 9.5 24 9.5z"
    />
    <path
      fill="var(--google-blue)"
      d="M46.98 24.55c0-1.57-.15-3.09-.38-4.55H24v9.02h12.94c-.58 2.96-2.26 5.48-4.78 7.18l7.73 6c4.51-4.18 7.09-10.36 7.09-17.65z"
    />
    <path
      fill="var(--google-yellow)"
      d="M10.53 28.59c-.48-1.45-.76-2.99-.76-4.59s.27-3.14.76-4.59l-7.98-6.19C.92 16.46 0 20.12 0 24c0 3.88.92 7.54 2.56 10.78l7.97-6.19z"
    />
    <path
      fill="var(--google-green)"
      d="M24 48c6.48 0 11.93-2.13 15.89-5.81l-7.73-6c-2.15 1.45-4.92 2.3-8.16 2.3-6.26 0-11.57-4.22-13.47-9.91l-7.98 6.19C6.51 42.62 14.62 48 24 48z"
    />
  </svg>
);

type GoogleSignInButtonProps = {
  loginParams: GoogleLoginParams;
  redirect: string;
  busyLabel: ReactNode;
  onStart: () => void;
  children: ReactNode;
};

export const GoogleSignInButton = ({
  loginParams,
  redirect,
  busyLabel,
  onStart,
  children,
}: GoogleSignInButtonProps) => {
  const { isPending, setIsPending, start } = useSSOLogin(loginParams, redirect);

  useEffect(() => {
    if (!isPending) return;
    const recover = () => setIsPending(false);
    // The back button can restore this page from memory, still busy.
    const handlePageShow = (event: PageTransitionEvent) => {
      if (event.persisted) recover();
    };
    const timeout = setTimeout(recover, GOOGLE_REDIRECT_TIMEOUT_MS);
    window.addEventListener("pageshow", handlePageShow);
    return () => {
      clearTimeout(timeout);
      window.removeEventListener("pageshow", handlePageShow);
    };
  }, [isPending, setIsPending]);

  const handleClick = () => {
    onStart();
    start();
  };

  return (
    <button
      type="button"
      onClick={handleClick}
      disabled={isPending}
      aria-busy={isPending || undefined}
      className="flex h-[46px] w-full items-center justify-center gap-2.5 rounded-lg border border-google-border bg-google-surface px-3 text-[15px] leading-[1.45] font-medium text-google-foreground focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring aria-busy:leading-[normal] aria-busy:opacity-75"
    >
      {isPending ? (
        <LoaderCircle
          aria-hidden="true"
          size={20}
          strokeWidth={1.75}
          className="shrink-0 animate-spin motion-reduce:animate-none"
        />
      ) : (
        <GoogleMark />
      )}
      {isPending ? busyLabel : children}
    </button>
  );
};
