import { Trash2 } from "lucide-react";
import {
  EditBase,
  Form,
  useCreatePath,
  useDeleteController,
  useEditContext,
  useTranslate,
} from "ra-core";
import { Button } from "@/components/ui/button";
import { useIsMobile } from "@/hooks/use-mobile";

import { MobileContent } from "../layout/MobileContent";
import MobileHeader from "../layout/MobileHeader";
import { MobileBackButton } from "../misc/MobileBackButton";
import { PageTitle } from "../misc/redesign/PageTitle";
import type { Company } from "../types";
import { AccountLinks } from "./AccountLinks";
import { CompanyFormCard } from "./CompanyInputs";
import { toVendorPayload } from "./vendorFacts";

const PHONE_HOME = "/";

export const CompanyEdit = () => (
  <EditBase
    actions={false}
    redirect="show"
    transform={(values) => {
      // add https:// before website if not present
      if (values.website && !values.website.startsWith("http")) {
        values.website = `https://${values.website}`;
      }
      return toVendorPayload(values);
    }}
  >
    <CompanyEditContent />
  </EditBase>
);

const CompanyEditContent = () => {
  const isMobile = useIsMobile();
  const createPath = useCreatePath();
  const { isPending, record } = useEditContext<Company>();
  if (isPending || !record) return null;
  if (!isMobile) return <CompanyEditForm company={record} />;
  return (
    <>
      <MobileHeader>
        <MobileBackButton
          to={createPath({
            resource: "companies",
            type: "show",
            id: record.id,
          })}
        />
        <span className="flex-1 truncate text-xl font-semibold">
          {record.name}
        </span>
      </MobileHeader>
      <MobileContent>
        <CompanyEditForm company={record} />
      </MobileContent>
    </>
  );
};

const CompanyEditForm = ({ company }: { company: Company }) => {
  const translate = useTranslate();
  return (
    <div className="flex flex-col gap-6">
      <PageTitle
        data-region="title"
        title={translate("crm.forms.edit_company")}
      />
      <Form>
        <CompanyFormCard
          saveLabel="crm.forms.save_company"
          deleteButton={<DeleteCompanyButton company={company} />}
        />
      </Form>
      <div className="max-w-[1000px]">
        <AccountLinks companyId={company.id} />
      </div>
    </div>
  );
};

const DeleteCompanyButton = ({ company }: { company: Company }) => {
  const translate = useTranslate();
  const isMobile = useIsMobile();
  const { isPending, handleDelete } = useDeleteController({
    record: company,
    redirect: isMobile ? PHONE_HOME : "list",
    mutationMode: "undoable",
  });
  return (
    <Button
      type="button"
      variant="destructive"
      size="lg"
      disabled={isPending}
      onClick={handleDelete}
    >
      <Trash2 />
      {translate("crm.forms.delete_company")}
    </Button>
  );
};
