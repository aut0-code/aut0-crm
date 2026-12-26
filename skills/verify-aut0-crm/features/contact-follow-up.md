# Contact follow-up

## Source paths

- `src/components/atomic-crm/root/defaultConfiguration.ts`
- `src/components/atomic-crm/tasks/**`
- `e2e/userAddingATask.spec.ts`

## How to get to it

1. On the isolated lane only, create the first local operator through the sign-up screen with a unique synthetic address at example.invalid. No real invitation. Start from a fresh workspace with default settings.
2. Create a synthetic practice and a contact named Avery Test. Open Contacts and select that record. Select Add Task on desktop, or Create then Task on mobile.
3. Use the assigned criterion's type, the unique description and a future due date. Save and inspect the contact's tasks.
4. Reload in a fresh session and confirm that the saved type, due date and description still belong to Avery. Verify the task appears once. Confirm an ordinary Call is still available. Retain sanitized evidence and mark anything that could not be exercised.
5. Compare with an independent local database read in the automated test. The upstream Playwright fixtures reset data, so run that suite in a separate test instance from the observation session.
