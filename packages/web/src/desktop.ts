type DesktopWindow = { __ATAC_DESKTOP__?: boolean; __ATAC_TITLEBAR__?: "overlay" };

export const inDesktopApp = !!(window as DesktopWindow).__ATAC_DESKTOP__;

/**
 * The Mac app has no title bar: the page runs to the top of the window and the traffic lights float over
 * its top-left corner. The `titlebar:` variant makes room for them, and elements marked with
 * data-tauri-drag-region move the window when their empty space is dragged.
 */
if ((window as DesktopWindow).__ATAC_TITLEBAR__ === "overlay") document.documentElement.dataset.titlebar = "overlay";
