# CRM V2 reference boards

Approved by the product owner on December 31, 2026. They show email, meetings, files, activity and campaigns. All names, addresses, vendors and numbers are fictional.

| Path | Use it for |
| --- | --- |
| `reference/<screen>.png` | The target image of a screen, light theme, scale factor 1. |
| `boards/<screen>.html` | The same screen as plain HTML with inline CSS. Open it in a browser to read any exact value. |

Desktop boards are 1440 px wide and phone boards are 390 x 844.

## How to use them

- Match the layout, hierarchy, copy and order of the board. Build it from the parts in `src/components/atomic-crm/misc/redesign/` and the tokens already in the app. Where a board and a shared part differ by a few pixels, the shared part wins.
- Dark theme has no boards. It follows from the same tokens, as in `docs/design/crm-redesign/README.md`. The rules there about fonts, avatars, times and focus apply here too.
- Names, counts and dates on a board are sample data, never text to hard-code.
- A control whose feature is not built yet is left out. Do not show a button that does nothing.
- Text marked as prepared by AI appears only when the AI text service is configured. Without it, the screen works and that text is absent.
- Screens that exist already keep every function they have today, even when a board leaves it out.

| Screen | Where |
| --- | --- |
| `today` | `#/`, with Meetings today |
| `contact` | `#/contacts/<id>/show` |
| `schedule-meeting` | The Schedule a meeting sheet |
| `calendar`, `phone-calendar`, `phone-meeting` | `#/calendar` |
| `activity`, `phone-log-activity` | `#/activity` and the log sheet |
| `company-files` | `#/companies/<id>/show/files` |
| `google-connections` | `#/settings/google` |
| `campaigns`, `campaign-new`, `campaign`, `phone-campaign` | `#/campaigns` |
| `campaign-approval` | `#/approvals/campaigns/<id>` |
