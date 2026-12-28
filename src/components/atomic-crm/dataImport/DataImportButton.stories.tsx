import type { Meta } from "@storybook/react-vite";
import type { ReactNode } from "react";
import { ResourceDefinitionContextProvider } from "ra-core";

import { StoryWrapper } from "@/test/StoryWrapper";
import { DataImportButton } from "./DataImportButton";
import { DataImportProvider } from "./DataImportProvider";
import type { ImportableResourceName } from "./useImportableResources";

const meta = {
  title: "Atomic CRM/Data Import/Data Import Button",
  parameters: {
    layout: "fullscreen",
  },
} satisfies Meta;

export default meta;

export const AllResources = () => (
  <StoryWrapper>
    <DataImportButton />
  </StoryWrapper>
);

export const SingleResource = ({
  resource,
}: {
  resource: ImportableResourceName;
}) => (
  <StoryWrapper>
    <DataImportButton resource={resource} />
  </StoryWrapper>
);

export const WithoutDealsResource = ({
  children = <DataImportButton />,
}: {
  children?: ReactNode;
}) => (
  <StoryWrapper>
    <ResourceDefinitionContextProvider
      definitions={{
        contacts: { name: "contacts" },
        companies: { name: "companies" },
      }}
    >
      <DataImportProvider>{children}</DataImportProvider>
    </ResourceDefinitionContextProvider>
  </StoryWrapper>
);
