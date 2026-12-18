import { AppWindow, Bell, Bot, Cable, ChevronLeft, ChevronRight, CircleArrowUp, FolderGit2, GitBranch, ImageUp, Keyboard, LogOut, Mic, Monitor, Moon, Palette, Sparkles, Sun, Trash2, UserRound, X, type LucideIcon } from "lucide-react";
import { useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import { api } from "./api.ts";
import type { AppData } from "./App.tsx";
import { Alert, Avatar, Button, Dialog, errorMessage, IconButton, Input, SegmentedControl, StepSlider } from "./components/index.ts";
import { AboutSettings } from "./AboutSettings.tsx";
import { ConnectionsSettings } from "./ConnectionsSettings.tsx";
import { DictationSettings } from "./DictationSettings.tsx";
import { GitHubSettings } from "./GitHubSettings.tsx";
import { squareImage } from "./image.ts";
import { KeybindingsSettings } from "./KeybindingsSettings.tsx";
import { ModelsSettings } from "./ModelsSettings.tsx";
import { PreviewSettings } from "./PreviewSettings.tsx";
import { ProjectsSettings } from "./ProjectsSettings.tsx";
import { SkillsSettings } from "./SkillsSettings.tsx";
import { NotificationsSettings } from "./NotificationsSettings.tsx";
import { useUpdate } from "./updates.ts";
import { palettes, TEXT_SIZES, useTheme, type Mode } from "./theme.ts";

export type SettingsSection =
  | "models"
  | "skills"
  | "connections"
  | "projects"
  | "git"
  | "previews"
  | "appearance"
  | "notifications"
  | "keybindings"
  | "profile"
  | "dictation"
  | "about";

type Section = { id: SettingsSection; label: string; icon: LucideIcon; description?: string; render(app: AppData): ReactNode };

const likelyNoKeyboard = matchMedia("(hover: none) and (pointer: coarse)").matches;

const groups: { label: string; sections: Section[] }[] = [
  {
    label: "Agents",
    sections: [
      { id: "models", label: "Models", icon: Bot, description: "Agents run on this server with your own subscriptions. Each thread can change its model.", render: (app) => <ModelsSettings app={app} /> },
      { id: "skills", label: "Skills", icon: Sparkles, description: "Skills from GitHub that every agent can use. New threads pick them up.", render: () => <SkillsSettings /> },
      {
        id: "connections",
        label: "Connections",
        icon: Cable,
        description: "Let assistants elsewhere, such as Claude or Grok, start and follow threads over MCP. Merging stays with you.",
        render: () => <ConnectionsSettings />,
      },
    ],
  },
  {
    label: "Code",
    sections: [
      { id: "projects", label: "Projects", icon: FolderGit2, description: "Deleting a project keeps its folder on disk.", render: (app) => <ProjectsSettings app={app} /> },
      { id: "git", label: "Git & GitHub", icon: GitBranch, render: () => <GitHubSettings /> },
      { id: "previews", label: "Previews", icon: AppWindow, render: () => <PreviewSettings /> },
    ],
  },
  {
    label: "This device",
    sections: [
      { id: "appearance", label: "Appearance", icon: Palette, render: () => <AppearanceSettings /> },
      { id: "notifications", label: "Notifications", icon: Bell, render: () => <NotificationsSettings /> },
      ...(likelyNoKeyboard ? [] : [{ id: "keybindings", label: "Keybindings", icon: Keyboard, description: "Click a shortcut, then press the new keys.", render: () => <KeybindingsSettings /> } satisfies Section]),
    ],
  },
  {
    label: "General",
    sections: [
      { id: "profile", label: "Profile", icon: UserRound, render: (app) => <ProfileSettings app={app} /> },
      { id: "dictation", label: "Dictation", icon: Mic, description: "Hold the mic button while you talk, or tap to start and tap again to stop.", render: () => <DictationSettings /> },
      { id: "about", label: "About & updates", icon: CircleArrowUp, render: () => <AboutSettings /> },
    ],
  },
];
const sections = groups.flatMap((g) => g.sections);

type Open = SettingsSection | "sectionList" | null;
let open: Open = null;
const listeners = new Set<() => void>();
export function openSettings(section: Open) {
  open = section;
  listeners.forEach((l) => l());
}
const useOpen = () =>
  useSyncExternalStore(
    (l) => (listeners.add(l), () => listeners.delete(l)),
    () => open,
  );

const wide = matchMedia("(min-width: 640px)");
const useWide = () =>
  useSyncExternalStore(
    (l) => (wide.addEventListener("change", l), () => wide.removeEventListener("change", l)),
    () => wide.matches,
  );

export function ProfileButton({ app, withName }: { app: AppData; withName?: boolean }) {
  const update = useUpdate();
  const available = !!update?.available && update.install !== "checkout";
  return (
    <button
      onClick={() => openSettings(available ? "about" : "sectionList")}
      aria-label="Settings"
      title="Settings"
      className={`flex min-w-0 items-center gap-2 rounded-md text-sm text-muted transition-colors outline-none hover:text-fg focus-visible:ring-[3px] focus-visible:ring-accent/25 ${withName ? "h-8 px-1.5 hover:bg-hover" : ""}`}
    >
      <span className="relative flex">
        <Avatar profile={app.profile} />
        {available && <span aria-label="Update available" className="absolute -top-0.5 -right-0.5 size-2 rounded-full bg-accent ring-2 ring-surface" />}
      </span>
      {withName && <span className="truncate">{app.profile.name || "Settings"}</span>}
    </button>
  );
}

export function SettingsDialog({ app }: { app: AppData }) {
  const current = useOpen();
  const isWide = useWide();
  if (!current) return null;
  const close = () => openSettings(null);
  const section = sections.find((s) => s.id === current) ?? (isWide ? sections[0]! : null);

  return (
    <Dialog label="Settings" onClose={close} className="sm:h-[min(720px,calc(100vh-3rem))] sm:max-w-4xl">
      <div className="flex min-h-0 flex-1">
        {isWide && (
          <nav className="flex w-52 shrink-0 flex-col border-r border-border bg-surface">
            <h2 className="px-4 pt-4 pb-1 text-sm font-semibold">Settings</h2>
            <div className="flex-1 space-y-3 overflow-y-auto px-2 pb-2">
              {groups.map((g) => (
                <div key={g.label}>
                  <div className="px-2 pt-2 pb-1 text-xs font-medium text-subtle">{g.label}</div>
                  {g.sections.map((s) => (
                    <NavItem key={s.id} icon={s.icon} active={s.id === section?.id} onClick={() => openSettings(s.id)}>
                      {s.label}
                    </NavItem>
                  ))}
                </div>
              ))}
            </div>
            <div className="border-t border-border p-2">
              <NavItem icon={LogOut} onClick={app.signOut}>
                Sign out
              </NavItem>
            </div>
          </nav>
        )}
        {section ? (
          <div className="flex min-h-0 min-w-0 flex-1 flex-col">
            <header className="flex h-14 shrink-0 items-center gap-1 border-b border-border px-2 sm:px-6">
              {!isWide && <IconButton icon={ChevronLeft} label="All settings" onClick={() => openSettings("sectionList")} />}
              <h3 className="mr-auto truncate text-sm font-semibold">{section.label}</h3>
              <IconButton icon={X} label="Close" size="sm" onClick={close} className="sm:-mr-2" />
            </header>
            <div className="flex-1 overflow-y-auto px-4 py-5 sm:px-6">
              {section.description && <p className="mb-6 text-sm text-muted">{section.description}</p>}
              {section.render(app)}
            </div>
          </div>
        ) : (
          <SettingsHome app={app} onClose={close} />
        )}
      </div>
    </Dialog>
  );
}

function SettingsHome({ app, onClose }: { app: AppData; onClose(): void }) {
  const update = useUpdate();
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <header className="flex h-14 shrink-0 items-center px-4">
        <h2 className="mr-auto text-base font-semibold">Settings</h2>
        <IconButton icon={X} label="Close" onClick={onClose} className="-mr-2" />
      </header>
      <div className="flex-1 space-y-6 overflow-y-auto px-4 pb-6">
        <button onClick={() => openSettings("profile")} className="flex w-full items-center gap-3 rounded-xl border border-border bg-elevated p-3 text-left transition-colors active:bg-hover">
          <Avatar profile={app.profile} size="lg" />
          <span className="min-w-0 flex-1">
            <span className="block truncate text-sm font-medium">{app.profile.name || "Add your name"}</span>
            <span className="block text-xs text-muted">Name and picture</span>
          </span>
          <ChevronRight className="size-4 shrink-0 text-subtle" />
        </button>
        {groups.map((g) => {
          const items = g.sections.filter((s) => s.id !== "profile");
          return (
            <section key={g.label} className="space-y-1.5">
              <h3 className="px-1 text-xs font-medium text-subtle">{g.label}</h3>
              <div className="divide-y divide-border overflow-hidden rounded-xl border border-border bg-elevated">
                {items.map(({ id, label, icon: Icon }) => (
                  <button key={id} onClick={() => openSettings(id)} className="flex h-12 w-full items-center gap-3 px-3 text-left text-sm transition-colors active:bg-hover">
                    <Icon className="size-[18px] shrink-0 text-muted" />
                    <span className="flex-1">{label}</span>
                    {id === "about" && update?.available && update.install !== "checkout" && <span aria-label="Update available" className="size-2 rounded-full bg-accent" />}
                    <ChevronRight className="size-4 shrink-0 text-subtle" />
                  </button>
                ))}
              </div>
            </section>
          );
        })}
        <button onClick={app.signOut} className="flex h-12 w-full items-center gap-3 rounded-xl border border-border bg-elevated px-3 text-sm text-danger active:bg-hover">
          <LogOut className="size-[18px]" /> Sign out
        </button>
      </div>
    </div>
  );
}

function NavItem({ icon: Icon, active, onClick, children }: { icon: LucideIcon; active?: boolean; onClick(): void; children: ReactNode }) {
  return (
    <button
      onClick={onClick}
      aria-current={active ? "page" : undefined}
      className={`flex h-8 w-full shrink-0 items-center gap-2 rounded-md px-2 text-sm whitespace-nowrap transition-colors outline-none focus-visible:ring-[3px] focus-visible:ring-accent/25 ${
        active ? "bg-hover font-medium text-fg" : "text-muted hover:bg-hover hover:text-fg"
      }`}
    >
      <Icon className="size-4" />
      {children}
    </button>
  );
}

export function Row({ title, description, stackOnPhone, children }: { title: string; description?: ReactNode; stackOnPhone?: boolean; children: ReactNode }) {
  return (
    <div className={`flex gap-3 py-4 first:pt-0 last:pb-0 sm:flex-row sm:items-center sm:justify-between sm:gap-6 ${stackOnPhone ? "flex-col" : "items-center justify-between gap-4"}`}>
      <div className="min-w-0 flex-1">
        <div className="text-sm font-medium">{title}</div>
        {description && <div className="mt-0.5 text-sm text-muted">{description}</div>}
      </div>
      <div className={`min-w-0 ${stackOnPhone ? "sm:max-w-[60%] sm:shrink-0" : "shrink-0"}`}>{children}</div>
    </div>
  );
}

function AppearanceSettings() {
  const [theme, setTheme] = useTheme();
  return (
    <div className="divide-y divide-border">
      <Row title="Theme" description="Light, dark, or follow this device." stackOnPhone>
        <SegmentedControl<Mode>
          value={theme.mode}
          onChange={(mode) => setTheme({ ...theme, mode })}
          segments={[
            { value: "light", label: "Light", icon: Sun },
            { value: "dark", label: "Dark", icon: Moon },
            { value: "system", label: "System", icon: Monitor },
          ]}
          className="w-full sm:w-72"
        />
      </Row>
      <Row title="Palette" description="The neutrals and accent color." stackOnPhone>
        <div role="radiogroup" className="flex flex-wrap gap-2">
          {palettes.map((p) => (
            <button
              key={p.id}
              role="radio"
              aria-checked={theme.palette === p.id}
              onClick={() => setTheme({ ...theme, palette: p.id })}
              className={`flex h-9 items-center gap-2 rounded-md border px-3 text-sm shadow-xs transition-colors outline-none focus-visible:ring-[3px] focus-visible:ring-accent/25 ${
                theme.palette === p.id ? "border-accent text-fg" : "border-border text-muted hover:bg-hover hover:text-fg"
              }`}
            >
              <span className="flex size-4 overflow-hidden rounded-full ring-1 ring-border-strong">
                <span className="flex-1" style={{ background: p.swatch[0] }} />
                <span className="flex-1" style={{ background: p.swatch[1] }} />
              </span>
              {p.name}
            </button>
          ))}
        </div>
      </Row>
      <Row title="Text size" description="Scales the whole interface, on top of your system's text size." stackOnPhone>
        <StepSlider
          label="Text size"
          value={theme.textSize}
          steps={TEXT_SIZES.length}
          onChange={(textSize) => setTheme({ ...theme, textSize })}
          start={<span className="text-xs">A</span>}
          end={<span className="text-lg leading-none">A</span>}
          className="w-full sm:w-56"
        />
      </Row>
    </div>
  );
}

function ProfileSettings({ app }: { app: AppData }) {
  const [name, setName] = useState(app.profile.name);
  const [error, setError] = useState("");
  const picker = useRef<HTMLInputElement>(null);

  async function save(patch: Parameters<typeof api.updateProfile>[0]) {
    setError("");
    try {
      app.setProfile(await api.updateProfile(patch));
    } catch (e) {
      setError(errorMessage(e));
    }
  }

  return (
    <div className="divide-y divide-border">
      <Row title="Name" description="Shown in the sidebar on every device." stackOnPhone>
        <Input
          value={name}
          maxLength={60}
          placeholder="Your name"
          aria-label="Name"
          className="w-full sm:w-64"
          onChange={(e) => setName(e.target.value)}
          onBlur={() => name.trim() !== app.profile.name && void save({ name })}
          onKeyDown={(e) => e.key === "Enter" && e.currentTarget.blur()}
        />
      </Row>
      <Row title="Picture" description="Your initials show when there is none.">
        <div className="flex items-center gap-3">
          <Avatar profile={{ ...app.profile, name: name.trim() }} size="lg" />
          <input
            ref={picker}
            type="file"
            accept="image/*"
            hidden
            onChange={async (e) => {
              const file = e.target.files?.[0];
              e.target.value = "";
              if (!file) return;
              try {
                await save({ avatar: await squareImage(file) });
              } catch {
                setError("Couldn't read that image");
              }
            }}
          />
          <Button size="sm" variant="outline" icon={ImageUp} onClick={() => picker.current?.click()}>
            Upload
          </Button>
          {app.profile.avatar && <IconButton icon={Trash2} label="Remove picture" size="sm" variant="danger" onClick={() => save({ avatar: null })} />}
        </div>
      </Row>
      {error && (
        <div className="pt-4">
          <Alert>{error}</Alert>
        </div>
      )}
    </div>
  );
}
