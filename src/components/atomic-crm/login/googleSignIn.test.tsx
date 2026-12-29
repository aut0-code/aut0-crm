import { memoryStore } from "ra-core";
import { toast } from "sonner";
import { cleanup, render } from "vitest-browser-react";

import {
  createFakeSupabaseServer,
  FAKE_PASSWORD,
} from "@/test/fakeSupabaseServer";
import { buildSale, createCrmDb } from "@/test/StoryWrapper";
import { testI18nProvider } from "../providers/commons/i18nProvider";
import { createDataProvider } from "../providers/fakerest";
import { getAuthProvider } from "../providers/supabase/authProvider";
import { CRM } from "../root/CRM";

vi.mock("../root/config", () => ({
  config: {
    supabaseUrl: "http://127.0.0.1:54341",
    supabasePublishableKey: "synthetic-key",
    googleSignInDomain: "aut0.io",
  },
}));

const REFUSAL =
  "This Google account can't sign in. Use your invited aut0.io account, or ask an administrator for an invitation.";

const member = {
  id: 1,
  user_id: "user-member",
  first_name: "Mira",
  last_name: "Member",
  email: "member@aut0.io",
  avatar: undefined,
};

// Supabase Auth repeats the error in the query string and in the fragment.
const SERVER_ERROR = "Database error saving new user";
const ERROR_PARAMS = new URLSearchParams({
  error: "server_error",
  error_code: "unexpected_failure",
  error_description: SERVER_ERROR,
}).toString();

describe("return from a refused Google sign-in", () => {
  const vitestSearch = window.location.search;

  beforeEach(() => {
    vi.stubGlobal("fetch", createFakeSupabaseServer([member]).fetch);
  });

  afterEach(async () => {
    await cleanup();
    vi.unstubAllGlobals();
    window.history.replaceState(null, "", `${vitestSearch || "?"}#`);
    toast.dismiss();
  });

  it("shows a clear refusal, then lets the member sign in by email", async () => {
    window.history.replaceState(
      null,
      "",
      `?${ERROR_PARAMS}#${ERROR_PARAMS}&sb=`,
    );

    const screen = await render(
      <CRM
        authProvider={getAuthProvider()}
        dataProvider={createDataProvider({
          db: createCrmDb({ sales: [buildSale(member)] }),
          silent: true,
        })}
        i18nProvider={testI18nProvider}
        store={memoryStore()}
        disableTelemetry
      />,
    );

    await expect.element(screen.getByRole("alert")).toHaveTextContent(REFUSAL);
    expect(document.body.textContent).not.toContain(SERVER_ERROR);
    await expect.poll(() => window.location.href).not.toContain("error");

    await screen.getByLabelText(/^Email/).fill(member.email);
    await screen.getByLabelText(/^Password/).fill(FAKE_PASSWORD);
    await screen.getByRole("button", { name: "Sign in", exact: true }).click();

    await expect.poll(() => window.location.hash).toBe("#/");
    await expect
      .element(screen.getByRole("button", { name: "M", exact: true }))
      .toBeVisible();
  });
});
