import * as React from "react"
import { Input as InputPrimitive } from "@base-ui/react/input"
import { cva, type VariantProps } from "class-variance-authority"
import { cn } from "@/lib/utils"

const inputVariants = cva(
  "w-full min-w-0 rounded-lg border text-[13px] text-foreground [font-family:inherit] transition-[border-color,box-shadow,background-color] outline-none file:inline-flex file:h-6 file:border-0 file:bg-transparent file:text-sm file:font-medium file:text-foreground placeholder:text-faint disabled:pointer-events-none disabled:cursor-not-allowed disabled:bg-input/50 disabled:opacity-50 read-only:cursor-default read-only:bg-paper read-only:text-muted-foreground read-only:focus-visible:border-input read-only:focus-visible:shadow-none read-only:focus-visible:outline-2 read-only:focus-visible:outline-solid read-only:focus-visible:outline-offset-2 read-only:focus-visible:outline-brand aria-invalid:border-destructive aria-invalid:ring-3 aria-invalid:ring-destructive/20 motion-reduce:transition-none",
  {
    variants: {
      variant: {
        default:
          "h-9 border-input bg-background px-3 py-1 hover:border-border-strong focus-visible:border-brand focus-visible:shadow-[var(--shadow-ring)]",
        subtle:
          "h-8 border-transparent bg-surface-recessed px-2.5 py-1 hover:bg-hover focus-visible:border-border-strong focus-visible:bg-background focus-visible:shadow-[var(--shadow-xs)]",
      },
    },
    defaultVariants: {
      variant: "default",
    },
  }
)

function Input({
  className,
  type,
  variant = "default",
  ...props
}: React.ComponentProps<"input"> & VariantProps<typeof inputVariants>) {
  return (
    <InputPrimitive
      type={type}
      data-slot="input"
      data-variant={variant}
      className={cn(inputVariants({ variant }), className)}
      {...props}
    />
  )
}

export { Input, inputVariants }
