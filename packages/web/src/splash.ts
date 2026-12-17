export function hideSplash() {
  const splash = document.getElementById("splash");
  if (!splash || splash.classList.contains("out")) return;
  splash.classList.add("out");
  setTimeout(() => splash.remove(), 450);
}
