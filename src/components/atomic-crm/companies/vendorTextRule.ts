import type { Company } from "../types";
import { MAX_VENDOR_TEXT_LENGTH } from "./vendorFacts";

const OPAQUE_RUN =
  /(?<![\w+/-])(?=[\w+/-]*[A-Z])(?=[\w+/-]*[a-z])(?=[\w+/-]*[\d+/])[\w+/-]{64}/;

// Keep in sync with crm_private.is_sales_summary in supabase/schemas/01_tables.sql
const FORBIDDEN = [
  /(?<![a-z])(MRN|DOB|SSN|date of birth|birth[\s_-]?dates?|medical record (number|no))(?![a-z])/i,
  /(?<![a-z])patient('s)?[\s_-]*(id|name|mrn|dob|record|chart)(?![a-z])/i,
  /(?<![a-z])((patient|pt)\s*[:#=]\s*\S|patients\s*[:#=]\s*[a-z])/i,
  /(?<![a-z])(born|birth[\s_-]?day)[\s:#=,(-]*((on|is|was|the)\s+){0,2}(\d{1,4}(st|nd|rd|th)?[\s./-]+(of\s+)?[a-z\d]{1,9}[\s.,/-]+\d{2,4}|[a-z]{3,9}\.?\s+\d{1,2}(st|nd|rd|th)?,?\s+\d{2,4})(?!\d)/i,
  /(?<![a-z])(patient|pt)(?![a-z]).{0,80}((?<![a-z])born(?![a-z])|(?<!\d)(\d{1,2}(st|nd|rd|th)?[\s./-]+(of\s+)?[a-z\d]{1,9}[\s.,/-]+19\d{2}|19\d{2}[./-]\d{1,2}[./-]\d{1,2}|[a-z]{3,9}\.?\s+\d{1,2}(st|nd|rd|th)?,?\s+19\d{2})(?!\d))/is,
  /(?<![a-z])(ICD[- ]?(9|10)(-(CM|PCS))?|diagnosis|dx)( codes?)?(\s*[:#=]\s*\S|\s+[a-z]\d{2})/i,
  /(?<![a-z])(claim|dispute|appeal|idr|arbitration|eob|denial)([\s_-]*[:#=]\s*|[\s_-]+(id|no\.?|number|code|case|ref(erence)?)(?![a-z])[\s:#=]*)\S{0,40}\d/i,
  /(?<![a-z])(claim|dispute|appeal|idr|arbitration|eob|denial)[\s_-]+([a-z]{1,5}-?)?\d{4}/i,
  /(?<![a-z])(claim|dispute|appeal|idr|arbitration|eob|denial)[\s_-]*id(?![a-z])/i,
  /(?<![a-z])(claim|dispute|appeal|idr|arbitration|eob|denial)([\s_-]+(no|number|code|case|ref(erence)?|details?|reason|amount|status|outcome)\.?){1,3}\s*[:#=]\s*\S/i,
  /^[ \t]*(claim|dispute|appeal|denial)\s*[:#=]\s*\S/im,
  /^[ \t*]*(from|to|cc|bcc|subject|sender|reply-to|in-reply-to|references|message-id|return-path|delivered-to|received|mime-version|(content|x|arc|list|resent|dkim)-[a-z\d-]+)[ \t*]*:/im,
  /^[ \t*]*date[ \t*]*:[ \t*]*([a-z]{3},\s*)?\d{1,2}\s+[a-z]{3}\s+\d{4}/im,
  /data:[^,\s]{0,100};base64,/i,
  /\S\.(pdf|docx?|xlsx?|pptx?|csv|png|jpe?g|gif|tiff?|eml|msg|zip)(?![a-z\d])/i,
  /(?<![a-z])((see|find) attached(?![a-z])|attachments?\s*:)/i,
  /^[ \t]*>/m,
  /(?<![a-z])On\s.{1,200}\swrote:/is,
  /--[ \t]*original message|forwarded message/i,
  /unsubscribe|out of office|automatic reply|auto-?reply|mailer-daemon|delivery status notification/i,
];

export const isSalesSummary = (text: string): boolean =>
  /\S/.test(text) &&
  Array.from(text).length <= MAX_VENDOR_TEXT_LENGTH &&
  !OPAQUE_RUN.test(text) &&
  !FORBIDDEN.some((pattern) => pattern.test(text));

export type VendorTextField = "vendor" | "handles" | "known" | "source";

type VendorTexts = Pick<
  Company,
  "vendor_name" | "vendor_handles" | "vendor_known" | "vendor_source"
>;

export const findRefusedVendorFields = ({
  vendor_name,
  vendor_handles,
  vendor_known,
  vendor_source,
}: VendorTexts): VendorTextField[] => {
  const texts: [VendorTextField, string | null | undefined][] = [
    ["vendor", vendor_name],
    ["handles", vendor_handles],
    ["known", vendor_known],
    ["source", vendor_source],
  ];
  return texts
    .filter(([, text]) => text != null && !isSalesSummary(text))
    .map(([field]) => field);
};
