import * as React from "react"
import { useId } from "react"
import { cn } from "@/lib/utils"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { Textarea } from "@/components/ui/textarea"

export interface FormFieldControlProps {
  id: string
  required?: boolean
  "aria-required"?: "true"
  "aria-invalid"?: "true"
  "aria-describedby"?: string
}

type FormFieldBaseProps = {
  id?: string
  label: React.ReactNode
  labelAside?: React.ReactNode
  required?: boolean
  help?: React.ReactNode
  error?: string | null
  className?: string
  labelRowClassName?: string
  labelClassName?: string
  helpClassName?: string
  errorClassName?: string
  controlClassName?: string
  describedBy?: string
}

type FormFieldInputProps = FormFieldBaseProps & {
  multiline?: false
  children?: never
} & Omit<React.ComponentProps<typeof Input>, keyof FormFieldBaseProps>

type FormFieldTextareaProps = FormFieldBaseProps & {
  multiline: true
  children?: never
} & Omit<React.ComponentProps<typeof Textarea>, keyof FormFieldBaseProps>

type FormFieldCustomProps = FormFieldBaseProps & {
  multiline?: never
  children: (controlProps: FormFieldControlProps) => React.ReactNode
}

export type FormFieldProps =
  | FormFieldInputProps
  | FormFieldTextareaProps
  | FormFieldCustomProps

function FormField(props: FormFieldProps) {
  const {
    id,
    label,
    labelAside,
    required,
    help,
    error,
    className,
    labelRowClassName,
    labelClassName,
    helpClassName,
    errorClassName,
    controlClassName,
    describedBy,
    ...rest
  } = props

  const generatedId = useId()
  const fieldId = id ?? generatedId
  const helpId = help ? `${fieldId}-help` : undefined
  const errorId = error ? `${fieldId}-error` : undefined
  const ariaDescribedBy =
    [describedBy, errorId, helpId].filter(Boolean).join(" ") || undefined

  const controlProps: FormFieldControlProps = {
    id: fieldId,
    required: required || undefined,
    "aria-required": required ? "true" : undefined,
    "aria-invalid": error ? "true" : undefined,
    "aria-describedby": ariaDescribedBy,
  }

  const renderControl = () => {
    if (typeof props.children === "function") {
      return props.children(controlProps)
    }
    if (props.multiline) {
      const textareaProps = {
        ...(rest as Omit<FormFieldTextareaProps, keyof FormFieldBaseProps>),
      }
      delete (textareaProps as { multiline?: boolean }).multiline
      return (
        <Textarea
          {...textareaProps}
          {...controlProps}
          className={controlClassName}
        />
      )
    }
    const inputProps = {
      ...(rest as Omit<FormFieldInputProps, keyof FormFieldBaseProps>),
    }
    delete (inputProps as { multiline?: boolean }).multiline
    return (
      <Input
        {...inputProps}
        {...controlProps}
        className={controlClassName}
      />
    )
  }

  return (
    <div
      data-slot="form-field"
      className={cn("m-0 flex min-w-0 flex-col gap-2 border-0 p-0", className)}
    >
      <div
        data-slot="form-field-header"
        className={cn(
          "flex w-full flex-wrap items-center gap-x-2 gap-y-1 p-0 text-[0.85rem] font-semibold text-foreground",
          labelRowClassName
        )}
      >
        <Label
          htmlFor={fieldId}
          className={cn(
            "cursor-pointer gap-0 text-[0.85rem] leading-normal font-semibold whitespace-nowrap text-foreground",
            labelClassName
          )}
        >
          <span>
            {label}
            {required && (
              <span className="ml-[3px] text-brand" aria-hidden="true">
                *
              </span>
            )}
          </span>
        </Label>
        {labelAside}
      </div>
      {renderControl()}
      {error && (
        <p
          id={errorId}
          data-slot="form-field-error"
          className={cn(
            "m-0 text-[0.78rem] leading-relaxed text-destructive",
            errorClassName
          )}
        >
          {error}
        </p>
      )}
      {help && (
        <p
          id={helpId}
          data-slot="form-field-help"
          className={cn(
            "m-0 text-[0.78rem] leading-relaxed text-muted-foreground",
            helpClassName
          )}
        >
          {help}
        </p>
      )}
    </div>
  )
}

export { FormField }
