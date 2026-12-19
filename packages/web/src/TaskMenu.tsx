import type { Task } from "@atac/shared";
import { Archive, ArchiveRestore, Ellipsis, Search, Trash2 } from "lucide-react";
import { useState } from "react";
import { api } from "./api.ts";
import { errorMessage, flash, IconButton, Menu, MenuItem, MenuSeparator } from "./components/index.ts";
import { navigate } from "./router.ts";

export function TaskMenu({
  task,
  reveal,
  className = "",
  onFind,
}: {
  task: Task;
  reveal?: boolean;
  className?: string;
  onFind?(): void;
}) {
  const [confirming, setConfirming] = useState(false);

  async function act(fn: () => Promise<unknown>) {
    try {
      await fn();
    } catch (e) {
      flash(errorMessage(e));
    }
  }

  return (
    <Menu
      trigger={({ open, toggle }) => (
        <IconButton
          icon={Ellipsis}
          label="Task actions"
          size="sm"
          onClick={() => {
            setConfirming(false);
            toggle();
          }}
          className={`${className} ${reveal && !open ? "opacity-0 group-hover:opacity-100 focus-visible:opacity-100 pointer-coarse:opacity-100" : ""}`}
        />
      )}
    >
      {(close) => (
        <>
          {onFind && (
            <MenuItem
              icon={<Search className="size-4" />}
              onClick={() => {
                close();
                onFind();
              }}
            >
              Find in thread
            </MenuItem>
          )}
          <MenuItem
            icon={task.archived ? <ArchiveRestore className="size-4" /> : <Archive className="size-4" />}
            onClick={() => {
              close();
              void act(() => api.archive(task.id, !task.archived));
            }}
          >
            {task.archived ? "Unarchive" : "Archive"}
          </MenuItem>
          <MenuSeparator />
          {confirming ? (
            <MenuItem
              danger
              icon={<Trash2 className="size-4" />}
              onClick={() => {
                close();
                void act(async () => {
                  await api.deleteTask(task.id);
                  if (location.pathname.startsWith(`/t/${task.id}`)) navigate("/", true);
                });
              }}
            >
              <span className="block">Delete for good</span>
              <span className="block text-xs opacity-80">Removes the branch, its changes, and the history</span>
            </MenuItem>
          ) : (
            <MenuItem danger icon={<Trash2 className="size-4" />} onClick={() => setConfirming(true)}>
              Delete…
            </MenuItem>
          )}
        </>
      )}
    </Menu>
  );
}
