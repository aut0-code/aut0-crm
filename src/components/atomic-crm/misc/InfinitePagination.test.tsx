import { InfiniteListBase, RecordsIterator } from "ra-core";
import { render } from "vitest-browser-react";

import { buildCompany, StoryWrapper } from "@/test/StoryWrapper";
import type { Company } from "../types";
import { InfinitePagination } from "./InfinitePagination";

const PAGE_SIZE = 25;

const COMPANIES = Array.from({ length: PAGE_SIZE + 1 }, (_, index) =>
  buildCompany({
    id: index + 1,
    name: `Company ${String(index + 1).padStart(2, "0")}`,
  }),
);

/** A busy browser reports the list leaving and reaching its end in one call. */
class BatchingObserver {
  private report: (entries: { isIntersecting: boolean }[]) => void;

  constructor(report: BatchingObserver["report"]) {
    this.report = report;
  }

  observe() {
    this.report([{ isIntersecting: false }, { isIntersecting: true }]);
  }

  unobserve() {}
}

describe("InfinitePagination", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("loads the next page when the browser reports the end of the list last", async () => {
    vi.stubGlobal("IntersectionObserver", BatchingObserver);

    const screen = await render(
      <StoryWrapper data={{ companies: COMPANIES }}>
        <InfiniteListBase
          resource="companies"
          perPage={PAGE_SIZE}
          sort={{ field: "name", order: "ASC" }}
        >
          <RecordsIterator<Company>
            render={(company) => <p>{company.name}</p>}
          />
          <InfinitePagination />
        </InfiniteListBase>
      </StoryWrapper>,
    );

    await expect.element(screen.getByText("Company 26")).toBeInTheDocument();
  });
});
