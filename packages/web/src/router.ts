import { useEffect, useState } from "react";

export type TaskTab = "feed" | "review" | "preview" | "files" | "terminal";

export type Route =
  | { name: "home" }
  | { name: "pair"; code: string }
  | { name: "task"; id: string; tab: TaskTab }
  | { name: "desktop"; port: number; state: string; challenge: string };

function parse(): Route {
  const path = location.pathname;
  if (path === "/pair") return { name: "pair", code: decodeURIComponent(location.hash.slice(1)) };
  if (path === "/desktop/sign-in") {
    const q = new URLSearchParams(location.search);
    return { name: "desktop", port: Number(q.get("port")), state: q.get("state") ?? "", challenge: q.get("challenge") ?? "" };
  }
  const m = path.match(/^\/t\/(\w+)(?:\/(review|preview|files|terminal))?$/);
  if (m) return { name: "task", id: m[1]!, tab: (m[2] as TaskTab | undefined) ?? "feed" };
  return { name: "home" };
}

export function navigate(path: string, replace = false) {
  history[replace ? "replaceState" : "pushState"](null, "", path);
  dispatchEvent(new PopStateEvent("popstate"));
}

export function useRoute(): Route {
  const [route, setRoute] = useState(parse);
  useEffect(() => {
    const onPop = () => setRoute(parse());
    addEventListener("popstate", onPop);
    return () => removeEventListener("popstate", onPop);
  }, []);
  return route;
}
