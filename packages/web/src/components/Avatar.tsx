import type { Profile } from "@atac/shared";
import { User } from "lucide-react";
import { initials, tint } from "./ProjectIcon.tsx";

const sizes = { sm: "size-6 text-[10px]", lg: "size-16 text-xl" };

export function Avatar({ profile, size = "sm" }: { profile: Profile; size?: keyof typeof sizes }) {
  const box = `inline-flex shrink-0 items-center justify-center overflow-hidden rounded-full ${sizes[size]}`;
  if (profile.avatar) return <img src={profile.avatar} alt="" className={`${box} object-cover`} />;
  if (!profile.name)
    return (
      <span aria-hidden className={`${box} bg-hover text-muted`}>
        <User className="size-1/2" />
      </span>
    );
  return (
    <span aria-hidden className={`${box} leading-none font-semibold`} style={tint(profile.name)}>
      {initials(profile.name)}
    </span>
  );
}
