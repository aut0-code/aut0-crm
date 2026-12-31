import type { Meta } from "@storybook/react-vite";
import { ListBase, memoryStore, ResourceContextProvider } from "ra-core";
import type { ReactNode } from "react";

import { buildContact, StoryWrapper } from "@/test/StoryWrapper";

import pack from "../../../../docs/design/crm-redesign/regions.json";
import { toLayoutStep } from "../misc/redesign/parts.stories";
import { ContactListEmpty, ContactListNoMatch } from "./ContactListStates";
import { ContactSelectionBar } from "./ContactSelectionBar";

const meta = {
  title: "Atomic CRM/Contacts/Contact List States",
} satisfies Meta;

export default meta;

const contacts = Array.from({ length: 9 }, (_, index) =>
  buildContact({ id: index + 1 }),
);

const Specimen = ({
  region,
  children,
}: {
  region: keyof typeof pack.states.regions;
  children: ReactNode;
}) => {
  const [left, top, width] = pack.states.regions[region].map(toLayoutStep);
  return (
    <div className="absolute" style={{ left, top, width }}>
      {children}
    </div>
  );
};

export const OnTheStatesBoard = () => (
  <StoryWrapper
    data={{ contacts }}
    store={memoryStore({ "contacts.selectedIds": [1, 2, 3] })}
  >
    <ResourceContextProvider value="contacts">
      <Specimen region="no-contacts-yet">
        <ContactListEmpty />
      </Specimen>
      <Specimen region="filters-match-nothing">
        <ContactListNoMatch onClear={() => {}} />
      </Specimen>
      <Specimen region="contacts-selected-floats-at-the-bottom-of-the-li">
        <ListBase>
          <ContactSelectionBar />
        </ListBase>
      </Specimen>
    </ResourceContextProvider>
  </StoryWrapper>
);
