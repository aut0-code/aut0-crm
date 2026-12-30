import { Button as ButtonPrimitive } from "@base-ui/react/button"
import { cva, type VariantProps } from "class-variance-authority"
import { cn } from "@/lib/utils"

const buttonVariants = cva(
  "group/button inline-flex shrink-0 items-center justify-center rounded-lg border border-transparent text-sm font-medium whitespace-nowrap transition-colors duration-150 select-none aria-busy:justify-start aria-busy:border-0 aria-busy:opacity-85 aria-invalid:border-destructive data-disabled:pointer-events-none not-aria-busy:data-disabled:text-muted-foreground [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg]:stroke-[1.75] [&_svg:not([class*='size-'])]:size-4",
  {
    variants: {
      variant: {
        default:
          "border-primary bg-primary text-primary-foreground hover:bg-primary/90 not-aria-busy:data-disabled:border-border not-aria-busy:data-disabled:bg-muted",
        outline:
          "border-input bg-secondary text-secondary-foreground hover:bg-panel aria-expanded:bg-panel not-aria-busy:data-disabled:border-border not-aria-busy:data-disabled:bg-muted",
        secondary:
          "border-input bg-secondary text-secondary-foreground hover:bg-panel aria-expanded:bg-panel not-aria-busy:data-disabled:border-border not-aria-busy:data-disabled:bg-muted",
        ghost:
          "text-foreground-soft hover:bg-muted hover:text-foreground aria-expanded:bg-muted aria-expanded:text-foreground",
        destructive:
          "border-chip-red-border bg-card text-destructive hover:bg-chip-red-bg not-aria-busy:data-disabled:border-border not-aria-busy:data-disabled:bg-muted",
        link: "text-link underline-offset-4 hover:underline",
      },
      size: {
        default: "h-9 gap-[7px] px-3.5",
        xs: "h-6 gap-1 rounded-md px-2 text-xs [&_svg:not([class*='size-'])]:size-3",
        sm: "h-8 gap-1.5 px-2.5",
        lg: "h-10 gap-[7px] px-3.5",
        icon: "size-9",
        "icon-xs": "size-6 rounded-md [&_svg:not([class*='size-'])]:size-3",
        "icon-sm": "size-8",
        "icon-lg": "size-10",
      },
    },
    defaultVariants: {
      variant: "default",
      size: "default",
    },
  }
)

function Button({
  className,
  variant = "default",
  size = "default",
  ...props
}: ButtonPrimitive.Props & VariantProps<typeof buttonVariants>) {
  return (
    <ButtonPrimitive
      data-slot="button"
      className={cn(buttonVariants({ variant, size, className }))}
      {...props}
    />
  )
}

export { Button, buttonVariants }
