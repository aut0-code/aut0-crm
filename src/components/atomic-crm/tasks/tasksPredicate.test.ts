import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import {
  isOverdue,
  isDueToday,
  isDueTomorrow,
  isDueThisWeek,
  isDueLater,
  getPostponedDueDate,
  groupFollowUps,
} from "./tasksPredicate";
import { startOfToday } from "date-fns/startOfToday";
import { endOfToday } from "date-fns/endOfToday";
import { endOfTomorrow } from "date-fns/endOfTomorrow";
import { endOfWeek } from "date-fns/endOfWeek";

describe("tasksPredicate", () => {
  // Fixed TUesday: 2026-02-25
  const WEDNESDAY = new Date("2026-02-24T12:00:00Z");
  let today: Date;

  beforeEach(() => {
    vi.setSystemTime(WEDNESDAY);

    today = new Date();
  });

  afterEach(() => {
    vi.useRealTimers();
  });
  it("isOverdue returns true for date in the past", () => {
    const overdue = new Date(
      today.getTime() - 24 * 60 * 60 * 1000,
    ).toISOString();
    expect(isOverdue(overdue)).toBe(true);
  });

  it("isOverdue returns false for task with due_date in the future", () => {
    const futureDate = new Date(
      today.getTime() + 24 * 60 * 60 * 1000,
    ).toISOString();
    expect(isOverdue(futureDate)).toBe(false);
  });

  it("isDueToday returns true for date before the end of the current day", () => {
    expect(isDueToday(today.toISOString())).toBe(true);
  });

  it("isDueToday returns false for due_date after the end of the current day", () => {
    const futureDate = new Date(
      today.getTime() + 24 * 60 * 60 * 1000,
    ).toISOString();
    expect(isDueToday(futureDate)).toBe(false);
  });

  it("isDueToday returns false for dueDate in the past", () => {
    const pastDate = new Date(
      today.getTime() - 24 * 60 * 60 * 1000,
    ).toISOString();
    expect(isDueToday(pastDate)).toBe(false);
  });

  it("isDueTomorrow returns true for tomorrow date", () => {
    const tomorrow = new Date(
      today.getTime() + 24 * 60 * 60 * 1000,
    ).toISOString();
    expect(isDueTomorrow(tomorrow)).toBe(true);
  });

  it("isDueTomorrow returns false for due_date after the end of tomorrow", () => {
    const afterTomorrow = new Date(
      today.getTime() + 2 * 24 * 60 * 60 * 1000,
    ).toISOString();
    expect(isDueTomorrow(afterTomorrow)).toBe(false);
  });

  it("isDueTomorrow returns false for due_date before the end of today", () => {
    const t = today.toISOString();
    expect(isDueTomorrow(t)).toBe(false);
  });

  it("isDueThisWeek returns true for 3 days from now", () => {
    const thisWeek = new Date(
      today.getTime() + 3 * 24 * 60 * 60 * 1000,
    ).toISOString();
    expect(isDueThisWeek(thisWeek)).toBe(true);
  });

  it("isDueThisWeek returns false for due_date after the end of the week", () => {
    const afterThisWeek = new Date(
      today.getTime() + 7 * 24 * 60 * 60 * 1000,
    ).toISOString();
    expect(isDueThisWeek(afterThisWeek)).toBe(false);
  });

  it("isDueThisWeek returns false for due_date before the end of tomorrow", () => {
    const tomorrow = new Date(
      today.getTime() + 24 * 60 * 60 * 1000,
    ).toISOString();
    expect(isDueThisWeek(tomorrow)).toBe(false);
  });

  it("isDueLater returns true for 7 days from now", () => {
    const later = new Date(
      today.getTime() + 7 * 24 * 60 * 60 * 1000,
    ).toISOString();
    expect(isDueLater(later)).toBe(true);
  });

  it("isDueLater returns false for due_date before the end of the week", () => {
    const thisWeek = new Date(
      today.getTime() + 2 * 24 * 60 * 60 * 1000,
    ).toISOString();
    expect(isDueLater(thisWeek)).toBe(false);
  });

  describe("boundaries", () => {
    it("should consider date equal to start of today as due today only", () => {
      const startOfTodayDate = startOfToday().toISOString();
      expect(isOverdue(startOfTodayDate)).toBe(false);
      expect(isDueToday(startOfTodayDate)).toBe(true);
      expect(isDueTomorrow(startOfTodayDate)).toBe(false);
      expect(isDueThisWeek(startOfTodayDate)).toBe(false);
      expect(isDueLater(startOfTodayDate)).toBe(false);
    });

    it("should consider date equal to start of today minus 1 ms as overdue only", () => {
      const justBeforeStartOfToday = new Date(
        startOfToday().getTime() - 1,
      ).toISOString();
      expect(isOverdue(justBeforeStartOfToday)).toBe(true);
      expect(isDueToday(justBeforeStartOfToday)).toBe(false);
      expect(isDueTomorrow(justBeforeStartOfToday)).toBe(false);
      expect(isDueThisWeek(justBeforeStartOfToday)).toBe(false);
      expect(isDueLater(justBeforeStartOfToday)).toBe(false);
    });

    it("should consider date equal to end of today as due tomorrow only", () => {
      const endOfTodayDate = endOfToday().toISOString();
      expect(isOverdue(endOfTodayDate)).toBe(false);
      expect(isDueToday(endOfTodayDate)).toBe(false);
      expect(isDueTomorrow(endOfTodayDate)).toBe(true);
      expect(isDueThisWeek(endOfTodayDate)).toBe(false);
      expect(isDueLater(endOfTodayDate)).toBe(false);
    });

    it("should consider date equal to end of today minus 1 ms as due today only", () => {
      const justBeforeEndOfToday = new Date(
        endOfToday().getTime() - 1,
      ).toISOString();
      expect(isOverdue(justBeforeEndOfToday)).toBe(false);
      expect(isDueToday(justBeforeEndOfToday)).toBe(true);
      expect(isDueTomorrow(justBeforeEndOfToday)).toBe(false);
      expect(isDueThisWeek(justBeforeEndOfToday)).toBe(false);
      expect(isDueLater(justBeforeEndOfToday)).toBe(false);
    });

    it("should consider date equal to end of tomorrow as due this week only", () => {
      const endOfTomorrowDate = endOfTomorrow().toISOString();
      expect(isOverdue(endOfTomorrowDate)).toBe(false);
      expect(isDueToday(endOfTomorrowDate)).toBe(false);
      expect(isDueTomorrow(endOfTomorrowDate)).toBe(false);
      expect(isDueThisWeek(endOfTomorrowDate)).toBe(true);
      expect(isDueLater(endOfTomorrowDate)).toBe(false);
    });

    it("should consider date equal to end of tomorrow minus 1 ms as due tomorrow only", () => {
      const justBeforeEndOfTomorrow = new Date(
        endOfTomorrow().getTime() - 1,
      ).toISOString();
      expect(isOverdue(justBeforeEndOfTomorrow)).toBe(false);
      expect(isDueToday(justBeforeEndOfTomorrow)).toBe(false);
      expect(isDueTomorrow(justBeforeEndOfTomorrow)).toBe(true);
      expect(isDueThisWeek(justBeforeEndOfTomorrow)).toBe(false);
      expect(isDueLater(justBeforeEndOfTomorrow)).toBe(false);
    });

    it("should consider date equal to end of week as due later only", () => {
      const endOfWeekDate = endOfWeek(new Date(), {
        weekStartsOn: 0,
      }).toISOString();
      expect(isOverdue(endOfWeekDate)).toBe(false);
      expect(isDueToday(endOfWeekDate)).toBe(false);
      expect(isDueTomorrow(endOfWeekDate)).toBe(false);
      expect(isDueThisWeek(endOfWeekDate)).toBe(false);
      expect(isDueLater(endOfWeekDate)).toBe(true);
    });

    it("should consider date equal to end of week minus 1 ms as due this week only", () => {
      const justBeforeEndOfWeek = new Date(
        endOfWeek(new Date(), { weekStartsOn: 0 }).getTime() - 1,
      ).toISOString();
      expect(isOverdue(justBeforeEndOfWeek)).toBe(false);
      expect(isDueToday(justBeforeEndOfWeek)).toBe(false);
      expect(isDueTomorrow(justBeforeEndOfWeek)).toBe(false);
      expect(isDueThisWeek(justBeforeEndOfWeek)).toBe(true);
      expect(isDueLater(justBeforeEndOfWeek)).toBe(false);
    });

    it("should consider date equal to two days from now as due this week only if today is before Friday", () => {
      const twoDaysFromNow = new Date(
        new Date().getTime() + 2 * 24 * 60 * 60 * 1000,
      ).toISOString();
      expect(isOverdue(twoDaysFromNow)).toBe(false);
      expect(isDueToday(twoDaysFromNow)).toBe(false);
      expect(isDueTomorrow(twoDaysFromNow)).toBe(false);
      expect(isDueThisWeek(twoDaysFromNow)).toBe(true);
      expect(isDueLater(twoDaysFromNow)).toBe(false);
    });
  });

  it.each([null, undefined])(
    "puts a follow-up whose due date is %s under Later only",
    (due_date) => {
      const task = { due_date };

      expect(groupFollowUps([task])).toEqual([{ key: "later", tasks: [task] }]);
    },
  );

  describe("on a Saturday, when the week ends today", () => {
    beforeEach(() => {
      vi.setSystemTime(new Date(2026, 11, 26, 10));
    });

    it("keeps a task due tomorrow out of this week and later", () => {
      const tomorrow = new Date(2026, 11, 27, 15, 30).toISOString();
      expect(isDueTomorrow(tomorrow)).toBe(true);
      expect(isDueThisWeek(tomorrow)).toBe(false);
      expect(isDueLater(tomorrow)).toBe(false);
    });

    it("should consider date equal to end of tomorrow as due later only", () => {
      const endOfTomorrowDate = endOfTomorrow().toISOString();
      expect(isDueTomorrow(endOfTomorrowDate)).toBe(false);
      expect(isDueThisWeek(endOfTomorrowDate)).toBe(false);
      expect(isDueLater(endOfTomorrowDate)).toBe(true);
    });
  });

  describe("getPostponedDueDate", () => {
    it("returns a full timestamp, not a date-only string", () => {
      expect(getPostponedDueDate(1)).toMatch(/T\d{2}:\d{2}:\d{2}/);
    });

    it("postponing by one day is due tomorrow (local time)", () => {
      expect(isDueTomorrow(getPostponedDueDate(1))).toBe(true);
    });

    it("keeps the local time of day on the next calendar day", () => {
      // Local-time constructors: the expectation holds in any browser timezone.
      vi.setSystemTime(new Date(2026, 2, 7, 10));

      expect(getPostponedDueDate(1)).toBe(
        new Date(2026, 2, 8, 10).toISOString(),
      );
    });

    it("postponing by one day is not overdue nor due today", () => {
      const due = getPostponedDueDate(1);
      expect(isOverdue(due)).toBe(false);
      expect(isDueToday(due)).toBe(false);
    });

    it("postponing by seven days is not due today or tomorrow", () => {
      const due = getPostponedDueDate(7);
      expect(isOverdue(due)).toBe(false);
      expect(isDueToday(due)).toBe(false);
      expect(isDueTomorrow(due)).toBe(false);
    });
  });

  describe("groupFollowUps at a week boundary", () => {
    const dueOn = (day: number, month = 11, year = 2026) => ({
      due_date: new Date(year, month, day, 10).toISOString(),
    });
    const THURSDAY = dueOn(31);
    const FRIDAY = dueOn(1, 0, 2027);
    const SATURDAY = dueOn(2, 0, 2027);
    const SUNDAY = dueOn(3, 0, 2027);
    const MONDAY = dueOn(4, 0, 2027);
    const NEXT_SATURDAY = dueOn(9, 0, 2027);
    const NEXT_SUNDAY = dueOn(10, 0, 2027);

    it.each([
      {
        now: "Wednesday",
        date: new Date(2026, 11, 30, 10, 5),
        tasks: [THURSDAY, FRIDAY, SATURDAY, SUNDAY],
        expected: [
          { key: "tomorrow", tasks: [THURSDAY] },
          { key: "this_week", tasks: [FRIDAY, SATURDAY] },
          { key: "later", tasks: [SUNDAY] },
        ],
      },
      {
        now: "Friday",
        date: new Date(2027, 0, 1, 10, 5),
        tasks: [THURSDAY, FRIDAY, SATURDAY, SUNDAY],
        expected: [
          { key: "overdue", tasks: [THURSDAY] },
          { key: "today", tasks: [FRIDAY] },
          { key: "tomorrow", tasks: [SATURDAY] },
          { key: "later", tasks: [SUNDAY] },
        ],
      },
      {
        now: "Saturday",
        date: new Date(2027, 0, 2, 10, 5),
        tasks: [SATURDAY, SUNDAY, MONDAY],
        expected: [
          { key: "today", tasks: [SATURDAY] },
          { key: "tomorrow", tasks: [SUNDAY] },
          { key: "later", tasks: [MONDAY] },
        ],
      },
      {
        now: "Sunday",
        date: new Date(2027, 0, 3, 10, 5),
        tasks: [SATURDAY, MONDAY, NEXT_SATURDAY, NEXT_SUNDAY],
        expected: [
          { key: "overdue", tasks: [SATURDAY] },
          { key: "tomorrow", tasks: [MONDAY] },
          { key: "this_week", tasks: [NEXT_SATURDAY] },
          { key: "later", tasks: [NEXT_SUNDAY] },
        ],
      },
    ])(
      "puts each follow-up in one group on a $now",
      ({ date, tasks, expected }) => {
        vi.setSystemTime(date);

        expect(groupFollowUps(tasks)).toEqual(expected);
      },
    );
  });
});
