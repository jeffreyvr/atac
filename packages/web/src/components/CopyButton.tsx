import { Check, Copy } from "lucide-react";
import { useEffect, useState } from "react";
import { IconButton } from "./Button.tsx";

/** Copies text. The Clipboard API needs a secure context, which a server reached over plain HTTP on the LAN is not. */
export async function copyText(text: string) {
  if (navigator.clipboard && isSecureContext) return navigator.clipboard.writeText(text);
  const area = document.createElement("textarea");
  area.value = text;
  area.style.position = "fixed";
  area.style.opacity = "0";
  document.body.append(area);
  area.select();
  document.execCommand("copy");
  area.remove();
}

export function CopyButton({ text, label = "Copy", className = "" }: { text: string; label?: string; className?: string }) {
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!copied) return;
    const t = setTimeout(() => setCopied(false), 1500);
    return () => clearTimeout(t);
  }, [copied]);
  return (
    <IconButton
      type="button"
      icon={copied ? Check : Copy}
      label={copied ? "Copied" : label}
      size="sm"
      className={`size-7 text-subtle hover:text-fg ${className}`}
      onClick={() => void copyText(text).then(() => setCopied(true))}
    />
  );
}
