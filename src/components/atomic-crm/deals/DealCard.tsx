import { Draggable } from "@hello-pangea/dnd";
import { useRedirect, useTranslate, RecordContextProvider } from "ra-core";
import { ReferenceField } from "@/components/admin/reference-field";
import { NumberField } from "@/components/admin/number-field";
import { Card, CardContent } from "@/components/ui/card";

import { CompanyAvatar } from "../companies/CompanyAvatar";
import { useConfigurationContext } from "../root/ConfigurationContext";
import type { Deal } from "../types";
import { formatDealCategories, getDealEstimate } from "./dealUtils";
import { useDealParticipants } from "./useDealParticipants";

export const DealCard = ({ deal, index }: { deal: Deal; index: number }) => {
  if (!deal) return null;

  return (
    <Draggable draggableId={String(deal.id)} index={index}>
      {(provided, snapshot) => (
        <DealCardContent provided={provided} snapshot={snapshot} deal={deal} />
      )}
    </Draggable>
  );
};

export const DealCardContent = ({
  provided,
  snapshot,
  deal,
}: {
  provided?: any;
  snapshot?: any;
  deal: Deal;
}) => {
  const { dealCategories, currency } = useConfigurationContext();
  const redirect = useRedirect();
  const hasEstimate = getDealEstimate(deal) != null;
  const handleClick = () => {
    redirect(`/deals/${deal.id}/show`, undefined, undefined, undefined, {
      _scrollToTop: false,
    });
  };

  return (
    <div
      className="cursor-pointer"
      {...provided?.draggableProps}
      {...provided?.dragHandleProps}
      ref={provided?.innerRef}
      onClick={handleClick}
    >
      <RecordContextProvider value={deal}>
        <Card
          className={`py-3 transition-all duration-200 ${
            snapshot?.isDragging
              ? "opacity-90 transform rotate-1 shadow-lg"
              : "shadow-sm hover:shadow-md"
          }`}
        >
          <CardContent className="px-3 flex flex-col">
            <div className="flex-1 flex">
              <p className="flex-1 text-sm font-medium mb-2">
                <ReferenceField
                  source="company_id"
                  reference="companies"
                  link={false}
                />
                {deal.company_id != null && " - "}
                {deal.name}
              </p>
              <ReferenceField
                source="company_id"
                reference="companies"
                link={false}
              >
                <CompanyAvatar width={20} height={20} />
              </ReferenceField>
            </div>
            <p className="text-xs text-muted-foreground">
              {hasEstimate && (
                <NumberField
                  source="amount"
                  options={{
                    notation: "compact",
                    style: "currency",
                    currency,
                    currencyDisplay: "narrowSymbol",
                    minimumSignificantDigits: 3,
                  }}
                />
              )}
              {hasEstimate && deal.categories?.length ? ", " : ""}
              {formatDealCategories(dealCategories, deal.categories)}
            </p>
            <ParticipantCount deal={deal} />
          </CardContent>
        </Card>
      </RecordContextProvider>
    </div>
  );
};

const ParticipantCount = ({ deal }: { deal: Deal }) => {
  const translate = useTranslate();
  const { data, error } = useDealParticipants(deal);
  if (error) {
    return (
      <p className="text-xs text-destructive">
        {translate("resources.deals.participants.load_error")}
      </p>
    );
  }
  return (
    <p className="min-h-4 text-xs text-muted-foreground">
      {data &&
        translate("resources.deals.participants.count", {
          smart_count: data.length,
        })}
    </p>
  );
};
