import { useTranslate } from "ra-core";
import { useIsMobile } from "@/hooks/use-mobile";
import { MobileContent } from "../layout/MobileContent";
import MobileHeader from "../layout/MobileHeader";
import { Markdown } from "./Markdown";
import changelogContent from "../../../../CHANGELOG.md?raw";
import { MobileBackButton } from "./MobileBackButton";
import { MobileTitle } from "./MobileTitle";
import { PageTitle } from "./redesign/PageTitle";

export const ChangelogPage = () => {
  const translate = useTranslate();
  const isMobile = useIsMobile();

  if (isMobile) {
    return (
      <>
        <MobileHeader>
          <MobileBackButton to="/settings" />
          <div className="flex flex-1 min-w-0">
            <MobileTitle>{translate("crm.changelog.title")}</MobileTitle>
          </div>
        </MobileHeader>
        <MobileContent>
          <ReleaseNotes />
        </MobileContent>
      </>
    );
  }

  return (
    <div className="flex flex-col gap-6">
      <PageTitle title={translate("crm.changelog.title")} />
      <ReleaseNotes />
    </div>
  );
};

ChangelogPage.path = "/changelog";

const ReleaseNotes = () => (
  <div className="max-w-[1000px] rounded-xl border bg-card p-5 text-[14.5px] leading-[1.45] wrap-anywhere text-card-foreground">
    <Markdown className={HEADINGS}>{changelogContent}</Markdown>
  </div>
);

const HEADINGS =
  "[&_h2]:text-[18px] [&_h2]:font-semibold [&_h2]:tracking-[-0.01em] [&_h3]:text-[15px] [&_h3]:font-semibold";
