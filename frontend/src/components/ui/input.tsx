import * as React from "react"
import { Input as InputPrimitive } from "@base-ui/react/input"
import { cn } from "@/lib/utils"

function Input({ className, type, ...props }: React.ComponentProps<"input">) {
  return (
    <InputPrimitive
      type={type}
      data-slot="input"
      className={cn(
        "h-10 w-full min-w-0 rounded-lg border border-input bg-background px-3 py-1 text-sm text-foreground [font-family:inherit] transition-[border-color,box-shadow,background-color] outline-none file:inline-flex file:h-6 file:border-0 file:bg-transparent file:text-sm file:font-medium file:text-foreground placeholder:text-faint hover:border-border-strong focus-visible:border-brand focus-visible:shadow-[var(--shadow-ring)] disabled:pointer-events-none disabled:cursor-not-allowed disabled:bg-input/50 disabled:opacity-50 read-only:cursor-default read-only:bg-paper read-only:text-muted-foreground read-only:focus-visible:border-input read-only:focus-visible:shadow-none read-only:focus-visible:outline-2 read-only:focus-visible:outline-solid read-only:focus-visible:outline-offset-2 read-only:focus-visible:outline-brand aria-invalid:border-destructive aria-invalid:ring-3 aria-invalid:ring-destructive/20 motion-reduce:transition-none",
        className
      )}
      {...props}
    />
  )
}

export { Input }
