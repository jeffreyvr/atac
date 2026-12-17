import { ChevronDown, Eye, EyeOff, type LucideIcon } from "lucide-react";
import { forwardRef, useState, type InputHTMLAttributes, type ReactNode, type SelectHTMLAttributes, type TextareaHTMLAttributes } from "react";

const field =
  "w-full rounded-md border border-border bg-elevated px-3 text-base text-fg shadow-xs outline-none transition-[color,box-shadow] placeholder:text-subtle focus:border-border-strong focus:ring-[3px] focus:ring-accent/20 disabled:opacity-50 sm:text-sm";

export const Input = forwardRef<HTMLInputElement, InputHTMLAttributes<HTMLInputElement>>(function Input({ className = "", ...props }, ref) {
  return <input ref={ref} {...props} className={`${field} h-9 ${className}`} />;
});

/** A password-style field for secrets. Its attributes ask browsers and password managers not to autofill it, though some still offer to save the value. */
export const SecretInput = forwardRef<HTMLInputElement, Omit<InputHTMLAttributes<HTMLInputElement>, "type">>(function SecretInput({ className = "", ...props }, ref) {
  const [shown, setShown] = useState(false);
  return (
    <div className={`relative ${className}`}>
      <input
        ref={ref}
        {...props}
        type={shown ? "text" : "password"}
        autoComplete="new-password"
        autoCapitalize="off"
        autoCorrect="off"
        spellCheck={false}
        data-1p-ignore=""
        data-lpignore="true"
        className={`${field} h-9 pr-9`}
      />
      <button
        type="button"
        onClick={() => setShown((s) => !s)}
        aria-label={shown ? "Hide value" : "Show value"}
        title={shown ? "Hide value" : "Show value"}
        className="absolute inset-y-0 right-0 flex w-9 items-center justify-center rounded-r-md text-subtle transition-colors hover:text-fg"
      >
        {shown ? <EyeOff className="size-4" /> : <Eye className="size-4" />}
      </button>
    </div>
  );
});

export const Textarea = forwardRef<HTMLTextAreaElement, TextareaHTMLAttributes<HTMLTextAreaElement> & { bare?: boolean }>(function Textarea(
  { bare, className = "", ...props },
  ref,
) {
  const base = bare
    ? "w-full resize-none bg-transparent text-base text-fg outline-none placeholder:text-subtle disabled:opacity-50 sm:text-sm"
    : `${field} resize-none py-2.5`;
  return <textarea ref={ref} {...props} className={`${base} ${className}`} />;
});

export type SelectOption = { value: string; label: string };

export function Select({
  options,
  icon: Icon,
  leading,
  className = "",
  ...props
}: Omit<SelectHTMLAttributes<HTMLSelectElement>, "children"> & { options: SelectOption[]; icon?: LucideIcon; leading?: ReactNode }) {
  const hasLeading = !!(Icon || leading);
  const padding = `pr-7 ${hasLeading ? (leading ? "pl-8" : "pl-7") : "pl-3"}`;
  const chosen = options.find((o) => o.value === String(props.value ?? props.defaultValue ?? ""))?.label ?? options[0]?.label;
  return (
    <label className={`relative inline-flex h-8 min-w-0 items-center rounded-md text-[13px] font-medium text-muted transition-colors hover:bg-hover hover:text-fg ${className}`}>
      {(leading || Icon) && (
        <span className="pointer-events-none absolute left-2.5 flex">{leading ?? (Icon && <Icon className="size-3.5" />)}</span>
      )}
      <span aria-hidden className={`invisible truncate whitespace-pre ${padding}`}>
        {chosen}
      </span>
      <select {...props} className={`absolute inset-0 h-full w-full min-w-0 cursor-pointer appearance-none truncate bg-transparent outline-none ${padding}`}>
        {options.map((o) => (
          <option key={o.value} value={o.value}>
            {o.label}
          </option>
        ))}
      </select>
      <ChevronDown className="pointer-events-none absolute right-2.5 size-3.5" />
    </label>
  );
}
