import type { PGlite } from "@electric-sql/pglite";
import { createTestDatabase } from "../mcp/testDatabase.ts";
import { createMembershipLookup, derivePrincipal } from "./principal.ts";

const MEMBER = "00000000-0000-4000-8000-000000000001";
const APPROVER = "00000000-0000-4000-8000-000000000002";
const AGENT = "00000000-0000-4000-8000-000000000003";
const PENDING_INVITEE = "00000000-0000-4000-8000-000000000004";
const STRANGER = "00000000-0000-4000-8000-000000000009";

const MEMBER_EMAIL = "member@aut0.io";
const APPROVER_EMAIL = "approver@aut0.io";
const AGENT_EMAIL = "agent@aut0.io";
const STRANGER_EMAIL = "stranger@aut0.io";

const INVITATION_REQUIRED = "Google sign-in requires an invitation";
const REFUSED = "Google sign-in is limited to invited aut0.io accounts";

type Row = Record<string, unknown>;
type IdentityData = Row & { custom_claims?: Row };

let database: PGlite;

const rowsOf = async (sql: string, params: unknown[] = []) =>
  (await database.query<Row>(sql, params)).rows;

const inTransaction = async <Result>(run: () => Promise<Result>) => {
  await database.exec("savepoint request");
  try {
    return await run();
  } catch (error) {
    await database.exec("rollback to request");
    throw error;
  } finally {
    await database.exec(
      "release request; reset role; select set_config('request.jwt.claims', '', true)",
    );
  }
};

const asAuthServer = <Result>(run: () => Promise<Result>) =>
  inTransaction(async () => {
    await database.exec("set local role supabase_auth_admin");
    return run();
  });

const asMember = (userId: string, sql: string, params: unknown[] = []) =>
  inTransaction(async () => {
    await database.query("select set_config('request.jwt.claims', $1, true)", [
      JSON.stringify({ role: "authenticated", sub: userId }),
    ]);
    await database.exec("set local role authenticated");
    return rowsOf(sql, params);
  });

const invite = async (
  userId: string,
  email: string,
  { firstName = "Mira", appMetadata = {} } = {},
) => {
  await rowsOf("insert into public.user_invitations (user_id) values ($1)", [
    userId,
  ]);
  await asAuthServer(async () => {
    await rowsOf(
      `insert into auth.users (id, email, raw_user_meta_data, raw_app_meta_data)
       values ($1, $2, $3, $4)`,
      [
        userId,
        email,
        { first_name: firstName, last_name: "Member" },
        { provider: "email", providers: ["email"], ...appMetadata },
      ],
    );
    await rowsOf(
      `insert into auth.identities (provider_id, user_id, identity_data, provider)
       values ($1::text, $1::uuid, $2, 'email')`,
      [userId, { sub: userId, email, email_verified: false }],
    );
  });
};

const googleIdentity = (
  email: string,
  overrides: Partial<IdentityData> = {},
): IdentityData => ({
  iss: "https://accounts.google.com",
  sub: `google-${email}`,
  name: "Google Profile",
  full_name: "Google Profile",
  email,
  email_verified: true,
  custom_claims: { hd: "aut0.io" },
  ...overrides,
});

// The writes below follow createAccountFromExternalIdentity in Supabase Auth:
// https://github.com/supabase/auth/blob/v2.197.0/internal/api/external.go
const insertGoogleIdentity = (userId: string, identity: IdentityData) =>
  rowsOf(
    `insert into auth.identities (provider_id, user_id, identity_data, provider)
     values ($1, $2, $3, 'google')`,
    [identity.sub, userId, identity],
  );

const signUpWithGoogle = (userId: string, identity: IdentityData) =>
  asAuthServer(async () => {
    await rowsOf(
      `insert into auth.users (id, email, raw_user_meta_data, raw_app_meta_data)
       values ($1, $2, $3, '{"provider": "google", "providers": ["google"]}')`,
      [userId, identity.email, identity],
    );
    await insertGoogleIdentity(userId, identity);
  });

const linkGoogle = (userId: string, identity: IdentityData) =>
  asAuthServer(async () => {
    await insertGoogleIdentity(userId, identity);
    await rowsOf(
      `update auth.users set raw_user_meta_data = raw_user_meta_data || $2,
         raw_app_meta_data = raw_app_meta_data || '{"provider": "email", "providers": ["email", "google"]}'
       where id = $1`,
      [userId, identity],
    );
  });

const linkGoogleToUnconfirmed = (userId: string, identity: IdentityData) =>
  asAuthServer(async () => {
    await insertGoogleIdentity(userId, identity);
    await rowsOf(
      "update auth.users set raw_user_meta_data = $2 where id = $1",
      [userId, identity],
    );
    await rowsOf(
      "delete from auth.identities where user_id = $1 and provider = 'email'",
      [userId],
    );
    await rowsOf(
      `update auth.users
       set raw_app_meta_data = raw_app_meta_data || '{"provider": "google", "providers": ["google"]}'
       where id = $1`,
      [userId],
    );
  });

const signInWithGoogle = (identity: IdentityData) =>
  asAuthServer(() =>
    rowsOf(
      `update auth.identities set identity_data = $2, last_sign_in_at = now()
       where provider = 'google' and provider_id = $1 returning user_id`,
      [identity.sub, identity],
    ),
  );

const changeEmail = (userId: string, email: string) =>
  asAuthServer(() =>
    rowsOf("update auth.users set email = $2 where id = $1", [userId, email]),
  );

const accessRows = () =>
  Promise.all(
    [
      "auth.users",
      "auth.identities",
      "public.sales",
      "public.user_invitations",
    ].map((table) => rowsOf(`select * from ${table} order by 1`)),
  );

const memberOf = (userId: string) =>
  rowsOf("select * from public.sales where user_id = $1", [userId]);

const principalOf = async (userId: string) => {
  const membership = await createMembershipLookup({
    findSale: async () => (await memberOf(userId))[0] as never,
    findAuthUser: async () => {
      const [account] = await rowsOf(
        "select raw_app_meta_data as app_metadata from auth.users where id = $1",
        [userId],
      );
      return account as never;
    },
  })(userId);
  return derivePrincipal({ userId, client: "web" }, membership);
};

beforeAll(async () => {
  database = await createTestDatabase();
}, 120_000);

afterAll(() => database?.close());

beforeEach(() => database.exec("begin"));

afterEach(() => database.exec("rollback"));

describe("Google sign-in", () => {
  it("refuses the first user of an uninitialized CRM without writing rows", async () => {
    await expect(
      signUpWithGoogle(STRANGER, googleIdentity(STRANGER_EMAIL)),
    ).rejects.toThrow(INVITATION_REQUIRED);

    expect(await accessRows()).toEqual([[], [], [], []]);
  });

  describe("with invited members", () => {
    beforeEach(async () => {
      await rowsOf(
        "insert into public.user_invitations (user_id) values ($1)",
        [PENDING_INVITEE],
      );
      await invite(MEMBER, MEMBER_EMAIL);
      await invite(APPROVER, APPROVER_EMAIL, {
        firstName: "Avery",
        appMetadata: { crm_role: "approver" },
      });
      await invite(AGENT, AGENT_EMAIL, {
        appMetadata: { crm_role: "agent", crm_agent_id: "synthetic-agent" },
      });
    });

    it("links a Google identity to an invited aut0.io member", async () => {
      await linkGoogle(MEMBER, googleIdentity(MEMBER_EMAIL));

      expect(await signInWithGoogle(googleIdentity(MEMBER_EMAIL))).toEqual([
        { user_id: MEMBER },
      ]);
      expect(
        await asMember(
          MEMBER,
          "select crm_private.is_crm_member() as is_member",
        ),
      ).toEqual([{ is_member: true }]);
    });

    it("refuses a Google sign-up for an uninvited aut0.io address without writing rows", async () => {
      const before = await accessRows();

      await expect(
        signUpWithGoogle(STRANGER, googleIdentity(STRANGER_EMAIL)),
      ).rejects.toThrow(INVITATION_REQUIRED);

      expect(await accessRows()).toEqual(before);
    });

    it("refuses a Google identity on an account without a member", async () => {
      await rowsOf("delete from public.sales where user_id = $1", [MEMBER]);
      const before = await accessRows();

      await expect(
        linkGoogle(MEMBER, googleIdentity(MEMBER_EMAIL)),
      ).rejects.toThrow(REFUSED);

      expect(await accessRows()).toEqual(before);
    });

    it.each<[string, Partial<IdentityData>]>([
      [
        "a consumer address",
        { email: "member@gmail.com", custom_claims: undefined },
      ],
      ["no hosted domain", { custom_claims: undefined }],
      ["another hosted domain", { custom_claims: { hd: "example.com" } }],
      ["a lookalike domain", { email: "member@notaut0.io" }],
      ["a subdomain", { email: "member@aut0.io.example.com" }],
      ["no email", { email: undefined }],
      ["an unverified email", { email_verified: false }],
      ["no email verification", { email_verified: undefined }],
    ])("refuses a Google identity with %s", async (_case, overrides) => {
      const refused = googleIdentity(MEMBER_EMAIL, overrides);
      const before = await accessRows();

      await expect(linkGoogle(MEMBER, refused)).rejects.toThrow(REFUSED);
      expect(await accessRows()).toEqual(before);

      await linkGoogle(MEMBER, googleIdentity(MEMBER_EMAIL));
      await expect(signInWithGoogle(refused)).rejects.toThrow(REFUSED);
    });

    it("refuses to link a Google identity with another aut0.io address", async () => {
      const before = await accessRows();

      await expect(
        linkGoogle(MEMBER, googleIdentity(STRANGER_EMAIL)),
      ).rejects.toThrow(REFUSED);

      expect(await accessRows()).toEqual(before);
    });

    it("refuses the next Google sign-in when the Google address no longer matches the member", async () => {
      const linked = googleIdentity(MEMBER_EMAIL);
      await linkGoogle(MEMBER, linked);
      const before = await accessRows();

      await expect(
        signInWithGoogle({ ...linked, email: STRANGER_EMAIL }),
      ).rejects.toThrow(REFUSED);

      expect(await accessRows()).toEqual(before);
    });

    it.each(["renamed@aut0.io", "member@example.com"])(
      "refuses the old Google address after the member's email changes to %s",
      async (newEmail) => {
        await linkGoogle(MEMBER, googleIdentity(MEMBER_EMAIL));
        await changeEmail(MEMBER, newEmail);

        await expect(
          signInWithGoogle(googleIdentity(MEMBER_EMAIL)),
        ).rejects.toThrow(REFUSED);

        expect(await memberOf(MEMBER)).toMatchObject([{ email: newEmail }]);
      },
    );

    it("accepts the new Google address after the member's email changes", async () => {
      const linked = googleIdentity(MEMBER_EMAIL);
      await linkGoogle(MEMBER, linked);
      await changeEmail(MEMBER, "renamed@aut0.io");

      expect(
        await signInWithGoogle({ ...linked, email: "renamed@aut0.io" }),
      ).toEqual([{ user_id: MEMBER }]);
    });

    it("matches the Google address to the member without regard to case", async () => {
      await linkGoogle(MEMBER, googleIdentity("Member@Aut0.io"));

      expect(await signInWithGoogle(googleIdentity("Member@Aut0.io"))).toEqual([
        { user_id: MEMBER },
      ]);
    });

    it.each([
      "member@example.com",
      "member@notaut0.io",
      "member@aut0.io.example.com",
      "@aut0.io",
    ])(
      "refuses a member whose own address is %s even when Google matches it",
      async (email) => {
        await changeEmail(MEMBER, email);

        await expect(linkGoogle(MEMBER, googleIdentity(email))).rejects.toThrow(
          REFUSED,
        );
      },
    );

    it("refuses the next Google sign-in of a disabled member", async () => {
      await linkGoogle(MEMBER, googleIdentity(MEMBER_EMAIL));
      await rowsOf(
        "update public.sales set disabled = true where user_id = $1",
        [MEMBER],
      );

      await expect(
        signInWithGoogle(googleIdentity(MEMBER_EMAIL)),
      ).rejects.toThrow(REFUSED);
    });

    it.each([
      ["banned", "banned_until = now() + interval '1 day'"],
      ["banned forever", "banned_until = 'infinity'"],
      ["deleted", "deleted_at = now()"],
    ])(
      "refuses to add or use a Google identity on a %s account whose member is still enabled",
      async (_case, revocation) => {
        const revoke = (userId: string) =>
          rowsOf(`update auth.users set ${revocation} where id = $1`, [userId]);
        await linkGoogle(APPROVER, googleIdentity(APPROVER_EMAIL));
        await revoke(MEMBER);
        await revoke(APPROVER);
        const before = await accessRows();

        await expect(
          linkGoogle(MEMBER, googleIdentity(MEMBER_EMAIL)),
        ).rejects.toThrow(REFUSED);
        await expect(
          signInWithGoogle(googleIdentity(APPROVER_EMAIL)),
        ).rejects.toThrow(REFUSED);

        expect(await memberOf(MEMBER)).toMatchObject([{ disabled: false }]);
        expect(await accessRows()).toEqual(before);
      },
    );

    it("accepts a Google identity once a ban has ended", async () => {
      await rowsOf(
        "update auth.users set banned_until = now() - interval '1 day' where id = $1",
        [MEMBER],
      );

      await linkGoogle(MEMBER, googleIdentity(MEMBER_EMAIL));

      expect(await signInWithGoogle(googleIdentity(MEMBER_EMAIL))).toEqual([
        { user_id: MEMBER },
      ]);
    });

    it("refuses a Google identity on an agent account", async () => {
      await expect(
        linkGoogle(AGENT, googleIdentity(AGENT_EMAIL)),
      ).rejects.toThrow(REFUSED);
    });

    it("keeps one member when Google links to an invited account", async () => {
      const before = await memberOf(MEMBER);

      await linkGoogleToUnconfirmed(MEMBER, googleIdentity(MEMBER_EMAIL));

      expect(before).toMatchObject([
        { first_name: "Mira", last_name: "Member", email: MEMBER_EMAIL },
      ]);
      expect(await memberOf(MEMBER)).toEqual(before);
      expect(
        await rowsOf("select user_id from public.sales where email = $1", [
          MEMBER_EMAIL,
        ]),
      ).toEqual([{ user_id: MEMBER }]);
    });

    it("still renames a member who edits their profile", async () => {
      await rowsOf(
        `update auth.users set raw_user_meta_data = '{"first_name": "Noor", "last_name": "Renamed"}'
         where id = $1`,
        [MEMBER],
      );

      expect(await memberOf(MEMBER)).toMatchObject([
        { first_name: "Noor", last_name: "Renamed" },
      ]);
    });

    it("leaves approver and administrator rights unchanged after a Google link", async () => {
      const readRights = async () => ({
        principals: [await principalOf(MEMBER), await principalOf(APPROVER)],
        administrators: await rowsOf(
          "select user_id, administrator from public.sales order by id",
        ),
      });
      const before = await readRights();
      await database.exec(`
        insert into public.contacts (id, first_name) values (901, 'Ada');
        insert into public.contact_channels (contact_id, kind, value)
          values (901, 'email', 'ada@example.invalid');
      `);
      const connectInbox = async (userId: string, email: string) => {
        const [account] = await rowsOf(
          `insert into public.crm_google_accounts
             (account_id, account_email, owner_sales_id, capabilities, status, connected_at)
           select encode(sha256(convert_to($2, 'UTF8')), 'hex'), $2, id,
             '{https://www.googleapis.com/auth/gmail.send}', 'connected', now()
           from public.sales where user_id = $1
           returning account_id`,
          [userId, email],
        );
        return account.account_id;
      };
      const draftFrom = async (userId: string, inbox: unknown) => {
        const [draft] = await asMember(
          userId,
          "select * from public.create_outreach_draft($1)",
          [
            {
              channel: "email",
              sender_account_id: inbox,
              recipients: [
                {
                  contact_id: 901,
                  channel_scope: "direct",
                  recipient_address: "ada@example.invalid",
                  subject: "Billing support",
                  body: "May we show you how we help practices?",
                },
              ],
            },
          ],
        );
        return draft;
      };
      const memberInbox = await connectInbox(MEMBER, MEMBER_EMAIL);
      const approverInbox = await connectInbox(APPROVER, APPROVER_EMAIL);
      const memberDraft = await draftFrom(MEMBER, memberInbox);
      const ownDraft = await draftFrom(APPROVER, approverInbox);
      const borrowedDraft = await draftFrom(APPROVER, memberInbox);
      const accessTo = (userId: string, draft: Row) =>
        asMember(
          userId,
          "select * from public.get_outreach_decision_access($1)",
          [draft.draft_id],
        );
      const decide = (userId: string, draft: Row) =>
        asMember(
          userId,
          `select decision, is_self_approval
           from public.decide_outreach_draft($1, $2, $3, 'approved')`,
          [draft.draft_id, draft.revision_id, draft.content_hash],
        );

      await linkGoogleToUnconfirmed(MEMBER, googleIdentity(MEMBER_EMAIL));
      await linkGoogleToUnconfirmed(APPROVER, googleIdentity(APPROVER_EMAIL));

      expect(await readRights()).toEqual(before);
      expect(before.principals).toMatchObject([
        { principal: { role: "teammate", permissions: { approve: false } } },
        { principal: { role: "approver", permissions: { approve: true } } },
      ]);
      const refusal =
        "only a designated human who did not prepare the draft can decide it";
      await expect(decide(MEMBER, memberDraft)).rejects.toThrow(refusal);
      await expect(decide(APPROVER, borrowedDraft)).rejects.toThrow(refusal);
      expect(await decide(APPROVER, memberDraft)).toEqual([
        { decision: "approved", is_self_approval: false },
      ]);
      expect(await accessTo(APPROVER, ownDraft)).toEqual([
        {
          can_decide: true,
          is_preparer: true,
          is_self_approval: true,
          denial_reason: null,
          revision_id: ownDraft.revision_id,
        },
      ]);
      expect(await decide(APPROVER, ownDraft)).toEqual([
        { decision: "approved", is_self_approval: true },
      ]);
    });
  });
});
