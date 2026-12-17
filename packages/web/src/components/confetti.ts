// A short monochrome burst from the top of the screen. Draws in the theme's text colors, so it
// matches the palette, and stays still for people who ask for reduced motion.
export function confetti() {
  if (matchMedia("(prefers-reduced-motion: reduce)").matches) return;
  const canvas = document.createElement("canvas");
  canvas.setAttribute("aria-hidden", "true");
  canvas.style.cssText = "position:fixed;inset:0;width:100vw;height:100vh;pointer-events:none;z-index:100";
  document.body.append(canvas);
  const ctx = canvas.getContext("2d")!;
  const dpr = devicePixelRatio || 1;
  const w = innerWidth;
  const h = innerHeight;
  canvas.width = w * dpr;
  canvas.height = h * dpr;
  ctx.scale(dpr, dpr);

  const css = getComputedStyle(document.documentElement);
  const colors = ["--fg", "--muted", "--subtle"].map((v) => css.getPropertyValue(v).trim() || "#888");
  const pieces = Array.from({ length: Math.min(140, Math.round(w / 6)) }, () => ({
    x: w / 2 + (Math.random() - 0.5) * w * 0.3,
    y: -10,
    vx: (Math.random() - 0.5) * 14,
    vy: Math.random() * 6 + 2,
    size: Math.random() * 6 + 4,
    angle: Math.random() * Math.PI,
    spin: (Math.random() - 0.5) * 0.3,
    color: colors[Math.floor(Math.random() * colors.length)] ?? "#888",
  }));

  const duration = 2200;
  const start = performance.now();
  const frame = (now: number) => {
    const t = now - start;
    ctx.clearRect(0, 0, w, h);
    ctx.globalAlpha = Math.min(1, (duration - t) / 500);
    for (const p of pieces) {
      p.vx *= 0.985;
      p.vy = p.vy * 0.985 + 0.25;
      p.x += p.vx;
      p.y += p.vy;
      p.angle += p.spin;
      ctx.save();
      ctx.translate(p.x, p.y);
      ctx.rotate(p.angle);
      ctx.fillStyle = p.color;
      ctx.fillRect(-p.size / 2, -p.size / 4, p.size, p.size / 2);
      ctx.restore();
    }
    if (t < duration) requestAnimationFrame(frame);
    else canvas.remove();
  };
  requestAnimationFrame(frame);
}
