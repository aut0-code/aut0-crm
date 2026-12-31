import { useMemo } from "react";
import { useSearchParams } from "react-router";

import {
  parseApprovalFilters,
  type ApprovalFilters,
} from "../providers/supabase/approval-filters";

const FILTER_PARAM = "filter";

const readFilters = (serialized: string | null): ApprovalFilters => {
  try {
    return parseApprovalFilters(JSON.parse(serialized ?? "{}"));
  } catch {
    return {};
  }
};

export const useApprovalFilters = () => {
  const [searchParams, setSearchParams] = useSearchParams();
  const serialized = searchParams.get(FILTER_PARAM);
  const filters = useMemo(() => readFilters(serialized), [serialized]);

  const setFilters = (values: unknown) => {
    const next = parseApprovalFilters(values);
    setSearchParams((current) => {
      const params = new URLSearchParams(current);
      if (Object.keys(next).length > 0) {
        params.set(FILTER_PARAM, JSON.stringify(next));
      } else {
        params.delete(FILTER_PARAM);
      }
      return params;
    });
  };

  return { filters, setFilters };
};
