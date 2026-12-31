import { ResourceContextProvider } from "ra-core";
import { render } from "vitest-browser-react";
import { page, userEvent } from "vitest/browser";

import {
  StoryWrapper,
  buildCompany,
  buildDeal,
  createCrmDb,
} from "@/test/StoryWrapper";

import { createDataProvider } from "../providers/fakerest";
import type { Deal } from "../types";
import DealList from "./DealList";

const STAGES = ["initial", "in-discussion", "won", "lost"];

const renderBoard = async (deals: Deal[]) => {
  await page.viewport(1440, 920);
  const dataProvider = createDataProvider({
    db: createCrmDb({ companies: [buildCompany()], deals }),
    latency: 0,
    silent: true,
  });
  const screen = await render(
    <StoryWrapper dataProvider={dataProvider}>
      <ResourceContextProvider value="deals">
        <DealList />
      </ResourceContextProvider>
    </StoryWrapper>,
  );
  await expect
    .poll(() => document.querySelectorAll("[data-rfd-draggable-id]").length)
    .toBe(deals.length);
  return {
    screen,
    readStage: async (id: number) =>
      (await dataProvider.getOne<Deal>("deals", { id })).data.stage,
  };
};

const getColumn = (stage: string) =>
  document.querySelector<HTMLElement>(`[data-region="column-${stage}"]`)!;

const getCard = (id: number) =>
  document.querySelector<HTMLElement>(
    `[data-rfd-drag-handle-draggable-id="${id}"]`,
  )!;

const readOpacities = () =>
  Object.fromEntries(
    STAGES.map((stage) => [stage, getComputedStyle(getColumn(stage)).opacity]),
  );

const lift = async (id: number) => {
  getCard(id).focus();
  await userEvent.keyboard("[Space]");
};

const readTokenColor = (token: string) => {
  const probe = document.createElement("div");
  probe.style.color = `var(${token})`;
  document.body.append(probe);
  const { color } = getComputedStyle(probe);
  probe.remove();
  return color;
};

describe("dragging a deal over the board", () => {
  afterEach(async () => {
    await userEvent.keyboard("{Escape}");
  });

  it.each([
    { from: "initial", dimmed: ["won"] },
    { from: "in-discussion", dimmed: ["initial"] },
    { from: "won", dimmed: ["initial", "in-discussion", "lost"] },
  ])(
    "dims the stages that cannot take a deal from $from",
    async ({ from, dimmed }) => {
      await renderBoard([buildDeal({ id: 1, stage: from })]);
      const opacitiesWith = (dimmedStages: string[]) =>
        Object.fromEntries(
          STAGES.map((stage) => [
            stage,
            dimmedStages.includes(stage) ? "0.5" : "1",
          ]),
        );

      await lift(1);
      await expect.poll(readOpacities).toEqual(opacitiesWith(dimmed));

      await userEvent.keyboard("[Space]");
      await expect.poll(readOpacities).toEqual(opacitiesWith([]));
    },
  );

  it("highlights the stage that accepts the dragged deal, below its heading", async () => {
    const { screen } = await renderBoard([
      buildDeal({ id: 1, stage: "initial" }),
    ]);
    const readLook = () => {
      const { borderStyle, borderWidth, borderColor, backgroundColor } =
        getComputedStyle(getColumn("in-discussion"));
      return { borderStyle, borderWidth, borderColor, backgroundColor };
    };

    await lift(1);
    await userEvent.keyboard("{ArrowRight}");

    await expect.poll(readLook).toEqual({
      borderStyle: "dashed",
      borderWidth: "2px",
      borderColor: readTokenColor("--brand"),
      backgroundColor: readTokenColor("--chip-blue-bg"),
    });
    const heading = screen.getByRole("heading", { name: "In discussion" });
    await expect
      .poll(
        () =>
          getCard(1).getBoundingClientRect().top -
          heading.element().getBoundingClientRect().bottom,
      )
      .toBeGreaterThan(0);
  });

  it("does not highlight a stage that asks for a reason", async () => {
    const { screen } = await renderBoard([
      buildDeal({ id: 1, stage: "in-discussion" }),
    ]);

    await lift(1);
    await userEvent.keyboard("{ArrowRight}");

    await expect
      .element(screen.getByText(/You have moved the item from/))
      .toBeInTheDocument();
    expect(getComputedStyle(getColumn("won")).borderStyle).toBe("solid");
  });

  it("changes nothing and stays silent when a discussed deal goes toward Initial", async () => {
    const { screen, readStage } = await renderBoard([
      buildDeal({ id: 1, stage: "in-discussion" }),
    ]);

    await lift(1);
    await userEvent.keyboard("{ArrowLeft}[Space]");

    await expect
      .poll(() => getColumn("in-discussion").contains(getCard(1)))
      .toBe(true);
    expect(await readStage(1)).toBe("in-discussion");
    await expect
      .element(screen.getByText(/Deal not moved/))
      .not.toBeInTheDocument();
  });

  it("updates each count once when a deal moves", async () => {
    const { screen, readStage } = await renderBoard([
      buildDeal({ id: 1, stage: "initial", index: 0 }),
      buildDeal({ id: 2, stage: "initial", index: 1 }),
    ]);
    const recordCounts = (stage: string, before: string) => {
      const count = screen
        .getByRole("region", { name: stage })
        .getByText(before, { exact: true })
        .element();
      const seen: (string | null)[] = [];
      const observer = new MutationObserver(() => seen.push(count.textContent));
      observer.observe(count, {
        characterData: true,
        childList: true,
        subtree: true,
      });
      onTestFinished(() => observer.disconnect());
      return seen;
    };
    const initialCounts = recordCounts("Initial", "2 deals");
    const discussionCounts = recordCounts("In discussion", "0 deals");

    await lift(1);
    await userEvent.keyboard("{ArrowRight}[Space]");

    await expect.poll(() => readStage(1)).toBe("in-discussion");
    await expect.poll(() => discussionCounts).toEqual(["1 deal"]);
    await new Promise((resolve) => requestAnimationFrame(resolve));
    expect(initialCounts).toEqual(["1 deal"]);
    expect(discussionCounts).toEqual(["1 deal"]);
  });
});
