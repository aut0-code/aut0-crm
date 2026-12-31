import {
  CoreAdminContext,
  type DataProvider,
  useNotify,
  useUpdate,
} from "ra-core";
import { toast } from "sonner";
import { render } from "vitest-browser-react";

import { Notification } from "@/components/admin/notification";
import { ThemeProvider } from "@/components/admin/theme-provider";

import { testI18nProvider } from "../../providers/commons/i18nProvider";

const OUTFIT = '"Outfit Variable", ui-sans-serif, system-ui, sans-serif';
const MESSAGE = "Follow-up marked done";
const TYPES = ["success", "info", "warning", "error"] as const;

type Task = { id: number; text: string };

const createTaskStore = () => {
  const saved: Task[] = [{ id: 1, text: "old" }];
  const dataProvider = {
    update: async (_resource: string, { data }: { data: Partial<Task> }) => {
      const task = { ...saved.at(-1)!, ...data };
      saved.push(task);
      return { data: task };
    },
  } as unknown as DataProvider;
  return { dataProvider, readHistory: () => saved.map(({ text }) => text) };
};

const Triggers = ({
  autoHideDuration,
}: {
  autoHideDuration: number | null;
}) => {
  const notify = useNotify();
  const [update] = useUpdate<Task>();
  const save = () =>
    update(
      "tasks",
      { id: 1, data: { text: "new" }, previousData: { id: 1, text: "old" } },
      {
        mutationMode: "undoable",
        onSuccess: () =>
          notify(MESSAGE, {
            type: "success",
            undoable: true,
            autoHideDuration,
          }),
      },
    );
  return (
    <>
      <button onClick={save}>Save</button>
      {TYPES.map((type) => (
        <button
          key={type}
          onClick={() => notify(MESSAGE, { type, autoHideDuration })}
        >
          Notify {type}
        </button>
      ))}
    </>
  );
};

const renderApp = async ({
  theme = "light",
  autoHideDuration = null,
}: { theme?: "light" | "dark"; autoHideDuration?: number | null } = {}) => {
  const { dataProvider, readHistory } = createTaskStore();
  const screen = await render(
    <CoreAdminContext
      dataProvider={dataProvider}
      i18nProvider={testI18nProvider}
    >
      <ThemeProvider defaultTheme={theme}>
        <Triggers autoHideDuration={autoHideDuration} />
        <Notification />
      </ThemeProvider>
    </CoreAdminContext>,
  );
  return { screen, readHistory };
};

const resolveColor = (variable: string) => {
  const probe = document.createElement("div");
  probe.style.color = `var(${variable})`;
  document.body.append(probe);
  const { color } = getComputedStyle(probe);
  probe.remove();
  return color;
};

const countToasts = () =>
  document.querySelectorAll("[data-sonner-toast]").length;

const isLeavingBlocked = () =>
  !window.dispatchEvent(new Event("beforeunload", { cancelable: true }));

afterEach(async () => {
  toast.dismiss();
  await expect.poll(countToasts).toBe(0);
  document.documentElement.classList.remove("light", "dark");
});

describe.each(["light", "dark"] as const)("live toast, %s theme", (theme) => {
  it.each(TYPES)("shows %s in the toast part and in Outfit", async (type) => {
    const { screen } = await renderApp({ theme });

    await screen.getByRole("button", { name: `Notify ${type}` }).click();

    const message = screen.getByText(MESSAGE);
    await expect.element(message).toBeVisible();
    const live = message.element().closest("[data-sonner-toast]")!;
    const part = message.element().closest('[role="status"]')!;
    expect(live.contains(part)).toBe(true);
    for (const element of [
      live,
      message.element(),
      screen.getByRole("button", { name: "Close toast" }).element(),
    ]) {
      expect(getComputedStyle(element).fontFamily).toBe(OUTFIT);
    }
    expect(getComputedStyle(part).backgroundColor).toBe(resolveColor("--card"));
    expect(part.getBoundingClientRect().width).toBe(
      document.querySelector("[data-sonner-toaster]")!.getBoundingClientRect()
        .width,
    );
  });

  it("shows a toast raised without useNotify in Outfit", async () => {
    const { screen } = await renderApp({ theme });

    toast("Direct toast", { duration: Infinity });

    const message = screen.getByText("Direct toast");
    await expect.element(message).toBeVisible();
    expect(getComputedStyle(message.element()).fontFamily).toBe(OUTFIT);
  });
});

describe("undoable live toast", () => {
  it("keeps the old value after undo", async () => {
    const { screen, readHistory } = await renderApp();
    await screen.getByRole("button", { name: "Save" }).click();

    await screen.getByRole("button", { name: "Undo" }).click();

    await expect.poll(countToasts).toBe(0);
    expect(readHistory()).toEqual(["old"]);
    expect(isLeavingBlocked()).toBe(false);
  });

  it("saves the new value once when closed", async () => {
    const { screen, readHistory } = await renderApp();
    await screen.getByRole("button", { name: "Save" }).click();
    await expect.element(screen.getByText(MESSAGE)).toBeVisible();
    expect(readHistory()).toEqual(["old"]);
    expect(isLeavingBlocked()).toBe(true);

    await screen.getByRole("button", { name: "Close toast" }).click();

    await expect.poll(countToasts).toBe(0);
    expect(readHistory()).toEqual(["old", "new"]);
    expect(isLeavingBlocked()).toBe(false);
  });

  it("saves the new value once when it closes by itself", async () => {
    const { screen, readHistory } = await renderApp({ autoHideDuration: 300 });

    await screen.getByRole("button", { name: "Save" }).click();

    await expect.poll(readHistory).toEqual(["old", "new"]);
    await expect.poll(countToasts).toBe(0);
    expect(readHistory()).toEqual(["old", "new"]);
  });
});
