import type { ButtonHTMLAttributes, ComponentType } from "react";

export type Icon = ComponentType<{ className?: string; strokeWidth?: number }>;

export type ButtonVariant = "primary" | "secondary" | "outline" | "ghost" | "bare" | "danger";
export type ButtonSize = "sm" | "md";

const variants: Record<ButtonVariant, string> = {
  primary: "bg-accent text-accent-fg shadow-xs hover:opacity-90",
  secondary: "bg-hover text-fg hover:bg-border-strong",
  outline: "border border-border bg-elevated text-fg shadow-xs hover:bg-hover",
  ghost: "text-muted hover:bg-hover hover:text-fg",
  bare: "text-muted hover:text-fg",
  danger: "text-danger hover:bg-danger/10",
};

const sizes: Record<ButtonSize, string> = {
  sm: "h-8 gap-1.5 px-3 text-[13px]",
  md: "h-9 gap-2 px-4 text-sm",
};

export type ButtonProps = ButtonHTMLAttributes<HTMLButtonElement> & {
  variant?: ButtonVariant;
  size?: ButtonSize;
  icon?: Icon;
};

export function Button({ variant = "secondary", size = "md", icon: Icon, className = "", children, ...props }: ButtonProps) {
  return (
    <button
      {...props}
      className={`inline-flex shrink-0 items-center justify-center rounded-md font-medium whitespace-nowrap transition-[color,background-color,box-shadow] outline-none focus-visible:border-border-strong focus-visible:ring-[3px] focus-visible:ring-accent/25 disabled:pointer-events-none disabled:opacity-40 ${variants[variant]} ${sizes[size]} ${className}`}
    >
      {Icon && <Icon className={size === "sm" ? "size-3.5" : "size-4"} strokeWidth={2} />}
      {children}
    </button>
  );
}

export function IconButton({
  icon: Icon,
  label,
  variant = "ghost",
  size = "md",
  className = "",
  ...props
}: Omit<ButtonProps, "children" | "icon"> & { icon: Icon; label: string }) {
  return (
    <button
      {...props}
      aria-label={label}
      title={label}
      className={`inline-flex shrink-0 items-center justify-center rounded-md transition-[color,background-color,box-shadow] outline-none focus-visible:border-border-strong focus-visible:ring-[3px] focus-visible:ring-accent/25 disabled:pointer-events-none disabled:opacity-40 ${variants[variant]} ${variant === "bare" ? "" : size === "sm" ? "size-8" : "size-9"} ${className}`}
    >
      <Icon className={size === "sm" ? "size-4" : "size-[18px]"} strokeWidth={2} />
    </button>
  );
}
