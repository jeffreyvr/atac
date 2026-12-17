/** What the Mac app's menu bar can ask of the page; main.rs calls these with `window.__ATAC_MENU__?.name()`. */
export type DesktopMenu = { settings(): void };

type DesktopWindow = { __ATAC_DESKTOP__?: boolean; __ATAC_TITLEBAR__?: "overlay"; __ATAC_MENU__?: DesktopMenu };

export const inDesktopApp = !!(window as DesktopWindow).__ATAC_DESKTOP__;

/**
 * The Mac app has no title bar: the page runs to the top of the window and the traffic lights float over
 * its top-left corner. The `titlebar:` variant makes room for them, and elements marked with
 * data-tauri-drag-region move the window when their empty space is dragged.
 */
if ((window as DesktopWindow).__ATAC_TITLEBAR__ === "overlay") document.documentElement.dataset.titlebar = "overlay";

export function handleDesktopMenu(menu: DesktopMenu): () => void {
  if (!inDesktopApp) return () => {};
  (window as DesktopWindow).__ATAC_MENU__ = menu;
  return () => void delete (window as DesktopWindow).__ATAC_MENU__;
}
