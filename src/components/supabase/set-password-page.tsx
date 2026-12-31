import { useEffect, useState } from "react";
import { useRedirect, useTranslate } from "ra-core";
import { useSetPassword } from "ra-supabase-core";
import { useLocation, useNavigate } from "react-router";

import {
  ExpiredLink,
  InvitationForm,
  RecoveryForm,
  UnavailableLink,
} from "@/components/atomic-crm/login/InvitationForm";
import {
  clearPendingLink,
  getPasswordRefusal,
  isRejectedLink,
  loadLink,
  readPendingLink,
  replacePendingLink,
  type LinkContent,
  type PendingLink,
} from "@/components/atomic-crm/login/invitation";
import { ListSkeleton } from "@/components/atomic-crm/misc/redesign/ListSkeleton";
import { Layout } from "@/components/supabase/layout";

type LinkState =
  LinkContent | { status: "loading" } | { status: "unavailable" };

const useLinkContent = (link: PendingLink | undefined) => {
  const [state, setState] = useState<LinkState>({
    status: link ? "loading" : "expired",
  });
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    if (!link) return;
    let isCurrent = true;
    loadLink(link)
      .catch((): LinkState => ({ status: "unavailable" }))
      .then((nextState) => {
        if (isCurrent) setState(nextState);
      });
    return () => {
      isCurrent = false;
    };
  }, [link, attempt]);

  useEffect(() => {
    if (state.status === "expired") clearPendingLink();
  }, [state.status]);

  return {
    state,
    expire: () => setState({ status: "expired" }),
    retry: () => {
      setState({ status: "loading" });
      setAttempt((count) => count + 1);
    },
  };
};

const LinkSkeleton = () => <ListSkeleton data-slot="skeleton" />;

const OpenedLink = () => {
  const [link] = useState(readPendingLink);
  const { state, expire, retry } = useLinkContent(link);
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

  if (state.status === "loading") return <LinkSkeleton />;
  if (state.status === "unavailable")
    return <UnavailableLink onRetry={retry} />;
  if (state.status === "expired" || !link) return <ExpiredLink />;

  const formProps = {
    error:
      error &&
      (getPasswordRefusal(error) ?? translate("crm.auth.save_password_failed")),
    isSaving: isPending,
    onSubmit: (password: string) =>
      savePassword({
        access_token: link.accessToken,
        refresh_token: link.refreshToken,
        password,
      }),
  };
  return state.status === "recovery" ? (
    <RecoveryForm {...formProps} />
  ) : (
    <InvitationForm {...formProps} invitee={state.invitee} />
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
