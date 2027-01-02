import type { ReactNode } from "react";
import {
  CoreAdminContext,
  ListBase,
  memoryStore,
  type DataProvider,
} from "ra-core";
import { Link, MemoryRouter, Route, Routes, useLocation } from "react-router";
import { render } from "vitest-browser-react";
import { testI18nProvider } from "@/components/atomic-crm/providers/commons/i18nProvider";
import { createDataProvider } from "@/components/atomic-crm/providers/fakerest";
import type { Tag } from "@/components/atomic-crm/types";
import { buildContact, createCrmDb } from "@/test/StoryWrapper";
import { SideSectionSlot } from "./SideSectionSlot";

export const MAIN_LINKS = [
  "Today",
  "Approvals",
  "Contacts",
  "Companies",
  "Deals",
  "Campaigns",
];

export const contactsUrl = (filter: Record<string, unknown> = {}) =>
  `/contacts?${new URLSearchParams({ filter: JSON.stringify(filter) })}`;

const AddressFilter = () => (
  <output aria-label="Address filter">
    {new URLSearchParams(useLocation().search).get("filter")}
  </output>
);

export const renderContactsPage = (
  children: ReactNode,
  {
    url = contactsUrl(),
    hasSlot = true,
    tags = [],
    getList,
  }: {
    url?: string;
    hasSlot?: boolean;
    tags?: Tag[];
    getList?: DataProvider["getList"];
  } = {},
) => {
  const fakeDataProvider = createDataProvider({
    db: createCrmDb({
      tags,
      contacts: [
        buildContact({ id: 1, status: "hot" }),
        buildContact({ id: 2, status: "hot" }),
        buildContact({ id: 3, status: "cold" }),
      ],
    }),
    silent: true,
  });
  const dataProvider = getList
    ? { ...fakeDataProvider, getList }
    : fakeDataProvider;

  return render(
    <MemoryRouter initialEntries={[url]}>
      <CoreAdminContext
        dataProvider={dataProvider}
        i18nProvider={testI18nProvider}
        store={memoryStore()}
      >
        <div className="flex">
          <aside className="box-border flex h-screen w-[232px] flex-none flex-col gap-[18px] bg-sidebar-gradient px-[14px] pt-[22px] pb-[14px] text-[14.5px] leading-[1.45] text-white">
            <div className="h-9 flex-none">CRM</div>
            <nav aria-label="Main" className="flex flex-col gap-[3px]">
              {MAIN_LINKS.map((name) => (
                <Link
                  key={name}
                  to={`/${name.toLowerCase()}`}
                  className="flex h-11 flex-none items-center"
                >
                  {name}
                </Link>
              ))}
            </nav>
            {hasSlot && <SideSectionSlot />}
            <button type="button" className="h-[52px] flex-none">
              Riley Chen
            </button>
          </aside>
          <main>
            <Routes>
              <Route
                path="/contacts"
                element={<ListBase resource="contacts">{children}</ListBase>}
              />
              <Route path="*" element={<h1>Another page</h1>} />
            </Routes>
            <AddressFilter />
          </main>
        </div>
      </CoreAdminContext>
    </MemoryRouter>,
  );
};
