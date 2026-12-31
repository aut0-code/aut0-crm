import { useEffect, useRef, useState } from "react";
import { Form, required, useLogin, useNotify, useTranslate } from "ra-core";
import type { SubmitHandler, FieldValues } from "react-hook-form";
import { CircleAlert } from "lucide-react";
import { Link, useLocation, useNavigate } from "react-router";
import { Button } from "@/components/ui/button";
import { TextInput } from "@/components/admin/text-input";
import { Layout } from "@/components/supabase/layout";
import { config } from "../root/config";
import { GoogleSignInButton, SSOAuthButton } from "./SSOAuthButton";
import {
  disableEmailPasswordAuthentication,
  googleWorkplaceDomain,
} from "./authConfig";

const OAUTH_ERROR_PARAMS = ["error", "error_code", "error_description"];

const hasOAuthError = () =>
  new URLSearchParams(window.location.search).has("error");

const removeOAuthError = () => {
  const url = new URL(window.location.href);
  OAUTH_ERROR_PARAMS.forEach((name) => url.searchParams.delete(name));
  window.history.replaceState(window.history.state, "", url);
};

/**
 * Login page displayed when authentication is enabled and the user is not authenticated.
 *
 * Automatically shown when an unauthenticated user tries to access a protected route.
 * Handles login via authProvider.login() and displays an access alert on failure.
 *
 * @see {@link https://marmelab.com/shadcn-admin-kit/docs/loginpage LoginPage documentation}
 * @see {@link https://marmelab.com/shadcn-admin-kit/docs/security Security documentation}
 */
export const LoginPage = (props: {
  redirectTo?: string;
  /** Opens the page as it looks after a refused sign-in. */
  defaultSignInFailed?: boolean;
}) => {
  const { redirectTo, defaultSignInFailed = false } = props;
  const [loading, setLoading] = useState(false);
  const [signInFailed, setSignInFailed] = useState(defaultSignInFailed);
  const [googleRefused, setGoogleRefused] = useState(
    () => config.googleSignInDomain != null && hasOAuthError(),
  );
  const hasDisplayedRecoveryNotification = useRef(false);
  const location = useLocation();
  const navigate = useNavigate();
  const login = useLogin();
  const notify = useNotify();
  const translate = useTranslate();

  useEffect(() => {
    const searchParams = new URLSearchParams(location.search);
    const shouldNotify = searchParams.get("passwordRecoveryEmailSent") === "1";

    if (!shouldNotify || hasDisplayedRecoveryNotification.current) {
      return;
    }

    hasDisplayedRecoveryNotification.current = true;
    notify("crm.auth.recovery_email_sent", {
      type: "success",
      messageArgs: {
        _: "If you're a registered user, you should receive a password recovery email shortly.",
      },
    });

    searchParams.delete("passwordRecoveryEmailSent");
    const nextSearch = searchParams.toString();
    navigate(
      {
        pathname: location.pathname,
        search: nextSearch ? `?${nextSearch}` : "",
      },
      { replace: true },
    );
  }, [location.pathname, location.search, navigate, notify]);

  useEffect(() => {
    if (!googleRefused || !hasOAuthError()) return;
    removeOAuthError();
    // Supabase Auth repeats the error in the fragment, which the router saved as
    // the page to open after signing in. Navigating without state forgets it.
    navigate(location.pathname, { replace: true });
  }, [googleRefused, location.pathname, navigate]);

  const clearAlert = () => {
    setSignInFailed(false);
    setGoogleRefused(false);
  };

  const handleSubmit: SubmitHandler<FieldValues> = (values) => {
    clearAlert();
    setLoading(true);
    login(values, redirectTo)
      .then(() => {
        setLoading(false);
      })
      .catch(() => {
        setLoading(false);
        setSignInFailed(true);
      });
  };

  const hasGoogle = Boolean(config.googleSignInDomain || googleWorkplaceDomain);

  return (
    <Layout>
      <div data-region="form" className="flex flex-col gap-4">
        <div className="flex flex-col gap-1.5 pb-1.5">
          <h1 className="text-[30px] leading-[1.12] font-semibold tracking-[-0.02em] md:text-[36px]">
            {translate("crm.auth.sign_in_title")}
          </h1>
          <p className="text-foreground-soft">
            {translate("crm.auth.sign_in_subtitle")}
          </p>
        </div>
        {signInFailed || googleRefused ? (
          <div
            role="alert"
            className="flex gap-2.5 rounded-lg border border-chip-red-border bg-chip-red-bg px-3.5 py-3 text-[14.5px] leading-[1.45] text-chip-red-fg"
          >
            <CircleAlert
              aria-hidden="true"
              size={18}
              strokeWidth={1.75}
              className="shrink-0"
            />
            <span className="flex-1">
              {googleRefused
                ? translate("crm.auth.google_refused", {
                    _: "This Google account can't sign in. Use your invited aut0.io account, or ask an administrator for an invitation.",
                  })
                : translate("crm.auth.access_denied", {
                    _: "This account can't sign in. Check your email and password, or ask an administrator for an invitation.",
                  })}
            </span>
          </div>
        ) : null}
        {config.googleSignInDomain ? (
          <GoogleSignInButton
            domain={config.googleSignInDomain}
            redirect="/login"
            busyLabel={translate("crm.auth.opening_google")}
            onStart={clearAlert}
          >
            {translate("crm.auth.sign_in_google", {
              _: "Sign in with Google",
            })}
          </GoogleSignInButton>
        ) : null}
        {googleWorkplaceDomain ? (
          <SSOAuthButton
            className="h-[46px] w-full"
            loginParams={{ ssoDomain: googleWorkplaceDomain }}
          >
            {translate("crm.auth.sign_in_google_workspace", {
              _: "Sign in with Google Workplace",
            })}
          </SSOAuthButton>
        ) : null}
        {disableEmailPasswordAuthentication ? null : (
          <>
            {hasGoogle ? (
              <div className="flex items-center gap-3 text-sm leading-[1.45] text-muted-foreground">
                <span className="h-px flex-1 bg-border" />
                {translate("crm.auth.email_divider")}
                <span className="h-px flex-1 bg-border" />
              </div>
            ) : null}
            <Form className="flex flex-col gap-4" onSubmit={handleSubmit}>
              <TextInput
                label={<>{translate("ra.auth.email")}</>}
                source="email"
                type="email"
                autoComplete="email"
                placeholder={translate("crm.auth.email_placeholder")}
                inputClassName="h-11 text-base"
                validate={required()}
              />
              <TextInput
                label={<>{translate("ra.auth.password")}</>}
                source="password"
                type="password"
                autoComplete="current-password"
                inputClassName="h-11 text-base"
                validate={required()}
              />
              <Button
                type="submit"
                className="h-[46px] w-full leading-none"
                disabled={loading}
              >
                {translate("ra.auth.sign_in")}
              </Button>
            </Form>
            <div className="flex justify-center">
              <Link
                to="/forgot-password"
                className="text-sm leading-[1.45] font-medium text-link hover:text-brand"
              >
                {translate("ra-supabase.auth.forgot_password", {
                  _: "Forgot password?",
                })}
              </Link>
            </div>
          </>
        )}
        <p className="text-sm leading-[1.45] text-muted-foreground">
          {translate("crm.auth.invitation_note")}
        </p>
      </div>
    </Layout>
  );
};
