import {
  Building2,
  CircleCheck,
  Clock,
  ListTodo,
  Mail,
  PhoneCall,
  Stethoscope,
  Tag as TagIcon,
  TrendingUp,
  Users,
} from "lucide-react";
import { page } from "vitest/browser";
import {
  SideFilterGroup,
  SideFilterOption,
  SideFilterSelect,
  SideFilterTags,
  SideSection,
} from ".";
import { contactsUrl, renderContactsPage } from "./testSidebar.test.helper";

const TAGS = [
  { id: 1, name: "Colorado", color: "" },
  { id: 2, name: "Owner operator", color: "" },
];

const contactsSection = (
  <SideSection title="Filter contacts" label="Contacts tools">
    <SideFilterGroup icon={Building2} label="Practice">
      <SideFilterSelect
        source="company_id"
        placeholder="Any practice"
        choices={[{ id: 11, label: "Aspen Dental" }]}
      />
    </SideFilterGroup>
    <SideFilterGroup icon={Stethoscope} label="Specialty">
      <SideFilterSelect
        source="specialty"
        placeholder="Any specialty"
        choices={[{ id: "dental", label: "Dental" }]}
      />
    </SideFilterGroup>
    <SideFilterGroup icon={PhoneCall} label="Contactability">
      <SideFilterOption label="Contactable" value={{ contactable: true }} />
      <SideFilterOption
        label="Not contactable"
        value={{ contactable: false }}
      />
    </SideFilterGroup>
    <SideFilterGroup icon={Clock} label="Last activity">
      <SideFilterOption label="Today" value={{ last_seen: 1 }} />
      <SideFilterOption label="This week" value={{ last_seen: 2 }} />
      <SideFilterOption label="Before this week" value={{ last_seen: 3 }} />
      <SideFilterOption label="Before this month" value={{ last_seen: 4 }} />
      <SideFilterOption label="Before last month" value={{ last_seen: 5 }} />
    </SideFilterGroup>
    <SideFilterGroup icon={TrendingUp} label="Status" layout="grid">
      <SideFilterOption label="Cold" value={{ status: "cold" }} dot="#9fb1c7" />
      <SideFilterOption label="Warm" value={{ status: "warm" }} dot="#8eb4f5" />
      <SideFilterOption label="Hot" value={{ status: "hot" }} dot="#fb923c" />
      <SideFilterOption
        label="In contract"
        value={{ status: "in-contract" }}
        dot="#34d399"
      />
    </SideFilterGroup>
    <SideFilterGroup icon={TagIcon} label="Tags">
      <SideFilterTags />
    </SideFilterGroup>
    <SideFilterGroup icon={ListTodo} label="Follow-ups">
      <SideFilterOption
        label="Has open follow-ups"
        value={{ "nb_tasks@gt": 0 }}
      />
    </SideFilterGroup>
    <SideFilterGroup icon={Users} label="Account manager">
      <SideFilterOption label="Me" value={{ sales_id: 1 }} />
      <SideFilterOption label="Sam Patel" value={{ sales_id: 2 }} />
    </SideFilterGroup>
  </SideSection>
);

const approvalsSection = (
  <SideSection title="Filter drafts" label="Approvals tools">
    <SideFilterGroup icon={CircleCheck} label="Decision">
      <SideFilterOption
        label="Pending"
        value={{ status: "pending" }}
        count={3}
      />
      <SideFilterOption label="Approved" value={{ status: "approved" }} />
      <SideFilterOption label="Rejected" value={{ status: "rejected" }} />
    </SideFilterGroup>
    <SideFilterGroup icon={Users} label="Prepared by">
      <SideFilterOption label="Me" value={{ sales_id: 1 }} />
      <SideFilterOption label="Sam Patel" value={{ sales_id: 2 }} />
      <SideFilterOption label="Grok Bot" value={{ sales_id: 3 }} />
    </SideFilterGroup>
    <SideFilterGroup icon={Mail} label="Recipients">
      <SideFilterOption
        label="Includes a shared inbox"
        value={{ shared_inbox: true }}
      />
      <SideFilterOption
        label="More than one person"
        value={{ many_recipients: true }}
      />
    </SideFilterGroup>
  </SideSection>
);

const SECTIONS = {
  contacts: { section: contactsSection, height: 960 },
  approvals: { section: approvalsSection, height: 1220 },
};

export const renderSideSection = async (
  name: keyof typeof SECTIONS,
  filter: Record<string, unknown> = {},
) => {
  const { section, height } = SECTIONS[name];
  await page.viewport(1440, height);
  const screen = await renderContactsPage(section, {
    url: contactsUrl(filter),
    tags: TAGS,
  });
  if (name === "contacts") {
    await expect
      .element(screen.getByRole("button", { name: "Colorado" }))
      .toBeInTheDocument();
  }
  await document.fonts.ready;
  const region = document.querySelector<HTMLElement>(
    '[data-region="side-section"]',
  )!;
  return { screen, region };
};

type Rgba = [red: number, green: number, blue: number, alpha: number];

const toRgba = (color: string): Rgba => {
  const [red, green, blue, alpha = 1] = color.match(/[\d.]+/g)!.map(Number);
  return [red, green, blue, alpha];
};

const composite = (over: string, under: string) => {
  const [red, green, blue, alpha] = toRgba(over);
  const below = toRgba(under);
  const channels = [red, green, blue].map((channel, index) =>
    Math.round(channel * alpha + below[index] * (1 - alpha)),
  );
  return `rgb(${channels.join(", ")})`;
};

export const backdropsPerGradientStop = (element: Element): string[] => {
  const { backgroundColor, backgroundImage } = getComputedStyle(element);
  if (backgroundImage !== "none")
    return backgroundImage.match(/rgb\([^)]*\)/g)!;
  return backdropsPerGradientStop(element.parentElement!).map((backdrop) =>
    composite(backgroundColor, backdrop),
  );
};
