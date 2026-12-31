import { ResourceContextProvider } from "ra-core";
import { render } from "vitest-browser-react";
import { page, userEvent } from "vitest/browser";

import {
  StoryWrapper,
  buildCompany,
  buildDeal,
  createCrmDb,
} from "@/test/StoryWrapper";

import { Layout } from "../layout/Layout";
import { createDataProvider } from "../providers/fakerest";
import type { Deal } from "../types";
import DealList from "./DealList";

const STAGES = ["initial", "in-discussion", "won", "lost"];

const nextFrame = () =>
  new Promise((resolve) => requestAnimationFrame(resolve));

// A resize cancels a keyboard drag, and on a busy machine its event arrives after
// the viewport call resolves. A frame runs its resize event before its callbacks.
const resizeWindow = async (width: number, height: number) => {
  await page.viewport(width, height);
  await nextFrame();
  await nextFrame();
};

const renderBoard = async (deals: Deal[]) => {
  await resizeWindow(1440, 920);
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

describe("moving a deal with the keyboard on a wrapped board", () => {
  const renderWrappedBoard = async (
    { width, height }: { width: number; height: number },
    deals: Deal[],
  ) => {
    await resizeWindow(width, height);
    const dataProvider = createDataProvider({
      db: createCrmDb({ companies: [buildCompany()], deals }),
      latency: 0,
      silent: true,
    });
    const screen = await render(
      <StoryWrapper
        dataProvider={dataProvider}
        initialEntries={["/deals"]}
        layout={Layout}
      >
        {null}
      </StoryWrapper>,
    );
    await expect
      .poll(() => document.querySelectorAll("[data-rfd-draggable-id]").length)
      .toBe(deals.length);
    await expect.element(screen.getByRole("navigation").first()).toBeVisible();
    expect(readColumnTops().size).toBeGreaterThan(1);
    return {
      screen,
      readStage: async (id: number) =>
        (await dataProvider.getOne<Deal>("deals", { id })).data.stage,
    };
  };

  const readColumnTops = () =>
    new Set(
      STAGES.map((stage) =>
        Math.round(
          getColumn(stage).getBoundingClientRect().top + window.scrollY,
        ),
      ),
    );

  const isInView = (element: HTMLElement) => {
    const { top, bottom } = element.getBoundingClientRect();
    const { outlineStyle, outlineOffset, outlineWidth } =
      getComputedStyle(element);
    const focusRing =
      outlineStyle === "none"
        ? 0
        : parseFloat(outlineOffset) + parseFloat(outlineWidth);
    return top - focusRing >= 0 && bottom + focusRing <= window.innerHeight;
  };

  afterEach(async () => {
    await userEvent.keyboard("{Escape}");
  });

  it.each([
    { width: 768, height: 1024 },
    { width: 960, height: 800 },
    { width: 1024, height: 768 },
  ])(
    "saves a move to In discussion and wraps again at $width by $height",
    async (size) => {
      const { readStage } = await renderWrappedBoard(size, [
        buildDeal({ id: 1, stage: "initial" }),
        buildDeal({ id: 2, stage: "in-discussion" }),
      ]);
      const restingTops = readColumnTops();

      await lift(1);
      await userEvent.keyboard("{ArrowRight}[Space]");

      await expect.poll(() => readStage(1)).toBe("in-discussion");
      await expect.poll(readColumnTops).toEqual(restingTops);
      await expect.poll(() => document.activeElement).toBe(getCard(1));
      await expect.poll(() => isInView(getCard(1))).toBe(true);
    },
  );

  it.each([
    {
      name: "Won",
      width: 960,
      height: 800,
      keys: "{ArrowRight}",
      why: /use Mark won with a signature date/,
    },
    {
      name: "Lost",
      width: 960,
      height: 800,
      keys: "{ArrowRight}{ArrowRight}",
      why: /Mark lost with a reason/,
    },
    {
      name: "Won",
      width: 768,
      height: 1024,
      keys: "{ArrowRight}",
      why: /use Mark won with a signature date/,
    },
  ])(
    "says why a discussed deal cannot be dropped on $name at $width by $height",
    async ({ width, height, keys, why }) => {
      const { screen, readStage } = await renderWrappedBoard(
        { width, height },
        [buildDeal({ id: 1, stage: "in-discussion" })],
      );

      await lift(1);
      await userEvent.keyboard(`${keys}[Space]`);

      await expect.element(screen.getByText(why).first()).toBeVisible();
      expect(await readStage(1)).toBe("in-discussion");
      await expect.poll(() => isInView(getCard(1))).toBe(true);
    },
  );

  it.each([
    { cut: "in the middle of the card", offset: -70 },
    { cut: "just above the card's lower edge", offset: -1 },
    { cut: "on the card's lower edge", offset: 0 },
    { cut: "through the focus ring", offset: 2 },
  ])(
    "shows the whole card and its focus ring after a drag when the window ends $cut",
    async ({ offset }) => {
      const deals = [buildDeal({ id: 1, stage: "in-discussion" })];
      const { screen } = await renderWrappedBoard(
        { width: 768, height: 1024 },
        deals,
      );
      const { bottom } = getCard(1).getBoundingClientRect();
      const height = Math.ceil(bottom + window.scrollY) + offset;
      await screen.unmount();
      await renderWrappedBoard({ width: 768, height }, deals);

      await lift(1);
      await expect.poll(() => readColumnTops().size).toBe(1);
      await userEvent.keyboard("{Escape}");

      await expect.poll(() => readColumnTops().size).toBe(STAGES.length);
      await expect.poll(() => isInView(getCard(1))).toBe(true);
    },
  );

  it("reaches a stage whose cards were above the lifted card's row", async () => {
    const name = "Harborview reimbursement agreement";
    const { screen } = await renderWrappedBoard({ width: 768, height: 1024 }, [
      ...[1, 2, 3, 4, 5].map((id) =>
        buildDeal({ id, name, stage: "initial", index: id }),
      ),
      buildDeal({ id: 6, name, stage: "in-discussion", index: 0 }),
      buildDeal({ id: 7, name, stage: "in-discussion", index: 1 }),
      buildDeal({ id: 8, name, stage: "won" }),
    ]);

    await lift(7);
    await userEvent.keyboard("{ArrowRight}[Space]");

    await expect
      .element(screen.getByText(/use Mark won with a signature date/).first())
      .toBeVisible();
  });

  const buildLongNamedDeals = (count: number) =>
    Array.from({ length: count }, (_, index) =>
      buildDeal({
        id: index + 1,
        name: `Harborview reimbursement agreement ${index + 1}`,
        stage: "initial",
        index,
      }),
    );
  const caseyDeal = buildDeal({
    id: 100,
    name: "Casey agreement",
    stage: "in-discussion",
  });

  it.each([
    { count: 3, width: 768, height: 1024, target: "one deal" },
    { count: 3, width: 768, height: 960, target: "one deal" },
    { count: 4, width: 768, height: 1024, target: "one deal" },
    { count: 12, width: 768, height: 1024, target: "one deal" },
    { count: 12, width: 960, height: 800, target: "one deal" },
    { count: 12, width: 768, height: 1024, target: "no deal" },
  ])(
    "saves a move of the last of $count cards to a stage with $target at $width by $height",
    async ({ count, width, height, target }) => {
      const { readStage } = await renderWrappedBoard({ width, height }, [
        ...buildLongNamedDeals(count),
        ...(target === "one deal" ? [caseyDeal] : []),
      ]);

      await lift(count);
      await userEvent.keyboard("{ArrowRight}[Space]");

      await expect.poll(() => readStage(count)).toBe("in-discussion");
      await expect.poll(() => readColumnTops().size).toBeGreaterThan(1);
      await expect.poll(() => isInView(getCard(count))).toBe(true);
    },
  );

  it("saves a move to another stage after the card went down a long column", async () => {
    const { readStage } = await renderWrappedBoard(
      { width: 768, height: 1024 },
      [...buildLongNamedDeals(12), caseyDeal],
    );

    await lift(1);
    await userEvent.keyboard(`${"{ArrowDown}".repeat(11)}{ArrowRight}[Space]`);

    await expect.poll(() => readStage(1)).toBe("in-discussion");
  });

  it("puts a lower card beside its row in a long column, even when Won is empty", async () => {
    const { readStage } = await renderWrappedBoard(
      { width: 768, height: 1024 },
      [
        ...buildLongNamedDeals(8),
        ...buildLongNamedDeals(8).map((deal) => ({
          ...deal,
          id: Number(deal.id) + 100,
          stage: "in-discussion",
        })),
      ],
    );

    await lift(8);
    await userEvent.keyboard("{ArrowRight}[Space]");

    await expect.poll(() => readStage(8)).toBe("in-discussion");
    const order = [
      ...getColumn("in-discussion").querySelectorAll("[data-rfd-draggable-id]"),
    ].map((card) => card.getAttribute("data-rfd-draggable-id"));
    expect(order.slice(-2)).toContain("8");
  });

  it("changes nothing when a lower card goes to another stage and back", async () => {
    const { screen, readStage } = await renderWrappedBoard(
      { width: 768, height: 1024 },
      [...buildLongNamedDeals(12), caseyDeal],
    );

    await lift(12);
    await userEvent.keyboard("{ArrowRight}{ArrowRight}{ArrowLeft}{ArrowLeft}");
    await userEvent.keyboard("[Space]");

    await expect.poll(() => readColumnTops().size).toBeGreaterThan(1);
    expect(await readStage(12)).toBe("initial");
    await expect
      .element(screen.getByText(/Deal not moved/))
      .not.toBeInTheDocument();
  });

  it("drops nothing when Escape follows a sideways move of a lower card", async () => {
    const { readStage } = await renderWrappedBoard(
      { width: 768, height: 1024 },
      [...buildLongNamedDeals(4), caseyDeal],
    );

    await lift(4);
    await userEvent.keyboard("{ArrowRight}{Escape}");

    await expect.poll(() => readColumnTops().size).toBeGreaterThan(1);
    await expect.poll(() => isInView(getCard(4))).toBe(true);
    expect(await readStage(4)).toBe("initial");
    expect(getColumn("initial").contains(getCard(4))).toBe(true);
  });

  it("leaves the board without an error while a drop still waits", async () => {
    const { screen, readStage } = await renderWrappedBoard(
      { width: 768, height: 1024 },
      [...buildLongNamedDeals(4), caseyDeal],
    );
    const pressNow = (keyCode: number) =>
      getCard(4).dispatchEvent(
        new KeyboardEvent("keydown", {
          keyCode,
          bubbles: true,
          cancelable: true,
        }),
      );

    await lift(4);
    pressNow(39); // right arrow
    pressNow(32); // space

    await expect(screen.unmount()).resolves.not.toThrow();
    await nextFrame();
    await nextFrame();
    expect(await readStage(4)).toBe("initial");
  });

  it("does not scroll a board that already fits in one row", async () => {
    await renderBoard(
      Array.from({ length: 12 }, (_, id) =>
        buildDeal({ id, stage: "initial", index: id }),
      ),
    );
    getCard(9).focus();
    getCard(9).scrollIntoView({ block: "center" });
    await nextFrame();
    const restingScroll = window.scrollY;

    await userEvent.keyboard("[Space]");
    await nextFrame();

    expect(restingScroll).toBeGreaterThan(0);
    expect(window.scrollY).toBe(restingScroll);
  });

  it("keeps the lifted card in place in its column and in view, and never scrolls sideways", async () => {
    await renderWrappedBoard({ width: 768, height: 1024 }, [
      buildDeal({ id: 1, stage: "in-discussion" }),
    ]);

    await lift(1);
    await nextFrame();

    const column = getColumn("in-discussion").getBoundingClientRect();
    const card = getCard(1).getBoundingClientRect();
    expect(card.left).toBeGreaterThanOrEqual(column.left);
    expect(card.right).toBeLessThanOrEqual(column.right);
    expect(isInView(getCard(1))).toBe(true);
    expect(readColumnTops().size).toBe(1);
    expect(document.documentElement.scrollWidth).toBe(window.innerWidth);

    await userEvent.keyboard("{ArrowRight}");
    await expect
      .poll(() =>
        Math.abs(
          getCard(1).getBoundingClientRect().left -
            getColumn("won").getBoundingClientRect().left -
            (card.left - column.left),
        ),
      )
      .toBeLessThan(1);

    await userEvent.keyboard("{Escape}");
    await expect.poll(() => readColumnTops().size).toBe(4);
    await expect.poll(() => isInView(getCard(1))).toBe(true);
    expect(document.activeElement).toBe(getCard(1));
  });
});
