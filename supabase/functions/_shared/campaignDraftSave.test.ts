// @vitest-environment node
import type { PGlite } from "@electric-sql/pglite";
import { createTestDatabase } from "../mcp/testDatabase.ts";

const MEMBER = "00000000-0000-4000-8000-000000000001";
const RUN_MEMBER = "00000000-0000-4000-8000-000000000002";
const NON_MEMBER = "00000000-0000-4000-8000-000000000003";
const RUN = "synthetic-run";
const MISSING_CONTACT = 999;
const AUDIENCE = { v: 1, contacts: {}, selectedContactIds: [4, 5] };

type DraftSave = {
  campaign: Record<string, unknown>;
  contactIds?: number[];
  version?: string;
  requestKey?: string;
};

let database: PGlite;

const become = async (role: string, userId?: string) => {
  await database.exec("reset role");
  await database.query("select set_config('request.jwt.claims', $1, true)", [
    JSON.stringify({ role, sub: userId }),
  ]);
  await database.exec(`set local role ${role}`);
};

const save = async ({
  campaign,
  contactIds,
  version,
  requestKey,
}: DraftSave) => {
  const { rows } = await database.query<{
    result: { campaign_id: number; is_conflict: boolean };
  }>("select public.save_campaign_draft($1, $2::bigint[], $3, $4) as result", [
    JSON.stringify(campaign),
    contactIds ? `{${contactIds}}` : null,
    version ?? null,
    requestKey ?? null,
  ]);
  return rows[0].result;
};

const failureOf = async (draft: DraftSave) => {
  await database.exec("savepoint attempt");
  const failure = await save(draft).then(
    () => null,
    ({ code, hint }) => ({ code, hint }),
  );
  await database.exec("rollback to savepoint attempt");
  return failure;
};

const readCampaigns = async () =>
  (
    await database.query(`
      select name, status,
        (select count(*)::int from public.crm_campaign_people where campaign_id = campaign.id) as people,
        (select count(*)::int from public.crm_campaign_messages where campaign_id = campaign.id) as messages
      from public.crm_campaigns as campaign order by id`)
  ).rows;

const readVersion = async (id: number) =>
  (
    await database.query<{ version: string }>(
      "select public.campaign_version($1) as version",
      [id],
    )
  ).rows[0].version;

const FIRST: DraftSave = {
  campaign: { name: "First", audience_filter: AUDIENCE },
  contactIds: [4, 5],
  requestKey: "draft-1",
};

const submitWithMessages = async (id: number) => {
  await database.exec(`
    reset role;
    insert into public.crm_campaign_steps (campaign_id, step_order, day_offset, purpose)
    values (${id}, 1, 0, 'Introduce the service');
    insert into public.crm_campaign_messages (campaign_id, person_id, step_id, subject, body)
    select ${id}, person.id, step.id, 'Synthetic hello', 'Synthetic message'
    from public.crm_campaign_people as person
    join public.crm_campaign_steps as step using (campaign_id) where campaign_id = ${id};
    update public.crm_campaigns
    set status = 'needs_approval', content_hash = crm_private.campaign_content_hash(id),
      start_date = '2027-02-01', sending_start_hour = 9, sending_end_hour = 16, time_zone = 'UTC'
    where id = ${id};`);
  await become("authenticated", MEMBER);
};

beforeAll(async () => {
  database = await createTestDatabase();
  await database.exec(`
    insert into public.fixture_runs (run_id) values ('${RUN}');
    insert into auth.users (id, email, is_sso_user) values
      ('${MEMBER}', 'member@example.test', true),
      ('${RUN_MEMBER}', 'run-member@example.test', true),
      ('${NON_MEMBER}', 'visitor@example.test', true);
    delete from public.sales where user_id = '${NON_MEMBER}';
    update public.sales set fixture_run_id = '${RUN}' where user_id = '${RUN_MEMBER}';
    insert into public.contacts (id, last_name, email_jsonb) values
      (4, 'Provider', '[{"email":"four@example.test","type":"Work"}]'),
      (5, 'Provider', '[{"email":"five@example.test","type":"Work"}]');`);
}, 60_000);

afterAll(() => database?.close());

beforeEach(async () => {
  await database.exec("begin");
  await become("authenticated", MEMBER);
});

afterEach(() => database.exec("rollback"));

describe("saving a campaign draft", () => {
  it("creates the campaign and its people together, or neither", async () => {
    expect(
      await failureOf({ ...FIRST, contactIds: [4, MISSING_CONTACT] }),
    ).toMatchObject({ code: "23503" });
    expect(await readCampaigns()).toEqual([]);

    await save(FIRST);

    expect(await readCampaigns()).toEqual([
      { name: "First", status: "draft", people: 2, messages: 0 },
    ]);
  });

  it("finds the same campaign again when a create is retried, and makes another for another key", async () => {
    const first = await save(FIRST);

    expect(await save(FIRST)).toEqual(first);
    expect(await readCampaigns()).toHaveLength(1);

    const second = await save({ ...FIRST, requestKey: "draft-2" });

    expect(second.campaign_id).not.toBe(first.campaign_id);
    expect(await readCampaigns()).toHaveLength(2);
  });

  it("changes nothing when a create is retried after the campaign was submitted", async () => {
    const first = await save(FIRST);
    await submitWithMessages(first.campaign_id);

    expect(await save(FIRST)).toEqual(first);
    expect(
      await save({
        ...FIRST,
        campaign: { ...FIRST.campaign, name: "Second" },
        contactIds: [],
      }),
    ).toEqual({ campaign_id: first.campaign_id, is_conflict: true });

    expect(await readCampaigns()).toEqual([
      { name: "First", status: "needs_approval", people: 2, messages: 2 },
    ]);
  });

  it("refuses a stale version without changing anything, and accepts the current one", async () => {
    const { campaign_id: id } = await save(FIRST);
    const seen = await readVersion(id);
    const mine = {
      campaign: { id, name: "Mine" },
      contactIds: [],
      version: seen,
    };
    await save({ campaign: { id, name: "Theirs" }, version: seen });

    expect(await failureOf(mine)).toEqual({
      code: "40001",
      hint: "crm_campaign_version_stale",
    });
    expect(await readCampaigns()).toMatchObject([
      { name: "Theirs", people: 2 },
    ]);

    await save({ ...mine, version: await readVersion(id) });
    expect(await readCampaigns()).toMatchObject([{ name: "Mine", people: 0 }]);
  });

  it("keeps the people, messages and status of a submitted campaign that is renamed", async () => {
    const { campaign_id: id } = await save(FIRST);
    await submitWithMessages(id);

    await save({
      campaign: { id, name: "Renamed" },
      version: await readVersion(id),
    });

    expect(await readCampaigns()).toEqual([
      { name: "Renamed", status: "needs_approval", people: 2, messages: 2 },
    ]);
  });

  it("refuses a create without a key, a change without a version and callers outside the scope", async () => {
    const { campaign_id: id } = await save(FIRST);
    const rename = { campaign: { id, name: "Renamed" } };
    const version = await readVersion(id);

    expect(await failureOf({ ...FIRST, requestKey: undefined })).toMatchObject({
      code: "22023",
    });
    expect(await failureOf(rename)).toEqual({
      code: "22023",
      hint: "crm_campaign_invalid",
    });

    await become("authenticated", RUN_MEMBER);
    expect(await failureOf({ ...rename, version })).toEqual({
      code: "P0002",
      hint: "crm_campaign_not_found",
    });

    for (const [role, userId] of [["anon"], ["authenticated", NON_MEMBER]]) {
      await become(role, userId);
      expect(await failureOf(FIRST)).toMatchObject({ code: "42501" });
      expect(await failureOf({ ...rename, version })).toMatchObject({
        code: "42501",
      });
    }
  });
});
