/**
 * In the iPhone home screen app, CSS can't tell how much of the screen iOS actually draws: 100% came
 * out a status bar short, and 100lvh ran past the bottom so the composer was cut off. Here the root
 * takes the height the phone reports for the visible area, which also keeps the composer above the
 * keyboard. Safari and desktop browsers keep the CSS sizing.
 */
const standalone = matchMedia("(display-mode: standalone)").matches || (navigator as { standalone?: boolean }).standalone === true;

if (standalone) {
  const root = document.documentElement;
  const update = () => {
    const height = window.visualViewport?.height ?? window.innerHeight;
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
