import { FormProvider, useForm } from "react-hook-form"
import { Plus } from "lucide-react"
import { SaveContextProvider } from "ra-core"
import { page, userEvent } from "vitest/browser"
import { render } from "vitest-browser-react"
import { SaveButton } from "@/components/admin/form"
import tokensCss from "../../../docs/design/crm-redesign/tokens.css?raw"
import { Badge } from "./badge"
import { Button } from "./button"
import { Checkbox } from "./checkbox"
import { Dialog, DialogContent, DialogTitle } from "./dialog"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "./dropdown-menu"
import { Input } from "./input"
import { Select, SelectTrigger, SelectValue } from "./select"
import { Sheet, SheetContent, SheetTitle } from "./sheet"
import { Textarea } from "./textarea"

const THEMES = ["light", "dark"] as const
type Theme = (typeof THEMES)[number]

const readBlock = (selector: string) => {
  const body = tokensCss.split(`${selector} {`)[1].split("}")[0]
  return Object.fromEntries(
    [...body.matchAll(/--([\w-]+):\s*([^;]+);/g)].map(([, name, value]) => [
      name,
      value,
    ])
  )
}

const lightTokens = readBlock(":root")
const TOKENS: Record<Theme, Record<string, string>> = {
  light: lightTokens,
  dark: { ...lightTokens, ...readBlock(".dark") },
}

const cssPropertyOf = (token: string) => {
  if (token.endsWith("-gradient")) return "background-image"
  if (token.startsWith("shadow-")) return "box-shadow"
  return token === "radius" ? "border-radius" : "background-color"
}

const resolve = (property: string, value: string) => {
  const probe = document.createElement("div")
  probe.style.setProperty(property, value)
  document.body.append(probe)
  const resolved = getComputedStyle(probe).getPropertyValue(property)
  probe.remove()
  return resolved
}

const setTheme = (theme: Theme) => {
  document.documentElement.classList.toggle("dark", theme === "dark")
}

const styleOf = (element: Element) => {
  const style = getComputedStyle(element)
  return {
    height: style.height,
    radius: style.borderTopLeftRadius,
    background: style.backgroundColor,
    border: style.borderTopColor,
    text: style.color,
  }
}

const PendingSaveForm = () => {
  const form = useForm()
  return (
    <SaveContextProvider value={{ save: () => new Promise(() => {}) }}>
      <FormProvider {...form}>
        <SaveButton type="button" label="Save" />
      </FormProvider>
    </SaveContextProvider>
  )
}

describe.each(THEMES)("%s theme", (theme) => {
  const color = (token: string) =>
    resolve("background-color", TOKENS[theme][token])
  const TRANSPARENT = "rgba(0, 0, 0, 0)"

  beforeEach(async () => {
    await page.viewport(1280, 800)
    // A click in an earlier test leaves the pointer where the next button renders, which draws it hovered.
    await userEvent.unhover(document.body)
    setTheme(theme)
  })

  afterEach(() => setTheme("light"))

  it("resolves every approved token to its approved value", () => {
    const wrong = Object.entries(TOKENS[theme]).filter(([token, value]) => {
      const property = cssPropertyOf(token)
      return resolve(property, `var(--${token})`) !== resolve(property, value)
    })

    expect(wrong).toEqual([])
  })

  it.each([
    ["default", "primary", "primary", "primary-foreground"],
    ["secondary", "secondary", "input", "secondary-foreground"],
    ["outline", "secondary", "input", "secondary-foreground"],
    ["ghost", null, null, "foreground-soft"],
    ["destructive", "card", "chip-red-border", "destructive"],
  ] as const)(
    "draws the %s button from the tokens",
    async (variant, background, border, text) => {
      const screen = await render(<Button variant={variant}>Save note</Button>)

      expect(styleOf(screen.getByRole("button").element())).toEqual({
        height: "36px",
        radius: "8px",
        background: background ? color(background) : TRANSPARENT,
        border: border ? color(border) : TRANSPARENT,
        text: color(text),
      })
    }
  )

  it("draws a disabled button on muted at full opacity", async () => {
    const screen = await render(<Button disabled>Approve</Button>)
    const button = screen.getByRole("button").element()

    expect(styleOf(button)).toMatchObject({
      background: color("muted"),
      border: color("border"),
      text: color("muted-foreground"),
    })
    expect(getComputedStyle(button).opacity).toBe("1")
  })

  it("keeps the save button's width and shows a spinner while saving", async () => {
    const screen = await render(<PendingSaveForm />)
    const save = screen.getByRole("button", { name: "Save" })
    await expect.element(save).toBeVisible()
    const idleWidth = save.element().getBoundingClientRect().width

    await save.click()

    await expect.element(save).toHaveAttribute("aria-busy", "true")
    expect(save.element().getBoundingClientRect().width).toBeCloseTo(idleWidth)
    expect(save.element().querySelector(".lucide-refresh-cw")).not.toBeNull()
    await expect
      .poll(() => styleOf(save.element()))
      .toMatchObject({
        background: color("primary"),
        text: color("primary-foreground"),
      })
  })

  it("draws form fields from the tokens, taller on phones", async () => {
    const screen = await render(
      <>
        <Input aria-label="Name" placeholder="Name" />
        <Input aria-label="Date" aria-invalid />
        <Textarea aria-label="Note" />
        <Select>
          <SelectTrigger aria-label="Practice">
            <SelectValue placeholder="Select a practice" />
          </SelectTrigger>
        </Select>
      </>
    )
    const input = screen.getByLabelText("Name").element()
    const select = screen.getByLabelText("Practice").element()
    const field = {
      radius: "8px",
      background: color("card"),
      border: color("input"),
    }

    expect(styleOf(input)).toMatchObject({ ...field, height: "40px" })
    expect(styleOf(select)).toMatchObject({
      ...field,
      height: "40px",
      text: color("muted-foreground"),
    })
    expect(styleOf(screen.getByLabelText("Note").element())).toMatchObject(
      field
    )
    expect(styleOf(screen.getByLabelText("Date").element()).border).toBe(
      color("destructive")
    )
    const placeholder = getComputedStyle(input, "::placeholder")
    expect(placeholder.color).toBe(color("muted-foreground"))
    expect(placeholder.opacity).toBe("1")

    await page.viewport(390, 844)

    expect(styleOf(input).height).toBe("44px")
    expect(styleOf(select).height).toBe("44px")
  })

  it("draws checkboxes and badges from the tokens", async () => {
    const screen = await render(
      <>
        <Checkbox aria-label="Done" checked />
        <Badge>Contacted</Badge>
        <Badge variant="secondary">Paused</Badge>
        <Badge variant="destructive">Lost</Badge>
      </>
    )

    expect(styleOf(screen.getByRole("checkbox").element())).toMatchObject({
      height: "17px",
      radius: "4px",
      background: color("brand"),
      border: color("brand"),
    })
    for (const [label, chip] of [
      ["Contacted", "blue"],
      ["Paused", "grey"],
      ["Lost", "red"],
    ]) {
      expect(styleOf(screen.getByText(label).element())).toMatchObject({
        height: "24px",
        background: color(`chip-${chip}-bg`),
        border: color(`chip-${chip}-border`),
        text: color(`chip-${chip}-fg`),
      })
    }
  })

  it("draws menus, dialogs and sheets from the tokens", async () => {
    const menu = await render(
      <DropdownMenu open>
        <DropdownMenuTrigger>Open</DropdownMenuTrigger>
        <DropdownMenuContent>
          <DropdownMenuItem>
            <Plus />
            Profile
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
    )
    const content = menu.getByRole("menu").element()
    expect(styleOf(content)).toMatchObject({
      radius: "10px",
      background: color("popover"),
      border: color("border"),
    })
    expect(getComputedStyle(content).boxShadow).toContain(
      resolve("box-shadow", "var(--shadow-resting)")
    )
    const item = menu.getByRole("menuitem").element()
    expect(styleOf(item)).toMatchObject({ height: "38px", radius: "6px" })
    expect(getComputedStyle(item.querySelector("svg")!).color).toBe(
      color("muted-foreground")
    )
    await menu.unmount()

    const dialog = await render(
      <Dialog open>
        <DialogContent>
          <DialogTitle>Mark won</DialogTitle>
        </DialogContent>
      </Dialog>
    )
    expect(styleOf(dialog.getByRole("dialog").element())).toMatchObject({
      radius: "14px",
      background: color("card"),
      border: color("border"),
    })
    await dialog.unmount()

    const sheet = await render(
      <Sheet open>
        <SheetContent side="bottom">
          <SheetTitle>Filters</SheetTitle>
        </SheetContent>
      </Sheet>
    )
    expect(styleOf(sheet.getByRole("dialog").element())).toMatchObject({
      radius: "14px",
      background: color("card"),
      border: color("border"),
    })
  })
})
