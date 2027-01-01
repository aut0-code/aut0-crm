import type { AuthProvider } from "ra-core";

import {
  createFakeSupabaseServer,
  FAKE_PASSWORD,
} from "@/test/fakeSupabaseServer";
import { getAuthProvider } from "./authProvider";
import { getDataProvider } from "./dataProvider";
import { getSupabaseClient } from "./supabase";

vi.hoisted(() => {
  window._atomicCrmConfig = {
    supabaseUrl: "http://127.0.0.1:54341",
    supabasePublishableKey: "synthetic-key",
  };
});

const previous = { id: 1, user_id: "user-a", email: "a@example.invalid" };
const next = { id: 2, user_id: "user-b", email: "b@example.invalid" };

const refuse = (status: number) =>
  new Response(JSON.stringify({ message: "Refused" }), { status });

let server: ReturnType<typeof createFakeSupabaseServer>;
let authProvider: AuthProvider;
let replyToTags: ((response: Response) => void) | undefined;

const signIn = ({ email }: typeof previous) =>
  authProvider.login({ email, password: FAKE_PASSWORD });

const readUserId = async () =>
  (await getSupabaseClient().auth.getSession()).data.session?.user.id;

/** Sends a request and returns a function that has the server refuse it. */
const sendRequest = async () => {
  const error = getDataProvider()
    .getMany("tags", { ids: [1] })
    .then(
      () => expect.unreachable("The server refuses the request"),
      (reason: unknown) => reason,
    );
  await vi.waitFor(() => expect(replyToTags).toBeDefined());
  return (status: number) => {
    replyToTags?.(refuse(status));
    return error;
  };
};

describe("a request refused after the session changed", () => {
  beforeEach(async () => {
    localStorage.clear();
    replyToTags = undefined;
    server = createFakeSupabaseServer([previous, next]);
    vi.stubGlobal("fetch", (input: RequestInfo | URL, init?: RequestInit) =>
      String(input).includes("/rest/v1/tags")
        ? new Promise<Response>((resolve) => {
            replyToTags = resolve;
          })
        : server.fetch(input, init),
    );
    authProvider = getAuthProvider();
    await signIn(previous);
    await authProvider.checkAuth({});
  });

  afterEach(async () => {
    await getSupabaseClient().auth.signOut({ scope: "local" });
    vi.unstubAllGlobals();
    localStorage.clear();
  });

  it.each([401, 403])(
    "keeps the next person signed in when the previous one gets a %i",
    async (status) => {
      const refuseRequest = await sendRequest();
      await authProvider.logout({});
      await signIn(next);
      await authProvider.checkAuth({});

      const error = await refuseRequest(status);

      await expect(authProvider.checkError(error)).resolves.toBeUndefined();
      expect(await readUserId()).toBe(next.user_id);
    },
  );

  it("keeps a person signed in when a request sent before sign-in is refused", async () => {
    await authProvider.logout({});
    const refuseRequest = await sendRequest();
    await signIn(next);

    const error = await refuseRequest(403);

    await expect(authProvider.checkError(error)).resolves.toBeUndefined();
  });

  it("still ends the session that sent the request on a 403", async () => {
    const refuseRequest = await sendRequest();

    const error = await refuseRequest(403);

    await expect(authProvider.checkError(error)).rejects.toBeUndefined();
  });
});
