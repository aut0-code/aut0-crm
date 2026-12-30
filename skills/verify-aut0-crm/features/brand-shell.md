# Brand shell

## Source paths

- `src/App.tsx`
- `src/components/atomic-crm/root/defaultConfiguration.ts`
- `src/components/atomic-crm/root/logos/**`
- `src/components/atomic-crm/layout/Header.tsx`
- `src/components/atomic-crm/dashboard/MobileDashboard.tsx`
- `src/components/atomic-crm/login/**`
- `index.html`, `public/manifest.json`
- `e2e/brand-shell.spec.ts`

## How to get to it

Setup: a fresh isolated lane from the skill's Launch section, serving the production build. The telemetry beacon only exists in a production build, so a dev server cannot prove step 5.

1. Start recording browser requests, then open `http://127.0.0.1:5175/`. The sign-up screen and the browser tab read `aut0 CRM`. Sign up a synthetic operator with a unique address at example.invalid. The setup steps show `Install aut0 CRM`.
2. Create the company Brand Shell Practice with no website and the contact Avery Test with no email address, then add one note to Avery. An email address or a website makes the avatars look up a remote image, which is outside this journey.
3. The app uses hash routes. Open `http://127.0.0.1:5175/#/` and `http://127.0.0.1:5175/#/contacts/<id>/show` at 1280×800 and 390×844. The header shows `aut0 CRM` with the a0 monogram in light and dark themes, and the browser tab reads `aut0 CRM`. On mobile the contact header shows the contact's name, so check the product title there on the dashboard. No `Atomic CRM` text is visible on any screen.
4. Tab through the header and the navigation at both sizes. Focus stays visible, and Dashboard, Contacts and search still open. On desktop the user menu also opens. On mobile there is no user menu: the Settings link in the bottom navigation opens `/#/settings`.
5. List the origins of the recorded requests. The only host is 127.0.0.1.
6. Log out from the user menu on desktop and from `/#/settings` on mobile. The login screen shows the aut0 logo, with the accessible name `aut0 CRM`, at both sizes, with no `Atomic CRM` text.

## Teardown and evidence

Keep sanitized desktop and mobile screenshots of each screen, the origin list and the tested commit. Discard the lane. The Playwright fixtures reset data, so run `e2e/brand-shell.spec.ts` in a separate test instance from the observation session.
