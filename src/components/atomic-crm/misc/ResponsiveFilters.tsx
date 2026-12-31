import { Fragment, useState } from "react";
import { flushSync } from "react-dom";
import pick from "lodash/pick";
import { FilterLiveForm, useListContext, useTranslate } from "ra-core";
import { SearchInput, type SearchInputProps } from "@/components/admin";
import {
  Sheet,
  SheetClose,
  SheetContent,
  SheetFooter,
  SheetHeader,
  SheetTitle,
  SheetTrigger,
} from "@/components/ui/sheet";
import { useIsMobile } from "@/hooks/use-mobile";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { ListFilter } from "lucide-react";

const FlexForm = (props: React.FormHTMLAttributes<HTMLFormElement>) => (
  <form className="flex-1" {...props} />
);

export const ResponsiveFilters = ({
  children,
  searchInput,
  outsideFilters,
  triggerAndSheetTitle,
  sheetAction,
}: {
  children: React.ReactNode;
  searchInput?: Partial<SearchInputProps>;
  /** Filters set outside the sheet, which it neither counts nor clears. Defaults to the search. */
  outsideFilters?: string[];
  triggerAndSheetTitle?: string;
  /** A button below the filters in the sheet. Pressing it also closes the sheet. */
  sheetAction?: React.ReactElement;
}) => {
  const translate = useTranslate();
  const title = triggerAndSheetTitle ?? translate("ra.action.add_filter");
  const {
    source = "q",
    className,
    ...otherSearchInputProps
  } = searchInput || {};
  const isMobile = useIsMobile();
  const { setFilters, filterValues } = useListContext();
  const [clearCount, setClearCount] = useState(0);

  const keptFilters = outsideFilters ?? [source];
  const activeFiltersCount = Object.keys(filterValues || {}).filter(
    (key) => !keptFilters.includes(key),
  ).length;

  const handleClearFilters = () => {
    // FilterLiveForm applies a pending edit when it unmounts. Remount the filters
    // first, so that the edit cannot land after the clear.
    flushSync(() => setClearCount((count) => count + 1));
    setFilters(pick(filterValues, keptFilters), []);
  };

  if (isMobile) {
    return (
      <div className={searchInput ? "flex flex-1 gap-2" : "flex"}>
        {searchInput ? (
          <FilterLiveForm formComponent={FlexForm}>
            <SearchInput
              source={source}
              className={className}
              {...otherSearchInputProps}
            />
          </FilterLiveForm>
        ) : null}
        <Sheet>
          <SheetTrigger
            render={
              <Button
                variant="ghost"
                size="icon"
                className="relative size-9"
                aria-label={title}
              />
            }
          >
            <ListFilter className="size-[21px]" strokeWidth={1.75} />
            {activeFiltersCount > 0 && (
              <Badge
                variant="destructive"
                className="absolute -top-1 -right-1 h-5 w-5 p-0 text-xs flex items-center justify-center"
              >
                {activeFiltersCount}
              </Badge>
            )}
          </SheetTrigger>
          <SheetContent
            side="bottom"
            className="data-[side=bottom]:h-dvh p-4 flex flex-col"
          >
            <SheetHeader className="-p-4">
              <SheetTitle className="text-xl">{title}</SheetTitle>
            </SheetHeader>
            <div className="flex-1 overflow-y-auto flex flex-col gap-3 pb-4">
              <Fragment key={clearCount}>{children}</Fragment>
              {sheetAction && (
                <SheetClose className="min-h-11" render={sheetAction} />
              )}
            </div>
            <SheetFooter className="-p-4 relative">
              <div className="absolute -top-12 left-0 right-0 h-8 bg-gradient-to-t from-background to-transparent pointer-events-none" />
              <div className="flex w-full gap-4">
                <SheetClose
                  render={
                    <Button
                      onClick={handleClearFilters}
                      type="button"
                      variant="secondary"
                      className="flex-1"
                    />
                  }
                >
                  {translate("ra.navigation.clear_filters", {
                    _: "Clear filters",
                  })}
                </SheetClose>
                <SheetClose render={<Button className="flex-1" />}>
                  {translate("ra.action.confirm")}
                </SheetClose>
              </div>
            </SheetFooter>
          </SheetContent>
        </Sheet>
      </div>
    );
  }

  return (
    <div className="w-52 min-w-52 order-first pt-0.75 flex flex-col gap-4">
      <FilterLiveForm>
        <SearchInput source={source} {...otherSearchInputProps} />
      </FilterLiveForm>
      {children}
    </div>
  );
};
