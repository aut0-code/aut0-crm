export type SignInNotice = "access_removed" | "sign_in_failed";

const NOTICE_PARAM = "reason";

const NOTICE_MESSAGES: Record<SignInNotice, string> = {
  access_removed: "crm.auth.access_removed",
  sign_in_failed: "ra.auth.sign_in_error",
};

let currentNotice: SignInNotice | undefined;

/** Kept until someone signs in, because ending a session can log out twice. */
export const setSignInNotice = (notice?: SignInNotice): void => {
  currentNotice = notice;
};

export const getNoticeRedirect = (): string | undefined =>
  currentNotice && `/login?${NOTICE_PARAM}=${currentNotice}`;

export const getNoticeRefusal = () => {
  const redirectTo = getNoticeRedirect();
  return redirectTo && { redirectTo, message: false };
};

export const readNoticeMessage = (search: string): string | undefined => {
  const notice = new URLSearchParams(search).get(NOTICE_PARAM);
  return notice != null && Object.hasOwn(NOTICE_MESSAGES, notice)
    ? NOTICE_MESSAGES[notice as SignInNotice]
    : undefined;
};
