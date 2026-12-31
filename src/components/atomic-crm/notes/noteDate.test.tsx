import {
  InfiniteListBase,
  RecordContextProvider,
  type CreateParams,
} from "ra-core";
import { render } from "vitest-browser-react";
import { page } from "vitest/browser";

import {
  buildContact,
  buildDeal,
  createCrmDb,
  StoryWrapper,
} from "@/test/StoryWrapper";
import { createDataProvider } from "../providers/fakerest";
import { NoteCreate } from "./NoteCreate";
import { NoteCreateSheet } from "./NoteCreateSheet";

const OPENED_AT = new Date("2026-12-30T10:16:10.000Z");
const SAVED_AT = new Date("2026-12-30T10:18:40.000Z");

const contact = buildContact({ id: 1 });
const deal = buildDeal({ id: 1 });

const createServer = () => {
  const provider = createDataProvider({
    db: createCrmDb({ contacts: [contact], deals: [deal] }),
    silent: true,
  });
  const savedDates: string[] = [];
  const dataProvider = {
    ...provider,
    create: (resource: string, params: CreateParams) => {
      savedDates.push(params.data.date);
      return provider.create(resource, params);
    },
  };
  return { savedDates, dataProvider: dataProvider as never };
};

const renderDealNoteForm = async () => {
  const { savedDates, dataProvider } = createServer();
  await render(
    <StoryWrapper dataProvider={dataProvider}>
      <InfiniteListBase resource="deal_notes" disableSyncWithLocation>
        <RecordContextProvider value={deal}>
          <NoteCreate reference="deals" />
        </RecordContextProvider>
      </InfiniteListBase>
    </StoryWrapper>,
  );
  return savedDates;
};

const saveNote = async () => {
  await page.getByPlaceholder("Add a note").fill("Contract sent");
  await page.getByRole("button", { name: /^(Save|Add this note)$/ }).click();
};

describe("note date", () => {
  beforeEach(() => {
    vi.useFakeTimers({ now: OPENED_AT, toFake: ["Date"] });
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("is the time of saving when the date field is left alone", async () => {
    const savedDates = await renderDealNoteForm();

    vi.setSystemTime(SAVED_AT);
    await saveNote();

    await expect.poll(() => savedDates).toEqual([SAVED_AT.toISOString()]);
  });

  it("is the time of saving for a second note from the same form", async () => {
    const savedDates = await renderDealNoteForm();
    await saveNote();
    await expect.element(page.getByPlaceholder("Add a note")).toHaveValue("");

    vi.setSystemTime(SAVED_AT);
    await saveNote();

    await expect
      .poll(() => savedDates)
      .toEqual([OPENED_AT.toISOString(), SAVED_AT.toISOString()]);
  });

  it("is the chosen time when the date field is changed", async () => {
    const savedDates = await renderDealNoteForm();

    await page.getByRole("button", { name: "Show options" }).click();
    await page.getByLabelText("Date").fill("2026-12-24T09:30");
    vi.setSystemTime(SAVED_AT);
    await saveNote();

    await expect
      .poll(() => savedDates)
      .toEqual([new Date("2026-12-24T09:30").toISOString()]);
  });

  it("is the time of saving on the phone, which has no date field", async () => {
    const { savedDates, dataProvider } = createServer();
    await render(
      <StoryWrapper dataProvider={dataProvider}>
        <NoteCreateSheet open onOpenChange={() => {}} contact_id={1} />
      </StoryWrapper>,
    );

    vi.setSystemTime(SAVED_AT);
    await saveNote();

    await expect.poll(() => savedDates).toEqual([SAVED_AT.toISOString()]);
  });
});
