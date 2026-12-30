import type { ComponentProps, CSSProperties, ReactNode } from "react"
import type { Meta } from "@storybook/react-vite"
import {
  Archive,
  FileText,
  LogOut,
  Plus,
  RefreshCw,
  Settings,
  Trash2,
  Upload,
  User,
  Users,
} from "lucide-react"
import { FormProvider, useForm } from "react-hook-form"
import { FormField, FormLabel } from "@/components/admin/form"
import { Button } from "@/components/ui/button"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import { Input } from "@/components/ui/input"
import { Select, SelectTrigger, SelectValue } from "@/components/ui/select"
import pack from "../../../docs/design/crm-redesign/regions.json"

const { regions } = pack.components
type Region = keyof typeof regions

const USER_MENU = "user-menu-opens-above-the-sidebar-card"
const MENU_OFFSET = 4

/**
 * A popup lands on whole pixels of its offset parent, and the menu's reference
 * does not start on one. Moving the body by the missing fraction puts it there.
 */
const BODY_TOP = regions[USER_MENU][1] % 1

const boxOf = (region: Region) => {
  const [left, top, width] = regions[region]
  return { left, top: top - BODY_TOP, width }
}

const specimen = (region: Region) => ({
  "data-region": region,
  style: { position: "absolute", ...boxOf(region) } satisfies CSSProperties,
})

const Field = ({
  region,
  label,
  children,
}: {
  region: Region
  label: string
  children: ReactNode
}) => (
  <FormField id={region} name={region} {...specimen(region)}>
    <FormLabel>{label}</FormLabel>
    {children}
  </FormField>
)

const TextField = ({
  region,
  label,
  ...props
}: { region: Region; label: string } & ComponentProps<typeof Input>) => (
  <Field region={region} label={label}>
    <Input id={region} {...props} />
  </Field>
)

const MENU_ITEMS = [
  { icon: <User />, label: "Profile" },
  { icon: <Users />, label: "Users" },
  { icon: <Settings />, label: "Settings" },
  { icon: <Upload />, label: "Import data" },
  { icon: <FileText />, label: "Changelog" },
]

const UserMenu = () => {
  const { left, top } = boxOf(USER_MENU)
  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        aria-label="Open user menu"
        className="absolute h-0"
        style={{ left, top: top - MENU_OFFSET }}
      />
      <DropdownMenuContent
        className="w-58"
        sideOffset={MENU_OFFSET}
        data-region={USER_MENU}
      >
        {MENU_ITEMS.map(({ icon, label }) => (
          <DropdownMenuItem key={label}>
            {icon}
            {label}
          </DropdownMenuItem>
        ))}
        <DropdownMenuSeparator />
        <DropdownMenuItem>
          <LogOut />
          Log out
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

const meta = {
  title: "UI/Foundation",
  beforeEach: () => {
    const isDark = matchMedia("(prefers-color-scheme: dark)").matches
    document.documentElement.classList.toggle("dark", isDark)
    return () => document.documentElement.classList.remove("dark")
  },
} satisfies Meta

export default meta

export const Controls = () => (
  <FormProvider {...useForm()}>
    <style>{`body { position: relative; top: ${BODY_TOP}px; }`}</style>
    <Button {...specimen("primary")}>
      <Plus />
      New contact
    </Button>
    <Button variant="secondary" {...specimen("secondary")}>
      <Upload />
      Import
    </Button>
    <Button variant="ghost" {...specimen("ghost")}>
      <Archive />
      Archived deals
    </Button>
    <Button variant="destructive" {...specimen("destructive")}>
      <Trash2 />
      Delete contact
    </Button>
    <Button variant="secondary" {...specimen("focus")}>
      Save note
    </Button>
    <Button disabled {...specimen("disabled")}>
      Approve
    </Button>
    <Button disabled aria-busy {...specimen("saving")}>
      <RefreshCw className="size-[15px]" />
      Saving
    </Button>
    <Field region="default" label="Practice">
      <Select>
        <SelectTrigger id="default" className="w-full">
          <SelectValue placeholder="Select a practice" />
        </SelectTrigger>
      </Select>
    </Field>
    <TextField region="focused" label="First name" defaultValue="Lena" />
    <TextField
      region="error"
      label="Signature date"
      defaultValue="Jan 14, 2027"
      aria-invalid
    />
    <UserMenu />
  </FormProvider>
)
