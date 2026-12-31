import { Avatar } from "@base-ui/react/avatar";
import { ArrowUpDown } from "lucide-react";
import { type UserIdentity, useGetIdentity, useTranslate } from "ra-core";
import { UserMenu } from "@/components/admin/user-menu";
import { Skeleton } from "@/components/ui/skeleton";
import { cn } from "@/lib/utils";

import { UserMenuEntries } from "./Header";

const AVATAR_COLORS = [
  "bg-avatar-0-bg text-avatar-0-fg",
  "bg-avatar-1-bg text-avatar-1-fg",
  "bg-avatar-2-bg text-avatar-2-fg",
  "bg-avatar-3-bg text-avatar-3-fg",
  "bg-avatar-4-bg text-avatar-4-fg",
];

const getAvatarColor = (name: string) => {
  const sum = name
    .split("")
    .reduce((total, character) => total + character.charCodeAt(0), 0);
  return AVATAR_COLORS[sum % AVATAR_COLORS.length];
};

const getInitials = (name: string) =>
  name
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((word) => [...word][0].toUpperCase())
    .join("");

const getRole = ({ administrator, crmRole, actorType }: UserIdentity) => {
  if (crmRole === "approver" && actorType !== "agent") return "approver";
  if (administrator) return "administrator";
  if (crmRole === "agent" || actorType === "agent") return "agent";
  return "member";
};

export const PersonCard = () => (
  <UserMenu
    side="top"
    align="start"
    trigger={
      <button className="flex min-h-13 shrink-0 items-center gap-2.5 rounded-[10px] border border-sidebar-card-border bg-sidebar-card px-2.5 py-1.5 text-left leading-[normal] text-white">
        <Person />
        <ArrowUpDown
          aria-hidden
          className="size-[15px] shrink-0 stroke-[1.75] text-sidebar-nav-icon"
        />
      </button>
    }
  >
    <UserMenuEntries />
  </UserMenu>
);

const Person = () => {
  const translate = useTranslate();
  const { data: identity, isPending } = useGetIdentity();

  if (isPending) return <Skeleton className="h-8 flex-1 bg-sidebar-card" />;
  if (!identity?.fullName) {
    return <span className="flex-1">{translate("crm.profile.title")}</span>;
  }

  const { avatar, fullName } = identity;
  return (
    <>
      <Avatar.Root
        aria-hidden
        className={cn(
          "flex size-8 shrink-0 items-center justify-center overflow-hidden rounded-full text-[12px] font-semibold",
          getAvatarColor(fullName),
        )}
      >
        <Avatar.Image src={avatar} alt="" className="size-full object-cover" />
        <Avatar.Fallback>{getInitials(fullName)}</Avatar.Fallback>
      </Avatar.Root>
      <span className="flex min-w-0 flex-1 flex-col gap-px">
        <span className="truncate text-[14px] font-medium" title={fullName}>
          {fullName}
        </span>
        <span className="text-[12.5px] text-sidebar-card-muted">
          {translate(`crm.layout.role.${getRole(identity)}`)}
        </span>
      </span>
    </>
  );
};
