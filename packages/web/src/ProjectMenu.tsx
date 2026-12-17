import type { Project, Task } from "@atac/shared";
import { Check, Ellipsis, ImageMinus, ImageUp, LoaderCircle, RefreshCw, Trash2 } from "lucide-react";
import { useRef, useState } from "react";
import { api } from "./api.ts";
import { errorMessage, IconButton, Menu, MenuItem, MenuSeparator } from "./components/index.ts";
import { squareImage } from "./image.ts";
import { navigate } from "./router.ts";

type Props = {
  project: Project;
  tasks: Task[];
  revealOnHover?: boolean;
  onChanged(): Promise<void> | void;
  onError(message: string): void;
};

export function ProjectMenu({ project, tasks, revealOnHover, onChanged, onError }: Props) {
  const [confirming, setConfirming] = useState(false);
  const [fetching, setFetching] = useState<"busy" | "done" | null>(null);
  const picker = useRef<HTMLInputElement>(null);
  const threads = tasks.filter((t) => t.projectId === project.id && t.status !== "discarded").length;

  async function act(fn: () => Promise<unknown>) {
    onError("");
    try {
      await fn();
      await onChanged();
    } catch (e) {
      onError(errorMessage(e));
    }
  }

  async function fetchOrigin() {
    setFetching("busy");
    onError("");
    try {
      await api.fetchProject(project.id);
      setFetching("done");
      setTimeout(() => setFetching(null), 2000);
    } catch (e) {
      setFetching(null);
      onError(errorMessage(e));
    }
  }

  return (
    <>
      <input
        ref={picker}
        type="file"
        accept="image/*"
        hidden
        onChange={async (e) => {
          const file = e.target.files?.[0];
          e.target.value = "";
          if (!file) return;
          const icon = await squareImage(file).catch(() => null);
          if (!icon) return onError("Couldn't read that image");
          void act(() => api.setProjectIcon(project.id, icon));
        }}
      />
      <Menu
        trigger={({ open, toggle }) => (
          <IconButton
            icon={Ellipsis}
            label={`${project.name} actions`}
            size="sm"
            onClick={(e) => {
              e.stopPropagation();
              setConfirming(false);
              toggle();
            }}
            className={revealOnHover && !open ? "opacity-0 group-hover/project:opacity-100 focus-visible:opacity-100 pointer-coarse:opacity-100" : ""}
          />
        )}
      >
        {(close) => (
          <>
            <MenuItem
              icon={<ImageUp className="size-4" />}
              onClick={() => {
                close();
                picker.current?.click();
              }}
            >
              Change icon…
            </MenuItem>
            {project.iconUploaded && (
              <MenuItem
                icon={<ImageMinus className="size-4" />}
                onClick={() => {
                  close();
                  void act(() => api.setProjectIcon(project.id, null));
                }}
              >
                Reset icon
              </MenuItem>
            )}
            <MenuItem
              icon={fetching === "busy" ? <LoaderCircle className="size-4 animate-spin" /> : fetching === "done" ? <Check className="size-4" /> : <RefreshCw className="size-4" />}
              onClick={() => fetching !== "busy" && void fetchOrigin()}
            >
              {fetching === "busy" ? "Fetching…" : fetching === "done" ? "Fetched" : "Fetch origin"}
            </MenuItem>
            <MenuSeparator />
            {confirming ? (
              <MenuItem
                danger
                icon={<Trash2 className="size-4" />}
                onClick={() => {
                  close();
                  void act(async () => {
                    await api.forgetProject(project.id);
                    const open = location.pathname.match(/^\/t\/(\w+)/)?.[1];
                    if (open && tasks.some((t) => t.id === open && t.projectId === project.id)) navigate("/", true);
                  });
                }}
              >
                <span className="block">Delete for good</span>
                <span className="block text-xs opacity-80">
                  {threads ? `Removes ${threads === 1 ? "its thread" : `its ${threads} threads`} and their branches. ` : ""}The folder stays on disk.
                </span>
              </MenuItem>
            ) : (
              <MenuItem danger icon={<Trash2 className="size-4" />} onClick={() => setConfirming(true)}>
                Delete project…
              </MenuItem>
            )}
          </>
        )}
      </Menu>
    </>
  );
}

export function DeleteArchivedButton({ archived, onError, className = "" }: { archived: Task[]; onError(message: string): void; className?: string }) {
  const count = archived.length;
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  return (
    <button
      disabled={busy}
      onBlur={() => setConfirming(false)}
      onClick={async () => {
        if (!confirming) return setConfirming(true);
        setBusy(true);
        onError("");
        try {
          await api.deleteArchived();
          const open = location.pathname.match(/^\/t\/(\w+)/)?.[1];
          if (archived.some((t) => t.id === open)) navigate("/", true);
        } catch (e) {
          onError(errorMessage(e));
        } finally {
          setBusy(false);
          setConfirming(false);
        }
      }}
      className={`flex items-center gap-2.5 rounded-md text-sm transition-colors disabled:opacity-50 ${confirming ? "text-danger hover:bg-danger/10" : "text-subtle hover:bg-hover hover:text-fg"} ${className}`}
    >
      {busy ? <LoaderCircle className="size-4 shrink-0 animate-spin" /> : <Trash2 className="size-4 shrink-0" />}
      {busy ? "Deleting…" : confirming ? `Delete ${count === 1 ? "1 thread" : `${count} threads`} for good?` : "Delete all archived"}
    </button>
  );
}
