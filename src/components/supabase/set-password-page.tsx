import { useEffect, useState } from "react";
import {
  useAuthProvider,
  useEvent,
  useNotify,
  useRedirect,
  useTranslate,
} from "ra-core";
import { useSetPassword } from "ra-supabase-core";
import type { Session } from "@supabase/supabase-js";
import { useLocation, useNavigate } from "react-router";

import {
  openInvitationLink,
  type OpenedLink as OpenedLinkContent,
} from "@/components/atomic-crm/login/googleInvitation";
import {
  ExpiredInvitationLink,
  ExpiredRecoveryLink,
  InvitationForm,
  RecoveryForm,
  UnavailableLink,
} from "@/components/atomic-crm/login/InvitationForm";
import {
  clearPendingLink,
  forgetTokens,
  getPasswordRefusal,
  isRejectedLink,
  readPendingLink,
  replacePendingLink,
} from "@/components/atomic-crm/login/invitation";
import { ListSkeleton } from "@/components/atomic-crm/misc/redesign/ListSkeleton";
import { Layout } from "@/components/supabase/layout";

type LinkState =
  OpenedLinkContent | { status: "loading" } | { status: "unavailable" };

const useLinkContent = () => {
  const [state, setState] = useState<LinkState>({ status: "loading" });
  const [attempt, setAttempt] = useState(0);
  const authProvider = useAuthProvider();
  const notify = useNotify();
  const redirect = useRedirect();
  const signIn = useEvent(async (session: Session) =>
    authProvider?.login({ session }),
  );
  const showState = useEvent((nextState: LinkState) => {
    setState(nextState);
    if (nextState.status === "joined") redirect("/");
    if (nextState.status === "invite" && nextState.google === "failed") {
      notify("ra.auth.sign_in_error", { type: "error" });
    }
  });

  useEffect(() => {
    const controller = new AbortController();
    openInvitationLink(signIn, controller.signal)
      .catch((): LinkState => ({ status: "unavailable" }))
      .then((nextState) => {
        if (!controller.signal.aborted) showState(nextState);
      });
    return () => controller.abort();
  }, [attempt, showState, signIn]);

  useEffect(() => {
    if (state.status === "expired") forgetTokens();
  }, [state.status]);

  return {
    state,
    forgetMismatch: () =>
      setState((current) =>
        current.status === "invite"
          ? { ...current, google: undefined }
          : current,
      ),
    expire: () => setState({ status: "expired", type: readPendingLink().type }),
    retry: () => {
      setState({ status: "loading" });
      setAttempt((count) => count + 1);
    },
  };
};

const LinkSkeleton = () => <ListSkeleton data-slot="skeleton" />;

const OpenedLink = () => {
  const { state, expire, forgetMismatch, retry } = useLinkContent();
  const redirect = useRedirect();
  const translate = useTranslate();
  const [savePassword, { error, isPending }] = useSetPassword({
    onSuccess: () => {
      clearPendingLink();
      redirect("/");
    },
    onError: (error) => {
      if (isRejectedLink(error)) expire();
    },
  });

  if (state.status === "loading" || state.status === "joined")
    return <LinkSkeleton />;
  if (state.status === "unavailable")
    return <UnavailableLink onRetry={retry} />;
  if (state.status === "expired")
    return state.type === "recovery" ? (
      <ExpiredRecoveryLink />
    ) : (
      <ExpiredInvitationLink />
    );

  const formProps = {
    error:
      error &&
      (getPasswordRefusal(error) ?? translate("crm.auth.save_password_failed")),
    isSaving: isPending,
    onSubmit: (password: string) => {
      const { tokens } = readPendingLink();
      if (!tokens) return expire();
      savePassword({
        access_token: tokens.accessToken,
        refresh_token: tokens.refreshToken,
        password,
      });
    },
  };
  return state.status === "recovery" ? (
    <RecoveryForm {...formProps} />
  ) : (
    <InvitationForm
      {...formProps}
      invitee={state.invitee}
      isGoogleMismatch={state.google === "mismatch"}
      onGoogleStart={forgetMismatch}
    />
  );
};

export const SetPasswordPage = () => {
  const { pathname, search } = useLocation();
  const navigate = useNavigate();

  useEffect(() => {
    if (!search) return;
    replacePendingLink(search);
    navigate(pathname, { replace: true });
  }, [navigate, pathname, search]);

  return (
    <Layout>
      <div data-region="form" className="flex flex-col gap-4">
        {search ? <LinkSkeleton /> : <OpenedLink />}
      </div>
    </Layout>
  );
};

SetPasswordPage.path = "set-password";
