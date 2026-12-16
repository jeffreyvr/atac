import { Bell, Bot, Cable, CircleArrowUp, GitBranch, ImageUp, Keyboard, LogOut, Mic, Monitor, Moon, Palette, Sparkles, Sun, Trash2, UserRound, X, type LucideIcon } from "lucide-react";
import { useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import { api } from "./api.ts";
import type { AppData } from "./App.tsx";
import { Alert, Avatar, Button, Dialog, errorMessage, IconButton, Input, SegmentedControl, StepSlider, Switch } from "./components/index.ts";
import { AboutSettings } from "./AboutSettings.tsx";
import { ConnectionsSettings } from "./ConnectionsSettings.tsx";
import { DictationSettings } from "./DictationSettings.tsx";
import { GitHubSettings } from "./GitHubSettings.tsx";
import { KeybindingsSettings } from "./KeybindingsSettings.tsx";
import { ModelsSettings } from "./ModelsSettings.tsx";
import { SkillsSettings } from "./SkillsSettings.tsx";
import { NotificationsSettings } from "./NotificationsSettings.tsx";
import { useUpdate } from "./updates.ts";
import { palettes, TEXT_SIZES, useTheme, type Mode } from "./theme.ts";

export type SettingsSection = "models" | "skills" | "git" | "dictation" | "notifications" | "connections" | "appearance" | "keybindings" | "personalisation" | "about";

const sections: { id: SettingsSection; label: string; icon: LucideIcon; description: string }[] = [
  {
    id: "models",
    label: "Models",
    icon: Bot,
    description: "Agents run on this server with your own subscriptions. Pick a default model and reasoning level for each; every task can change them.",
  },
  {
    id: "skills",
    label: "Skills",
    icon: Sparkles,
    description:
      "Add skills from GitHub, such as a Claude Code plugin, and every agent can use them. ATAC links each one into ~/.claude/skills and ~/.agents/skills, where Claude Code, Codex, Gemini and the others look. New tasks pick them up.",
  },
  { id: "git", label: "Git & GitHub", icon: GitBranch, description: "Who ATAC's commits are by, and the GitHub account it clones and pushes with." },
  {
    id: "dictation",
    label: "Dictation",
    icon: Mic,
    description: "The mic button in the message box turns speech into text. Hold it while you talk, or tap to start and tap again to stop.",
  },
  {
    id: "notifications",
    label: "Notifications",
    icon: Bell,
    description: "Hear from ATAC while it's closed, such as on your phone. Turn them on for each device you want them on.",
  },
  {
    id: "connections",
    label: "Connections",
    icon: Cable,
    description: "Assistants elsewhere, such as Grok or Claude, can start threads, follow them, and send follow-ups through ATAC's MCP server. Merging stays with you.",
  },
  { id: "appearance", label: "Appearance", icon: Palette, description: "How ATAC looks on this device." },
  { id: "keybindings", label: "Keybindings", icon: Keyboard, description: "Shortcuts on this device. Click one and press the keys you want." },
  { id: "personalisation", label: "Personalisation", icon: UserRound, description: "Your name and picture, shown in the sidebar on every device." },
  { id: "about", label: "About & updates", icon: CircleArrowUp, description: "ATAC checks for a new version once a day." },
];

let open: SettingsSection | null = null;
const listeners = new Set<() => void>();
export function openSettings(section: SettingsSection | null) {
  open = section;
  listeners.forEach((l) => l());
}
const useOpenSection = () =>
  useSyncExternalStore(
    (l) => (listeners.add(l), () => listeners.delete(l)),
    () => open,
  );

export function ProfileButton({ app, withName }: { app: AppData; withName?: boolean }) {
  const update = useUpdate();
  const available = !!update?.available && update.install !== "checkout";
  return (
    <button
      onClick={() => openSettings(available ? "about" : "models")}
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
  const current = useOpenSection();
  if (!current) return null;
  const section = sections.find((s) => s.id === current)!;
  const close = () => openSettings(null);
  return (
    <Dialog label="Settings" onClose={close} className="sm:h-[min(720px,calc(100vh-3rem))] sm:max-w-4xl">
      <div className="flex min-h-0 flex-1 flex-col sm:flex-row">
        <nav className="flex shrink-0 flex-col border-border bg-surface sm:w-52 sm:border-r">
          <div className="flex h-14 items-center gap-2 px-4 sm:h-auto sm:pt-4 sm:pb-3">
            <h2 className="mr-auto text-sm font-semibold">Settings</h2>
            <IconButton icon={X} label="Close" size="sm" onClick={close} className="sm:hidden" />
          </div>
          <div className="flex gap-1 overflow-x-auto px-3 pb-2 [scrollbar-width:none] sm:flex-1 sm:flex-col sm:overflow-visible sm:px-2">
            {sections.map((s) => (
              <NavItem key={s.id} icon={s.icon} active={s.id === current} onClick={() => openSettings(s.id)}>
                {s.label}
              </NavItem>
            ))}
          </div>
          <div className="hidden border-t border-border p-2 sm:block">
            <NavItem icon={LogOut} onClick={app.signOut}>
              Sign out
            </NavItem>
          </div>
        </nav>
        <div className="flex min-h-0 min-w-0 flex-1 flex-col">
          <header className="hidden h-14 shrink-0 items-center border-b border-border px-6 sm:flex">
            <h3 className="mr-auto text-sm font-semibold">{section.label}</h3>
            <IconButton icon={X} label="Close" size="sm" onClick={close} className="-mr-2" />
          </header>
          <div className="flex-1 overflow-y-auto px-4 py-5 sm:px-6">
            <p className="mb-6 text-sm text-muted">{section.description}</p>
            {current === "models" && <ModelsSettings app={app} />}
            {current === "skills" && <SkillsSettings />}
            {current === "git" && <GitHubSettings />}
            {current === "dictation" && <DictationSettings />}
            {current === "notifications" && <NotificationsSettings />}
            {current === "connections" && <ConnectionsSettings />}
            {current === "appearance" && <AppearanceSettings />}
            {current === "keybindings" && <KeybindingsSettings />}
            {current === "personalisation" && <PersonalisationSettings app={app} />}
            {current === "about" && <AboutSettings />}
            <button onClick={app.signOut} className="mt-10 flex items-center gap-2 text-sm text-muted hover:text-fg sm:hidden">
              <LogOut className="size-4" /> Sign out
            </button>
          </div>
        </div>
      </div>
    </Dialog>
  );
}

function NavItem({ icon: Icon, active, onClick, children }: { icon: LucideIcon; active?: boolean; onClick(): void; children: ReactNode }) {
  return (
    <button
      onClick={onClick}
      aria-current={active ? "page" : undefined}
      className={`flex h-8 shrink-0 items-center gap-2 rounded-md px-2 text-sm whitespace-nowrap transition-colors outline-none focus-visible:ring-[3px] focus-visible:ring-accent/25 ${
        active ? "bg-hover font-medium text-fg" : "text-muted hover:bg-hover hover:text-fg"
      }`}
    >
      <Icon className="size-4" />
      {children}
    </button>
  );
}

export function Row({ title, description, children }: { title: string; description?: ReactNode; children: ReactNode }) {
  return (
    <div className="flex flex-col gap-3 py-4 first:pt-0 last:pb-0 sm:flex-row sm:items-center sm:justify-between sm:gap-6">
      <div className="min-w-0">
        <div className="text-sm font-medium">{title}</div>
        {description && <div className="mt-0.5 text-sm text-muted">{description}</div>}
      </div>
      <div className="shrink-0">{children}</div>
    </div>
  );
}

function AppearanceSettings() {
  const [theme, setTheme] = useTheme();
  return (
    <div className="divide-y divide-border">
      <Row title="Theme" description="Light, dark, or follow this device.">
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
      <Row title="Palette" description="The neutrals and accent color.">
        <div role="radiogroup" className="flex gap-2">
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
      <Row title="Text size" description="Scales the whole interface. It also follows your system's text size.">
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
      <Row title="Font smoothing" description="Thinner, crisper text on macOS. Turn it off for the system's default rendering.">
        <Switch checked={theme.smooth} onChange={(smooth) => setTheme({ ...theme, smooth })} label="Font smoothing" />
      </Row>
    </div>
  );
}

async function squareImage(file: File): Promise<string> {
  const bitmap = await createImageBitmap(file);
  const side = Math.min(bitmap.width, bitmap.height);
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = 128;
  canvas.getContext("2d")!.drawImage(bitmap, (bitmap.width - side) / 2, (bitmap.height - side) / 2, side, side, 0, 0, 128, 128);
  bitmap.close();
  return canvas.toDataURL("image/webp", 0.85);
}

function PersonalisationSettings({ app }: { app: AppData }) {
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
      <Row title="Name" description="Your initials show when there is no picture.">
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
      <Row title="Picture" description="Cropped to a square.">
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
