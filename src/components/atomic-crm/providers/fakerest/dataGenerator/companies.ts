import {
  address,
  company,
  datatype,
  internet,
  lorem,
  phone,
  random,
} from "faker/locale/en_US";

import { randomDate, weightedArrayElement } from "./utils";
import { defaultCompanySectors } from "../../../root/defaultConfiguration";
import type {
  Company,
  RAFile,
  VendorArrangement,
  VendorType,
} from "../../../types";
import type { Db } from "./types";

const sizes = [1, 10, 50, 250, 500];

const regex = /\W+/;

const NO_VENDOR = {
  vendor_arrangement: null,
  vendor_name: null,
  vendor_type: null,
  vendor_company_id: null,
  vendor_handles: null,
  vendor_known: null,
  vendor_source: null,
  vendor_learned_on: null,
  vendor_recorded_by: null,
};

const VENDOR_TYPES: VendorType[] = [
  "law_firm",
  "rcm_company",
  "billing_company",
  "other",
];

const RCM_INTERVAL = 8;

const isRcm = (id: number) => id % RCM_INTERVAL === RCM_INTERVAL - 1;

const generateVendorFacts = (
  db: Db,
  rcmCompanies: { id: number; name: string }[],
) => {
  const vendor_arrangement = weightedArrayElement(
    [null, "not_known", "in_house", "outside_vendor"],
    [4, 1, 2, 5],
  ) as VendorArrangement | null;
  if (vendor_arrangement === null) return NO_VENDOR;

  const facts = {
    ...NO_VENDOR,
    vendor_arrangement,
    vendor_source: random.arrayElement(["Told us on a call", "Their website"]),
    vendor_learned_on: randomDate().toISOString().slice(0, 10),
    vendor_recorded_by: random.arrayElement(db.sales).id,
  };
  if (vendor_arrangement !== "outside_vendor") return facts;

  const vendor_type = random.arrayElement(VENDOR_TYPES);
  const rcmCompany =
    vendor_type === "rcm_company" && rcmCompanies.length
      ? random.arrayElement(rcmCompanies)
      : null;
  return {
    ...facts,
    vendor_type,
    vendor_name: rcmCompany?.name ?? company.companyName(),
    vendor_company_id: rcmCompany?.id ?? null,
    vendor_handles: random.arrayElement(["Billing", "Billing and appeals"]),
    vendor_known: lorem.sentence(),
  };
};

export const generateCompanies = (db: Db, size = 55): Required<Company>[] => {
  const names = Array.from({ length: size }, () => company.companyName());
  const rcmCompanies = names
    .map((name, id) => ({ id, name }))
    .filter(({ id }) => isRcm(id));
  return names.map((name, id) => {
    return {
      id,
      name: name,
      logo: {
        title: lorem.text(1),
        src: `https://marmelab.com/react-admin-crm/logos/${id}.png`,
      } as RAFile,
      sector: random.arrayElement(defaultCompanySectors).value,
      size: random.arrayElement(sizes) as 1 | 10 | 50 | 250 | 500,
      linkedin_url: `https://www.linkedin.com/company/${name
        .toLowerCase()
        .replace(regex, "_")}`,
      website: internet.url(),
      phone_number: phone.phoneNumber(),
      address: address.streetAddress(),
      zipcode: address.zipCode(),
      city: address.city(),
      state_abbr: address.stateAbbr(),
      nb_contacts: 0,
      nb_deals: 0,
      // at least 1/3rd of companies for Jane Doe
      sales_id: datatype.number(2) === 0 ? 0 : random.arrayElement(db.sales).id,
      created_at: randomDate().toISOString(),
      description: lorem.paragraph(),
      revenue: random.arrayElement(["$1M", "$10M", "$100M", "$1B"]),
      tax_identifier: random.alphaNumeric(10),
      country: random.arrayElement(["USA", "France", "UK"]),
      context_links: [],
      company_type: isRcm(id) ? "rcm" : "provider",
      ...(isRcm(id) ? NO_VENDOR : generateVendorFacts(db, rcmCompanies)),
    };
  });
};
