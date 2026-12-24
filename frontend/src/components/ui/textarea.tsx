import * as React from "react"
import { cn } from "@/lib/utils"

function Textarea({ className, ...props }: React.ComponentProps<"textarea">) {
  return (
    <textarea
      data-slot="textarea"
      className={cn(
        "flex field-sizing-content min-h-16 w-full rounded-lg border border-input bg-background px-3 py-2 text-[13px] text-foreground transition-[border-color,box-shadow,background-color] outline-none placeholder:text-faint hover:border-border-strong focus-visible:border-brand focus-visible:shadow-[var(--shadow-ring)] disabled:cursor-not-allowed disabled:bg-input/50 disabled:opacity-50 aria-invalid:border-destructive aria-invalid:ring-3 aria-invalid:ring-destructive/20 motion-reduce:transition-none",
        className
      )}
      {...props}
    />
  )
}

export { Textarea }
