import parityData from "../../../../../docs/design/crm-redesign/parity-data.json";
import {
  getAvatarColorIndex,
  getAvatarInitials,
  isUploadedImageSrc,
} from "./avatarUtils";

const PEOPLE: [name: string, initials: string, colorIndex: number][] = [
  ["Riley Chen", "RC", 1],
  ["Sam Patel", "SP", 3],
  ["Grok Bot", "GB", 3],
  ["Lena Ortiz", "LO", 2],
  ["Priya Nair", "PN", 3],
  ["Marcus Webb", "MW", 0],
  ["Dana Ruiz", "DR", 0],
  ["Owen Blake", "OB", 0],
  ["Aisha Coleman", "AC", 1],
  ["Tomas Berg", "TB", 2],
  ["Helen Park", "HP", 2],
  ["Jonah Reed", "JR", 2],
  ["Mara Lindqvist", "ML", 0],
  ["Ravi Menon", "RM", 3],
  ["Summit Billing Office", "SB", 1],
  ["Clearpath Office", "CO", 1],
  ["Harborview Office", "HO", 4],
];

const COMPANIES: [name: string, initials: string][] = [
  ["Alder Spine Center", "AS"],
  ["Bayline Surgical", "BS"],
  ["Clearpath RCM", "CR"],
  ["Eastfield Anesthesia", "EA"],
  ["Harborview Anesthesia", "HA"],
  ["Lakeside Emergency Group", "LE"],
  ["Northgate Imaging", "NI"],
  ["Pinecrest Billing Partners", "PB"],
  ["Summit Ortho", "SO"],
];

describe("avatar letters and color", () => {
  it("covers every person and company in the parity data", () => {
    const people = [...parityData.sales, ...parityData.contacts].map(
      ({ first_name, last_name }) => `${first_name} ${last_name}`,
    );
    const companies = parityData.companies.map(({ name }) => name);

    expect(PEOPLE.map(([name]) => name).sort()).toEqual(people.sort());
    expect(COMPANIES.map(([name]) => name).sort()).toEqual(companies.sort());
  });

  it.each(PEOPLE)(
    "gives %s the letters %s and color %i",
    (name, letters, i) => {
      expect(getAvatarInitials(name)).toBe(letters);
      expect(getAvatarColorIndex(name)).toBe(i);
    },
  );

  it.each(COMPANIES)("gives the company %s the letters %s", (name, letters) => {
    expect(getAvatarInitials(name)).toBe(letters);
  });

  it.each([
    ["two words", "Lena Ortiz", "LO"],
    ["one word", "Grok", "G"],
    ["an empty name", "", ""],
    ["a blank name", "   ", ""],
    ["lower case and extra spaces", "  lena   ortiz ", "LO"],
  ])("handles %s", (_case, name, letters) => {
    expect(getAvatarInitials(name)).toBe(letters);
  });
});

describe("isUploadedImageSrc", () => {
  it.each([
    "https://www.gravatar.com/avatar/0a1b?d=404",
    "https://favicon.show/example.com",
    "https://example.com/favicon.ico",
  ])("rejects the looked-up image %s", (src) => {
    expect(isUploadedImageSrc(src)).toBe(false);
  });

  it.each([
    "http://127.0.0.1:54321/storage/v1/object/public/attachments/0.42.png",
    "./logos/1.png",
    "data:image/png;base64,AAAA",
    "https://example.com/gravatar.com/photo.png",
  ])("accepts the uploaded image %s", (src) => {
    expect(isUploadedImageSrc(src)).toBe(true);
  });

  it.each([undefined, null, "", "   "])(
    "rejects a missing image (%j)",
    (src) => {
      expect(isUploadedImageSrc(src)).toBe(false);
    },
  );

  it.each(["ERROR", " ERROR "])("rejects the failed lookup %j", (src) => {
    expect(isUploadedImageSrc(src)).toBe(false);
  });
});
