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

type SideFilter = { keys: readonly string[]; applied: boolean };
type RegisterSideFilter = (id: string, filter: SideFilter) => () => void;

export const SideFilterRegistryContext =
  createContext<RegisterSideFilter | null>(null);

export const useSideFilterRegistry = () => {
  const [filters, setFilters] = useState<Record<string, SideFilter>>({});
  const register = useCallback<RegisterSideFilter>((id, filter) => {
    setFilters((current) => ({ ...current, [id]: filter }));
    return () => setFilters((current) => omit(current, id));
  }, []);

  return useMemo(() => {
    const registered = Object.values(filters);
    return {
      register,
      appliedCount: registered.filter(({ applied }) => applied).length,
      keys: registered.flatMap(({ keys }) => keys),
    };
  }, [filters, register]);
};

export const useRegisterSideFilter = ({ keys, applied }: SideFilter) => {
  const id = useId();
  const register = useContext(SideFilterRegistryContext);
  const serializedKeys = JSON.stringify(keys);

  useLayoutEffect(
    () => register?.(id, { keys: JSON.parse(serializedKeys), applied }),
    [register, id, serializedKeys, applied],
  );
};
