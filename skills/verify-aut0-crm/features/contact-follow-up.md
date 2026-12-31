# Contact follow-up

## Source paths

- `src/components/atomic-crm/root/defaultConfiguration.ts`
- `src/components/atomic-crm/dashboard/TasksList.tsx`
- `src/components/atomic-crm/tasks/**`
- `e2e/userAddingATask.spec.ts`

## How to get to it

1. On the isolated lane only, create the first local operator through the sign-up screen with a unique synthetic address at example.invalid. No real invitation. Start from a fresh workspace with default settings.
2. Create a synthetic practice and a contact named Avery Test. Open Contacts and select that record. Select `Add follow-up` on desktop, or Create then Task on mobile.
3. Use the assigned criterion's type, the unique description and a future due date. Save and inspect the contact's follow-ups, in the **Follow-ups** tab on mobile. The row shows the description and due date: select the description, then `Edit`, to read the type.
4. Reload in a fresh session and confirm that the saved type, due date and description still belong to Avery. Verify the task appears once. Confirm an ordinary Call is still available. Retain sanitized evidence and mark anything that could not be exercised.
5. On desktop, add a synthetic note to Avery: type it in `Add a note` on the contact page and press `Save note`. Until the workspace has a contact and a note, Today shows the `What's next?` setup steps instead of its cards.
6. Open Today and find the follow-up in the Follow-ups card, under the group of its due date. Note its text and due label.
7. Select its checkbox. The row leaves and `Follow-up marked done` appears with `Undo`. Press `Undo` before the toast closes. The row is back in the same group, with the same text and due label.
8. Select the checkbox again, then close the toast or let it close by itself. The change is saved only when the toast closes, and the browser asks for confirmation if you reload before that.
9. Reload in a fresh session. The follow-up is still gone from Today.
10. Compare with an independent local database read in the automated test. The upstream Playwright fixtures reset data, so run that suite in a separate test instance from the observation session.
