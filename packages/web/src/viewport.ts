/**
 * In the iPhone home screen app, CSS can't tell how much of the screen iOS actually draws: 100% came
 * out a status bar short, and 100lvh ran past the bottom so the composer was cut off. Newer iOS
 * versions report the visible area a status bar short too, which left an empty band at the bottom.
 * The app fills the whole screen there, so on iOS the root takes the screen's height, and only follows the
 * visible area while the keyboard takes part of it. Safari and desktop browsers keep the CSS sizing.
 */
const iosHomeScreen = (navigator as { standalone?: boolean }).standalone === true;
const standalone = iosHomeScreen || matchMedia("(display-mode: standalone)").matches;

const KEYBOARD_MIN_HEIGHT = 150;

if (standalone) {
  const root = document.documentElement;
  const update = () => {
    const visible = window.visualViewport?.height ?? window.innerHeight;
    const screenHeight = matchMedia("(orientation: landscape)").matches ? Math.min(screen.width, screen.height) : Math.max(screen.width, screen.height);
    const height = iosHomeScreen && screenHeight - visible < KEYBOARD_MIN_HEIGHT ? screenHeight : visible;
    root.style.setProperty("--app-height", `${Math.round(height)}px`);
    // iOS scrolls the page to show a focused input and doesn't always scroll it back when the keyboard closes.
    if (window.scrollY) window.scrollTo(0, 0);
  };
  update();
  window.visualViewport?.addEventListener("resize", update);
  window.addEventListener("resize", update);
  window.addEventListener("orientationchange", () => setTimeout(update, 300));
  // The keyboard closes a moment after an input loses focus.
  window.addEventListener("focusout", () => setTimeout(update, 300));
}
