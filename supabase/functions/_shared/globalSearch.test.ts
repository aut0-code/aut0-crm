import type { PGlite } from "@electric-sql/pglite";
import { createTestDatabase } from "../mcp/testDatabase.ts";

const MEMBER = "00000000-0000-4000-8000-000000000001";

const PRACTICE = 1;
const PROVIDER = 1;
const LEGACY = 2;
const HIDDEN = 3;

const DIRECT_PHONE = "5550100177";
const DIRECT_EMAIL = "avery@direct.example.invalid";
const OFFICE_EMAIL = "office@harbor.example.invalid";

const FIXTURES = `
  insert into auth.users (id, email) values ('${MEMBER}', 'member@example.invalid');
  insert into public.fixture_runs (run_id) values ('other-run');
  insert into public.companies (id, name) values (${PRACTICE}, 'Harbor');
  insert into public.contacts (id, first_name, last_name, company_id, phone_jsonb, fixture_run_id) values
    (${PROVIDER}, 'Avery', 'Provider', ${PRACTICE}, null, null),
    (${LEGACY}, 'Blake', 'Legacy', ${PRACTICE}, '[{"number": "${DIRECT_PHONE}", "type": "Work"}]', null),
    (${HIDDEN}, 'Hidden', 'Person', null, null, 'other-run');
  insert into public.contact_channels (contact_id, kind, value) values (${HIDDEN}, 'phone', '${DIRECT_PHONE}');
`;

let database: PGlite;

beforeAll(async () => {
  database = await createTestDatabase();
  await database.exec(FIXTURES);
}, 60_000);

afterAll(() => database.close());

beforeEach(async () => {
  await database.exec("begin; set local role authenticated;");
  await database.query("select set_config('request.jwt.claims', $1, true)", [
    JSON.stringify({ role: "authenticated", sub: MEMBER }),
  ]);
});

afterEach(() => database.exec("rollback"));

const addChannel = (channel: Record<string, string>) =>
  database.query(
    `select public.save_provider_edit(jsonb_build_object(
      'id', ${PROVIDER}::bigint,
      'expected_revision', public.get_provider_revision(${PROVIDER}),
      'channels_to_add', jsonb_build_array($1::jsonb)
    ))`,
    [JSON.stringify(channel)],
  );

const search = async (query: string, maxResults = 50) => {
  const { rows } = await database.query<{ record_id: number; content: string }>(
    "select record_id, content from public.global_search($1, array['contacts'], $2)",
    [query, maxResults],
  );
  return rows;
};

const searchIds = async (query: string) =>
  (await search(query)).map(({ record_id }) => record_id).sort();

describe("global_search on provider channels", () => {
  it("finds a provider by a direct phone, next to a contact with the number on its record", async () => {
    await addChannel({ scope: "shared", kind: "email", value: OFFICE_EMAIL });
    await addChannel({ scope: "direct", kind: "phone", value: DIRECT_PHONE });

    expect(await searchIds(DIRECT_PHONE)).toEqual([PROVIDER, LEGACY]);
    expect(await searchIds("55501")).toEqual([PROVIDER, LEGACY]);
  });

  it("finds a provider by a direct email and returns the address to highlight", async () => {
    await addChannel({ scope: "direct", kind: "email", value: DIRECT_EMAIL });

    const results = await search(DIRECT_EMAIL);

    expect(results).toEqual([{ record_id: PROVIDER, content: DIRECT_EMAIL }]);
  });

  it("matches words of the name and of the channel together, each word required", async () => {
    await addChannel({ scope: "direct", kind: "phone", value: DIRECT_PHONE });

    expect(await searchIds(`avery ${DIRECT_PHONE}`)).toEqual([PROVIDER]);
    expect(await searchIds(`casey ${DIRECT_PHONE}`)).toEqual([]);
  });

  it("ranks a channel match with a record match, so a small limit does not always drop it", async () => {
    await addChannel({ scope: "direct", kind: "phone", value: DIRECT_PHONE });
    await database.exec(
      `reset role; update public.contacts set first_seen = now() where id = ${PROVIDER}; set local role authenticated;`,
    );

    const [first] = await search(DIRECT_PHONE, 1);

    expect(first.record_id).toBe(PROVIDER);
  });

  it("does not return a provider for the shared channel of the practice", async () => {
    await addChannel({ scope: "shared", kind: "email", value: OFFICE_EMAIL });

    expect(await searchIds(OFFICE_EMAIL)).toEqual([]);
  });

  it("stops finding a provider by a retired direct channel", async () => {
    await addChannel({ scope: "direct", kind: "email", value: DIRECT_EMAIL });
    await database.exec(
      `update public.contact_channels set retired_at = now() where contact_id = ${PROVIDER}`,
    );

    expect(await searchIds(DIRECT_EMAIL)).toEqual([]);
    expect(await searchIds("avery")).toEqual([PROVIDER]);
  });

  it("lists an address once when the record and a direct channel both have it", async () => {
    await addChannel({ scope: "direct", kind: "phone", value: DIRECT_PHONE });
    await database.exec(
      `update public.contacts set phone_jsonb = '[{"number": "${DIRECT_PHONE}", "type": "Work"}]' where id = ${PROVIDER}`,
    );

    const results = await search(`avery ${DIRECT_PHONE}`);

    expect(results).toEqual([{ record_id: PROVIDER, content: DIRECT_PHONE }]);
  });
});
