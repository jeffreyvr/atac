import { Upload, type LucideIcon } from "lucide-react";
import { useRef, useState, type DragEvent, type ReactNode } from "react";

export function DropOverlay({ show, icon: Icon = Upload, children }: { show: boolean; icon?: LucideIcon; children: string }) {
  if (!show) return null;
  return (
    <div className="pointer-events-none absolute inset-2 z-10 flex items-center justify-center rounded-xl border border-dashed border-border-strong bg-bg/80 backdrop-blur-[2px]">
      <div className="flex items-center gap-2 rounded-full border border-border bg-elevated px-3.5 py-2 text-sm text-muted shadow-sm">
        <Icon className="size-4" strokeWidth={2} />
        {children}
      </div>
    </div>
  );
}

const hasFiles = (e: DragEvent) => e.dataTransfer.types.includes("Files");

export function FileDrop({ onFiles, disabled, label, className, children }: { onFiles(files: File[]): void; disabled?: boolean; label: string; className?: string; children: ReactNode }) {
  const [dragging, setDragging] = useState(false);
  // dragenter and dragleave fire for every child crossed; counting them is reliable where relatedTarget is null (Safari).
  const depth = useRef(0);
  const end = () => {
    depth.current = 0;
    setDragging(false);
  };
  return (
    <div
      className={`relative ${className ?? ""}`}
      onDragEnter={(e) => {
        if (disabled || !hasFiles(e)) return;
        depth.current++;
        setDragging(true);
      }}
      onDragOver={(e) => {
        if (disabled || !hasFiles(e)) return;
        e.preventDefault();
        e.dataTransfer.dropEffect = "copy";
      }}
      onDragLeave={(e) => {
        if (disabled || !hasFiles(e)) return;
        if (--depth.current <= 0) end();
      }}
      onDrop={(e) => {
        end();
        if (disabled || !hasFiles(e)) return;
        e.preventDefault();
        onFiles([...e.dataTransfer.files]);
      }}
    >
      {children}
      <DropOverlay show={dragging}>{label}</DropOverlay>
    </div>
  );
}
