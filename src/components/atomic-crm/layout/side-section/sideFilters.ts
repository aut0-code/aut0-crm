import {
  createContext,
  useCallback,
  useContext,
  useId,
  useLayoutEffect,
  useMemo,
  useState,
} from "react";
import matches from "lodash/matches";
import omit from "lodash/omit";
import pickBy from "lodash/pickBy";

export type FilterValues = Record<string, unknown>;

const isDefined = (value: unknown) => value !== undefined;

const hasDefinedEntry = (value: FilterValues) =>
  Object.values(value).some(isDefined);

export const isFilterApplied = (value: FilterValues, filters: FilterValues) =>
  hasDefinedEntry(value) && matches(pickBy(value, isDefined))(filters);

export const removeFilterKeys = (
  filters: FilterValues,
  keys: readonly string[],
): FilterValues => pickBy(filters, (_, key) => !keys.includes(key));

export const toggleFilter = (value: FilterValues, filters: FilterValues) => {
  if (!hasDefinedEntry(value)) return filters;
  return isFilterApplied(value, filters)
    ? removeFilterKeys(filters, Object.keys(value))
    : { ...filters, ...value };
};

export const SideFilterGroupLabelContext = createContext<string | undefined>(
  undefined,
);

/** Counts a field once, whatever its operators: a date range is one filter. */
export const countAppliedFilters = (
  filters: FilterValues,
  keys: readonly string[],
) =>
  new Set(
    keys
      .filter((key) => isDefined(filters[key]) && filters[key] !== "")
      .map((key) => key.split("@")[0]),
  ).size;

type RegisterSideFilter = (id: string, keys: readonly string[]) => () => void;

export const SideFilterRegistryContext =
  createContext<RegisterSideFilter | null>(null);

export const useSideFilterRegistry = () => {
  const [keysById, setKeysById] = useState<Record<string, readonly string[]>>(
    {},
  );
  const register = useCallback<RegisterSideFilter>((id, keys) => {
    setKeysById((current) => ({ ...current, [id]: keys }));
    return () => setKeysById((current) => omit(current, id));
  }, []);

  return useMemo(
    () => ({ register, keys: Object.values(keysById).flat() }),
    [keysById, register],
  );
};

export const useRegisterSideFilter = (keys: readonly string[]) => {
  const id = useId();
  const register = useContext(SideFilterRegistryContext);
  const serializedKeys = JSON.stringify(keys);

  useLayoutEffect(
    () => register?.(id, JSON.parse(serializedKeys)),
    [register, id, serializedKeys],
  );
};
