import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { cn } from "@/lib/utils";
import {
  Inbox,
  ListTodo,
  type LucideIcon,
  Menu,
  PhoneCall,
  Plus,
  Stethoscope,
  StickyNote,
  Sun,
  UserPlus,
} from "lucide-react";
import { useTranslate } from "ra-core";
import { Link, matchPath, useLocation, useMatch } from "react-router";
import { LogActivitySheet } from "../activity/LogActivitySheet";
import { ContactCreateSheet } from "../contacts/ContactCreateSheet";
import { useState } from "react";
import { ApprovalQueue } from "../dashboard/ApprovalQueue";
import { ChangelogPage } from "../misc/ChangelogPage";
import { NoteCreateSheet } from "../notes/NoteCreateSheet";
import { GoogleConnectionsPageMobile } from "../settings/GoogleConnectionsPage";
import { ProfilePage } from "../settings/ProfilePage";
import { SettingsPageMobile } from "../settings/SettingsPageMobile";
import { TaskCreateSheet } from "../tasks/TaskCreateSheet";
import { MorePage } from "./MorePage";
import { useApprovalBadge } from "./useApprovalBadge";

type Tab = {
  to: string;
  patterns: string[];
  label: string;
  Icon: LucideIcon;
};

const TODAY: Tab = {
  to: "/",
  patterns: ["/"],
  label: "crm.layout.nav.today",
  Icon: Sun,
};
const APPROVALS: Tab = {
  to: ApprovalQueue.path,
  patterns: [`${ApprovalQueue.path}/*`],
  label: "crm.layout.nav.approvals",
  Icon: Inbox,
};
const CONTACTS: Tab = {
  to: "/contacts",
  patterns: ["/contacts/*"],
  label: "resources.contacts.name",
  Icon: Stethoscope,
};
const MORE: Tab = {
  to: MorePage.path,
  patterns: [
    MorePage.path,
    "/tasks/*",
    "/companies/*",
    "/deals/*",
    ProfilePage.path,
    SettingsPageMobile.path,
    GoogleConnectionsPageMobile.path,
    ChangelogPage.path,
  ],
  label: "crm.layout.more",
  Icon: Menu,
};

export const MobileNavigation = () => {
  const translate = useTranslate();
  const approvalBadge = useApprovalBadge();

  return (
    <nav
      data-region="tab-bar"
      aria-label={translate("crm.navigation.label")}
      className="fixed inset-x-0 bottom-0 z-50 flex border-t border-border bg-card pr-[max(4px,env(safe-area-inset-right))] pl-[max(4px,env(safe-area-inset-left))] pb-[max(12px,env(safe-area-inset-bottom))]"
    >
      <TabLink {...TODAY} />
      <TabLink {...APPROVALS} badge={approvalBadge} />
      <CreateButton />
      <TabLink {...CONTACTS} />
      <TabLink {...MORE} />
    </nav>
  );
};

const TabLink = ({
  to,
  patterns,
  label,
  Icon,
  badge,
}: Tab & { badge?: string | null }) => {
  const translate = useTranslate();
  const { pathname } = useLocation();
  const isActive = patterns.some((pattern) => matchPath(pattern, pathname));

  return (
    <Link
      to={to}
      aria-current={isActive ? "page" : undefined}
      className={cn(
        "flex h-15 flex-1 flex-col items-center justify-center gap-1 text-[12px] leading-[1.45] no-underline",
        isActive
          ? "font-semibold text-link"
          : "font-medium text-muted-foreground",
      )}
    >
      <span className="relative">
        <Icon aria-hidden className="size-[22px] stroke-[1.75]" />
        {badge && (
          <span className="absolute -top-[5px] -right-[11px] h-[17px] min-w-[17px] rounded-full bg-nav-badge px-1 text-center text-[11px] leading-[17px] font-semibold text-white">
            {badge}
          </span>
        )}
      </span>
      {translate(label, { smart_count: 2 })}
    </Link>
  );
};

const CreateButton = () => {
  const translate = useTranslate();
  const contact_id = useMatch("/contacts/:id/*")?.params.id;
  const [contactCreateOpen, setContactCreateOpen] = useState(false);
  const [noteCreateOpen, setNoteCreateOpen] = useState(false);
  const [taskCreateOpen, setTaskCreateOpen] = useState(false);
  const [logActivityOpen, setLogActivityOpen] = useState(false);

  return (
    <>
      <ContactCreateSheet
        open={contactCreateOpen}
        onOpenChange={setContactCreateOpen}
      />
      <NoteCreateSheet
        open={noteCreateOpen}
        onOpenChange={setNoteCreateOpen}
        contact_id={contact_id}
      />
      <TaskCreateSheet
        open={taskCreateOpen}
        onOpenChange={setTaskCreateOpen}
        contact_id={contact_id}
      />
      <LogActivitySheet
        open={logActivityOpen}
        onOpenChange={setLogActivityOpen}
        contact_id={contact_id}
      />
      <DropdownMenu>
        <DropdownMenuTrigger
          aria-label={translate("ra.action.create")}
          className="flex h-15 flex-1 items-center justify-center px-1.5"
        >
          <span className="flex size-[46px] items-center justify-center rounded-full bg-primary text-primary-foreground">
            <Plus aria-hidden className="size-[22px] stroke-[1.75]" />
          </span>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="center">
          <DropdownMenuItem
            className="h-12 gap-3 px-4 text-base"
            onClick={() => {
              setContactCreateOpen(true);
            }}
          >
            <UserPlus className="size-5" />
            {translate("resources.contacts.forcedCaseName")}
          </DropdownMenuItem>
          <DropdownMenuItem
            className="h-12 gap-3 px-4 text-base"
            onClick={() => {
              setNoteCreateOpen(true);
            }}
          >
            <StickyNote className="size-5" />
            {translate("resources.notes.forcedCaseName")}
          </DropdownMenuItem>
          <DropdownMenuItem
            className="h-12 gap-3 px-4 text-base"
            onClick={() => {
              setTaskCreateOpen(true);
            }}
          >
            <ListTodo className="size-5" />
            {translate("resources.tasks.forcedCaseName")}
          </DropdownMenuItem>
          <DropdownMenuItem
            className="h-12 gap-3 px-4 text-base"
            onClick={() => {
              setLogActivityOpen(true);
            }}
          >
            <PhoneCall className="size-5" />
            {translate("crm.activity.sheet.title")}
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
    </>
  );
};
