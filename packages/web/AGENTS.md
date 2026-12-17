# Web UI conventions

- Build screens from the components in `src/components/` (Button, IconButton, Loader, Input, Textarea, Select, Menu, SegmentedControl, Tabs, StepSlider, Composer, Alert, StatusBadge, StatusDot, Dialog, Switch, ProjectIcon, Markdown). When a screen needs a control that isn't there, add it as a component rather than styling a one-off element.
- Icons come from `lucide-react` only. No emoji or text glyphs as icons. For loading, use `Loader` (the ATAC peak), never a spinning icon.
- Use the semantic color tokens from `src/index.css` (`bg`, `surface`, `elevated`, `hover`, `border`, `fg`, `muted`, `subtle`, `accent`, `success`, `warning`, `danger`, `info`). Never use raw Tailwind palette colors such as `neutral-800` or `emerald-500`, or the three palettes and light and dark modes break.
- The UI shell uses the sans font. `font-mono` is only for code: diffs, file contents, terminals, and commands.
- The style follows shadcn/ui with the restraint of Grok and Cursor: quiet neutral surfaces, thin borders, `rounded-md` controls at 32 to 36px with `shadow-xs` on bordered ones, `rounded-xl` cards, one accent color, and color only for states that need attention (see StatusDot). Be very reserved with color: finished and in-progress states stay neutral, and identity colors such as project icons and avatars are only a faint `tint()` over the neutrals.
- Settings live in the settings modal (`Settings.tsx`); add a new group as a section there rather than as a page.
