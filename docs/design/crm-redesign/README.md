# CRM redesign reference pack

This folder is the approved visual source of truth for the CRM redesign (approved by the product owner on December 30, 2026). The goal: someone comparing a reference image with the running app cannot tell which is which.

All names, addresses, vendors and amounts are fictional.

## What is here

| Path | Use it for |
| --- | --- |
| `reference/light/<screen>.png`, `reference/dark/<screen>.png` | The target image of each screen, at the viewport in `regions.json`, scale factor 1. |
| `reference/regions/<screen>/<region>.png` | The target image of one card, table or bar. Tickets name the regions they own. |
| `boards/light/<screen>.html`, `boards/dark/<screen>.html` | The same screen as plain HTML with inline CSS. Open it in a browser and inspect it for any exact value. Regions carry `data-region`. |
| `measurements/<screen>.json` | One line per visible element: region, text, box, font, color, background, border, radius, padding, gap, shadow, icon. |
| `regions.json` | Viewport of each screen, and the box of each region as x, y, width, height. |
| `tokens.css`, `tokens.json` | Every color, gradient and shadow in light and dark. |
| `parity-data.json` | The records shown in the images, with the fixed time, time zone and signed-in person. |
| `compare.mjs` | Compares two PNGs and writes a diff image. |
| `fonts/`, `logos/` | Outfit (same file as `@fontsource-variable/outfit` 6.0.0) and the two aut0 logos. |

Icons are Lucide, from the `lucide-react` version already installed. `measurements` gives each icon's component name, size and color. Stroke width is 1.75, or 2 inside status chips.

## How a match is judged

1. Seed `parity-data.json` in a disposable local stack, sign in as `riley`, and fix the browser clock to `now` in `timezone`.
2. Set the viewport from `regions.json`, scale factor 1, and wait for fonts and data.
3. Screenshot the region in Chromium with animations disabled and the caret hidden.
4. Run `node docs/design/crm-redesign/compare.mjs actual.png reference/regions/<screen>/<region>.png diff.png`.

A region matches when its size is identical and at most 0.02% of its pixels differ by more than 8 of 255 in any channel. This is strict on purpose. Tested on the Follow-ups card, it catches a wrong text gray, a heading moved by 1 px, a 10 px radius in place of 12 px, a different font weight and a changed word. An unchanged render scores 0.000%.

Do not raise the tolerance, mask an area or replace a reference image to make a check pass. If a region cannot match, report the diff image and the reason.

Dark theme has full-screen references only. Crop them with the light boxes in `regions.json`; layout is the same in both themes.

## Screens

| Screen | Route in the app | Viewport |
| --- | --- | --- |
| `today` | `#/` | 1440 x 1360 |
| `approvals` | `#/approvals`, first pending draft open | 1440 x 1220 |
| `contacts` | `#/contacts?perPage=9` | 1440 x 960 |
| `contacts-filtered` | `#/contacts?perPage=9` with Contactable and Hot applied | 1440 x 960 |
| `contact` | `#/contacts/<lena>/show` | 1440 x 1220 |
| `contact-form` | `#/contacts/<lena>` | 1440 x 1110 |
| `companies` | `#/companies?perPage=9` | 1440 x 960 |
| `company` | `#/companies/<summit>/show` | 1440 x 1270 |
| `rcm-company` | `#/companies/<clearpath>/show` | 1440 x 1120 |
| `deals` | `#/deals` | 1440 x 920 |
| `deal` | `#/deals/<summit-pilot>/show` | 1440 x 1220 |
| `sign-in` | `#/login`, signed out | 1440 x 900 |
| `invite` | `#/set-password` from a valid invitation | 1440 x 900 |
| `phone-*` | the same routes | 390 x 844 |

`foundations`, `components`, `states` and `sign-in-states` are specimen sheets, not app screens. Match each specimen's own look. Ignore the sheet around it and its captions.

## Rules the images cannot show

- Font: Outfit everywhere, weights 400, 500 and 600. The root font size is 16 px at every width. Text inputs are 16 px on phones.
- Avatars: a circle with the first letters of the first two words of the name, font size 36% of the diameter, weight 600. The color index is the sum of the character codes of the full name, modulo 5, into `avatars` in `tokens.json`. An uploaded photo replaces the letters.
- Company tiles: a square with 8 px radius and the first letters of the first two words, font size 34% of the side. An uploaded logo replaces the letters. No favicon lookup.
- Times: today shows the time (`9:40 AM`), the day before shows `Yesterday`, the current year or the next 12 months show `Dec 28`. Follow-ups due later this week add the weekday (`Fri, Jan 1`). In running text `yesterday` is lower case.
- Next step in the contacts table: the contact's first allowed channel, direct before shared and email before phone. `Email` or `Call`, or `Unavailable` when there is none.
- Hot contacts on Today: the three with the latest activity date (`last_seen`), newest first, as in the contacts table.
- Recent activity on a company's Overview: the three newest of the notes and activity about its contacts and the company itself, plus `added the company`. Drafts, deals and deal notes are left out there.
- Money in deal cards and totals rounds to the nearest thousand (`$91K`).
- Widths: the sidebar grows from 232 px in a wrapping flex row, so it is 233 px wide at 1440. Below 768 px the phone layout applies. Between them, cards wrap below each other as the inline `flex` values in `boards/` state.
- Long names and subjects wrap in cards and truncate with an ellipsis in table cells. Nothing scrolls sideways.
- Focus: 2 px outline in `ring`, 2 px offset. Row hover uses `panel`. Checkboxes are native inputs with `accent-color`.
- Motion: only on a person's action, 150 ms, and none with `prefers-reduced-motion`.
- Screens without a reference image use the same tokens and the parts in `components` and `states`.
- `Replay this step` in the design canvas was a demo control. It is not part of the product.

## Side menu section

Approved by the product owner on December 30, 2026. The space between the main links and the person card holds a section that changes with the page. It is the region `side-section`.

- Contacts, Companies, Deals and Approvals show their filters there. Each filter appears in one place: the page keeps only its switch, search and sort.
- An applied option has the highlighted row and an X, and `Clear` with the number of applied filters appears beside the heading (`contacts-filtered`).
- The main links are Today, Approvals, Contacts, Companies, Deals and Campaigns. On phones, Campaigns is a row in More.
- The main links and the person card never move. The section scrolls on its own when the window is too short for it.
- `Me` comes first in lists of people, then the other people, then agents.
- A page without a section, such as a company record, leaves the space empty.
- Phones have no side menu. Their filters stay in the filter sheet.
- Today shows the contacts opened lately. For the image, open Dana Ruiz, Owen Blake, Priya Nair, Marcus Webb and Lena Ortiz in that order first.
- A contact shows the list it was opened from. For the image, filter contacts by Hot and open Lena Ortiz from the list.
- The sidebar itself is compared with `company`, where this space is empty. The section has its own tickets.

## Specimens

`components`, `states` and `sign-in-states` are not product screens. Each region in them is one part or state, drawn at the size it has in the product. Compare the part where the product shows it, with the region from `regions.json`. When a specimen holds a smaller one, such as `error` and `error-2`, the larger one is enough.
