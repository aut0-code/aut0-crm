import { areaMessagesEn } from "./messages";
import { accessMessages } from "./messages/access";
import { activityMessages } from "./messages/activity";
import { sideSectionMessages } from "./messages/sideSection";
import type { MessageSchema } from "./messages/types";

export const englishCrmMessages = {
  resources: {
    companies: {
      name: "Company |||| Companies",
      forcedCaseName: "Company",
      fields: {
        name: "Company name",
        website: "Website",
        linkedin_url: "LinkedIn URL",
        phone_number: "Phone number",
        created_at: "Created at",
        nb_contacts: "Number of contacts",
        revenue: "Revenue",
        sector: "Sector",
        size: "Size",
        tax_identifier: "Tax Identifier",
        address: "Address",
        city: "City",
        zipcode: "Zip code",
        state_abbr: "State",
        country: "Country",
        description: "Description",
        context_links: "Context links",
        sales_id: "Account manager",
        company_type: "Type",
        vendor_arrangement: "Arrangement",
        vendor_name: "Vendor name",
        vendor_type: "Vendor type",
        vendor_company_id: "Vendor in the CRM",
        vendor_handles: "Handles",
        vendor_known: "What we know",
        vendor_source: "How we learned it",
        vendor_learned_on: "Date learned",
        vendor_recorded_by: "Recorded by",
      },
      empty: {
        description: "It seems your company list is empty.",
        title: "No companies found",
      },
      import: {
        title: "Import companies",
      },
      field_categories: {
        contact: "Contact details",
        additional_info: "Additional information",
        address: "Address",
        context: "Context",
      },
      action: {
        create: "Create Company",
        edit: "Edit company",
        show: "Show company",
      },
      added_on: "Added on %{date}",
      followed_by: "Followed by %{name}",
      followed_by_you: "Followed by you",
      sizes: {
        one_employee: "1 employee",
        two_to_nine_employees: "2-9 employees",
        ten_to_forty_nine_employees: "10-49 employees",
        fifty_to_two_hundred_forty_nine_employees: "50-249 employees",
        two_hundred_fifty_or_more_employees: "250 or more employees",
      },
      company_types: {
        provider: "Provider",
        rcm: "RCM company",
      },
      vendor_arrangements: {
        not_known: "Not known",
        in_house: "In house",
        outside_vendor: "Outside vendor",
      },
      vendor_types: {
        law_firm: "Law firm",
        rcm_company: "RCM company",
        billing_company: "Billing company",
        other: "Other",
      },
      vendor: {
        title: "Current vendor",
        description:
          "For our own context. Nothing is connected to this vendor.",
        learned_on: "Learned on %{date}",
        learned_on_by: "Learned on %{date} by %{name}",
        clear: "Clear vendor facts",
        clear_before_rcm:
          "Clear the vendor facts before changing this company to an RCM company.",
      },
      billing_links: {
        title: "Billing relationships",
        description:
          "Firms that bill for this account, and practices this account bills for.",
        loading: "Loading billing relationships",
        load_error: "Billing relationships could not be loaded.",
        billing_firms: "Billing / RCM firms",
        billing_firms_empty: "No billing or RCM firm is linked yet.",
        client_practices: "Client practices",
        client_practices_empty: "No client practice is linked yet.",
        direction: "Add as",
        billing_firm: "Billing / RCM firm",
        client_practice: "Client practice",
        select_company: "Select a company",
        search_company: "Search companies",
        companies_empty: "No company to link.",
        companies_error: "Companies could not be loaded.",
        link: "Link",
        unlink: "Unlink",
        unlink_company: "Unlink %{name}",
      },
      autocomplete: {
        create_error: "An error occurred while creating the company",
        create_item: "Create %{item}",
        create_label: "Start typing to create a new company",
      },
    },
    contacts: {
      name: "Contact |||| Contacts",
      forcedCaseName: "Contact",
      field_categories: {
        background_info: "Background info",
        personal_info: "Personal info",
      },
      fields: {
        first_name: "First name",
        last_name: "Last name",
        last_seen: "Last seen",
        title: "Title",
        company_id: "Company",
        email_jsonb: "Email addresses",
        email: "Email",
        phone_jsonb: "Phone numbers",
        phone_number: "Phone number",
        linkedin_url: "LinkedIn URL",
        background: "Background info (bio, how you met, etc)",
        has_newsletter: "Has newsletter",
        sales_id: "Account manager",
        gender: "Gender",
        avatar: "Picture",
      },
      action: {
        add: "Add contact",
        add_first: "Add your first contact",
        create: "Create contact",
        edit: "Edit contact",
        export_vcard: "Export to vCard",
        new: "New Contact",
        show: "Show contact",
      },
      autocomplete: {
        create_item: "Create %{item}",
        create_label: "Start typing to create a new contact",
      },
      background: {
        last_activity_on: "Last activity on %{date}",
        added_on: "Added on %{date}",
        status_none: "None",
      },
      position_at: "%{title} at",
      position_at_company: "%{title} at %{company}",
      empty: {
        description: "It seems your contact list is empty.",
        title: "No contacts found",
      },
      import: {
        title: "Import contacts",
      },
      inputs: {
        genders: {
          male: "He/Him",
          female: "She/Her",
          nonbinary: "They/Them",
        },
        personal_info_types: {
          work: "Work",
          home: "Home",
          other: "Other",
        },
      },
      list: {
        error_loading: "Error loading contacts",
      },
      show: {
        error_loading: "Error loading contact",
      },
      bulk_tag: {
        action: "Add tag",
        back: "Back to tags",
        create_description:
          "Create a new tag and apply it to the selected contacts.",
        description:
          "Choose an existing tag or create a new one for the selected contacts.",
        empty: "No tags yet. Create one to tag the selected contacts.",
        error: "Failed to add tag to contacts",
        removed:
          "Tag removed from %{smart_count} contact |||| Tag removed from %{smart_count} contacts",
        success:
          "Tag added to %{smart_count} contact |||| Tag added to %{smart_count} contacts",
        title: "Add tag to contacts",
      },
      merge: {
        action: "Merge with another contact",
        confirm: "Merge Contacts",
        current_contact: "Current Contact (will be deleted)",
        description: "Merge this contact with another one.",
        error: "Failed to merge contacts",
        merging: "Merging...",
        no_additional_data: "No additional data to merge",
        success: "Contacts merged successfully",
        target_contact: "Target Contact (will be kept)",
        title: "Merge Contact",
        warning_description:
          "All data will be transferred to the second contact. This action cannot be undone.",
        warning_title: "Warning: Destructive Operation",
        what_will_be_merged: "What will be merged:",
      },
      filters: {
        before_last_month: "Before last month",
        before_this_month: "Before this month",
        before_this_week: "Before this week",
        contactability: "Contactability",
        contactable: "Contactable",
        not_contactable: "Not contactable",
        practice: "Practice",
        specialty: "Specialty",
        managed_by_me: "Managed by me",
        this_week: "This week",
        today: "Today",
        tags: "Tags",
        tasks: "Tasks",
        unassigned: "Unassigned",
      },
      channels: {
        empty: "No email or phone number yet. You can save without one.",
        invalid: {
          email: "Enter a valid email address.",
          phone: "Enter a phone number of 7 to 20 digits.",
          company: "Choose a company before you add its shared channel.",
        },
        email: { add: "Add email", remove: "Remove email" },
        phone: { add: "Add phone", remove: "Remove phone" },
        saved: "Saved emails and phone numbers",
        scope: {
          label: "Type",
          direct: "Direct",
          shared: "Shared office",
        },
        to_add: "New emails and phone numbers",
      },
      conflict: {
        title:
          "Someone else changed this provider. Nothing was saved, and your input is still here.",
        loading: "Loading the latest values",
        load_error: "The latest values could not be loaded.",
        merged:
          "The fields you left alone now show the latest values. Check them, then save again.",
        both_changed:
          "You both changed these fields. Saving replaces these values with yours:",
        tags_added: "Tags added by someone else: %{tags}",
        tags_removed: "Tags removed by someone else: %{tags}",
        blank: "Blank",
      },
      outreach: {
        agent_session:
          "Agent sessions cannot contact people. A teammate has to do it.",
        checking: "Checking contact restrictions",
        empty: "No email or phone number on file.",
        load_error:
          "Contact restrictions could not be loaded, so the contact links are off.",
        practice_channels: "Shared by the practice",
        reach: "Reach",
        main_line: "Practice main line",
        read_by_several: "Read by several people",
        reasons: {
          requested: "Do not contact: this person asked not to be contacted.",
          dispute: "Do not contact: there is a dispute with this person.",
          legal: "Do not contact: there is a legal restriction.",
          source_flag: "Do not contact: flagged in the imported source.",
          unsubscribe:
            "Do not contact: this person unsubscribed from a campaign.",
        },
        channel: {
          channel_restricted:
            "Restricted: this address also reaches someone who must not be contacted.",
          channel_unreachable: "Retired or not usable for outreach.",
          unresolved_shared_address:
            "Unresolved shared address: a reply cannot be matched to one person.",
        },
        drafts: {
          title: "Outreach drafts",
          loading: "Loading outreach drafts",
          load_error: "Outreach drafts could not be loaded.",
          empty: "No outreach draft yet.",
          no_address:
            "Add an email address or phone number to compose a draft.",
          agent_session:
            "Agent sessions can prepare drafts, but cannot approve or send them.",
          compose: "Compose draft",
          edit: "Edit draft",
          edit_version: "Edit draft v%{version}",
          version: "v%{version}",
          version_label: "Version %{version}",
          open_in_approvals: "Open in Approvals",
          state: {
            pending: "Pending approval",
            approved: "Approved",
            rejected: "Rejected",
          },
          from: "From",
          from_loading: "Checking your inbox",
          from_error:
            "Your inbox could not be checked. You can still save this draft.",
          no_inbox: "No inbox is connected.",
          connect_google: "Connect Google",
          inbox_kept: "This draft keeps the inbox of its last version.",
          to: "To",
          address_missing:
            "This address is no longer available. Your text is kept while this window is open. Choose another address, or add one to the contact in another tab.",
          scope: {
            direct: "Direct",
            shared: "Shared by the practice",
          },
          subject: "Subject",
          body: "Message",
          other_recipients:
            "%{smart_count} other person is on this draft. |||| %{smart_count} other people are on this draft.",
          blocked_title: "Why delivery is blocked",
          blocks: {
            unchecked: "Contact restrictions are not confirmed.",
            pending: "Pending approval: a designated approver has to decide.",
            rejected: "Rejected: change the draft to ask for a new decision.",
            invalidated:
              "The approval of v%{version} no longer applies. This version needs a new decision.",
            delivery_off: "Delivery is off: drafts are saved, never sent.",
          },
          compose_help: "Write the draft, then review it before you save.",
          approved_help:
            "v%{version} is approved. Your changes become a new version that needs a new decision.",
          review: "Review draft",
          review_title: "Review exact draft",
          review_help: "Check the address and the text. Saving sends nothing.",
          back: "Back to editing",
          save: "Save draft",
          save_version: "Save as v%{version}",
          saved: "Draft saved as v%{version}",
        },
        draft_errors: {
          invalid:
            "Not saved: check each address, and remove patient or dispute details, quoted mail and attachments.",
          stale_revision:
            "Not saved: this draft has a newer version. Reload it before you edit it.",
          unchanged: "Not saved: the draft already has exactly this content.",
          not_found: "This draft no longer exists, or you cannot access it.",
          unknown: "The draft could not be saved. Try again.",
        },
      },
      prospects: {
        all: "All",
        call: "Call",
        clear_filters: "Clear search and filters",
        cohort: "Cohort",
        count: "%{smart_count} prospect |||| %{smart_count} prospects",
        email: "Email",
        priority: "Priority",
      },
    },
    deals: {
      name: "Deal |||| Deals",
      fields: {
        name: "Name",
        description: "Description",
        company_id: "Company",
        contact_ids: "Contacts",
        categories: "Categories",
        amount: "Yearly estimate",
        fee_percent: "Fee, % of wins",
        term_months: "Term",
        cases_per_month: "Cases a month",
        win_rate_percent: "Win rate (%)",
        average_award: "Average award",
        expected_closing_date: "Expected closing date",
        stage: "Stage",
        signed_on: "Signed on",
        signature_evidence: "Signature evidence",
        lost_reason: "Lost reason",
        onboarded_on: "Onboarded on",
        first_used_on: "First used on",
        sales_id: "Account manager",
      },
      action: {
        create: "Create deal",
      },
      archived: {
        action: "Archive",
        error: "Error: deal not archived",
        list_title: "Archived Deals",
        success: "Deal archived",
        title: "Archived Deal",
      },
      moved: {
        error: "Error: deal not moved",
        needs_evidence:
          "Deal not moved: open the deal, then use Mark won with a signature date and evidence, or Mark lost with a reason",
        not_allowed:
          "Deal not moved: a deal cannot return to an earlier stage or reopen after it closes",
      },
      unarchived: {
        action: "Send back to the board",
        error: "Error: deal not unarchived",
        success: "Deal unarchived",
      },
      updated: "Deal updated",
      empty: {
        before_create: "before creating a deal.",
        description: "It seems your deal list is empty.",
        title: "No deals found",
      },
      import: {
        title: "Import deals",
      },
      invalid_date: "Invalid date",
      validation: {
        whole_number: "Must be a whole number",
        two_decimals: "Use at most two decimals",
        estimate_refused:
          "Not saved: the fee and win rate must be from 0 to 100, the term at least one month, and no number can be negative.",
      },
      no_closing_date: "No closing date",
      deal_count: "%{smart_count} deal |||| %{smart_count} deals",
      partial_deal_count:
        "%{smart_count} deal shown |||| %{smart_count} deals shown",
      truncated:
        "Showing %{loaded} of %{total} deals. Stage counts and amounts cover only the deals shown. Filter the board to find the others.",
      load_error: "Deals could not be loaded.",
      stage_actions: {
        start_discussion: "Move to In discussion",
        mark_won: "Mark won",
        mark_lost: "Mark lost",
        signature_date: "Signature date",
        evidence_placeholder:
          "Where the signed agreement is kept. Leave out patient, claim and email details.",
        reason_placeholder:
          "A short reason. Leave out patient, claim and email details.",
        invalid_date: "Enter a date like Dec 30, 2026",
        future_date: "The signature date cannot be in the future",
        updated: "Stage updated",
        edit_help: "Change the stage from the deal page.",
        errors: {
          close_evidence:
            "Not saved: the date or text was not accepted. Use a signature date up to today, and a short text without patient, claim or email details.",
          stage_conflict:
            "Not saved: the stage has just changed. Reload the page to see it.",
          closed:
            "Not saved: this deal is already closed. Reload the page to see its current stage.",
          stage_transition:
            "Not saved: the deal cannot move to this stage. Reload the page to see its current stage.",
          not_found: "Not saved: this deal no longer exists.",
          unknown: "The stage could not be saved. Try again.",
        },
      },
      participants: {
        title: "Participants",
        empty: "No participants yet.",
        load_error: "Participants could not be loaded.",
        select_label: "Add someone from this practice",
        select_placeholder: "Select a contact",
        add: "Add participant",
        help: "If they already have their own open deal for this practice, it moves into this one.",
        nobody_left: "There is no one else to add from this practice.",
        added: "Participant added",
        errors: {
          move_required:
            "Not added: this contact has several open deals for this practice. Close or archive the extra ones first.",
          not_open:
            "Not added: one of the deals is closed or archived. Reload the page to see its current stage.",
          date_conflict:
            "Not added: the two deals have different onboarding or first-use dates.",
          already_moved:
            "Not added: this contact's own deal has just changed. Reload the page and try again.",
          unknown: "The participant could not be added. Try again.",
        },
      },
    },
    notes: {
      name: "Note |||| Notes",
      forcedCaseName: "Note",
      fields: {
        status: "Status",
        date: "Date",
        attachments: "Attachments",
        contact_id: "Contact",
        deal_id: "Deal",
      },
      action: {
        add: "Add note",
        add_first: "Add your first note",
        delete: "Delete note",
        edit: "Edit note",
        update: "Update note",
        add_this: "Add this note",
      },
      sheet: {
        create: "Create note",
        create_for: "Create note for %{name}",
        edit: "Edit note",
        edit_for: "Edit note for %{name}",
      },
      deleted: "Note deleted",
      empty: "No notes yet",
      author_added: "%{name} added a note",
      you_added: "You added a note",
      me: "Me",
      list: {
        error_loading: "Error loading notes",
      },
      note_for_contact: "Note for %{name}",
      stepper: {
        hint: "Go to a contact page and add a note",
      },
      added: "Note added",
      inputs: {
        add_note: "Add a note",
        options_hint: "(attach files, or change details)",
        show_options: "Show options",
      },
      actions: {
        attach_document: "Attach document",
      },
      validation: {
        note_or_attachment_required: "A note or an attachment is required",
      },
    },
    sales: {
      name: "User |||| Users",
      fields: {
        first_name: "First name",
        last_name: "Last name",
        email: "Email",
        secondary_email: "Secondary email",
        secondary_emails: "Secondary emails",
        administrator: "Admin",
        disabled: "Disabled",
      },
      create: {
        error: "An error occurred while creating the user.",
        success:
          "User created. They will soon receive an email to set their password.",
        title: "Create a new user",
      },
      edit: {
        error: "An error occurred. Please try again.",
        record_not_found: "Record not found",
        success: "User updated successfully",
        title: "Edit %{name}",
      },
      action: {
        new: "New user",
      },
    },
    tasks: {
      name: "Task |||| Tasks",
      forcedCaseName: "Task",
      fields: {
        text: "Description",
        due_date: "Due date",
        type: "Type",
        contact_id: "Contact",
        due_short: "due",
      },
      action: {
        add: "Add task",
        create: "Create task",
        edit: "Edit task",
      },
      actions: {
        postpone_next_week: "Postpone to next week",
        postpone_tomorrow: "Postpone to tomorrow",
        title: "task actions",
      },
      added: "Task added",
      deleted: "Task deleted successfully",
      dialog: {
        create: "Create task",
        create_for: "Create task for %{name}",
      },
      sheet: {
        edit: "Edit task",
        edit_for: "Edit task for %{name}",
      },
      empty: "No tasks yet",
      filters: {
        completed: "Completed",
        later: "Later",
        overdue: "Overdue",
        this_week: "This week",
        today: "Today",
        tomorrow: "Tomorrow",
        with_pending: "With pending tasks",
      },
      regarding_contact: "(Re: %{name})",
      updated: "Task updated",
    },
    tags: {
      name: "Tag |||| Tags",
      action: {
        add: "Add tag",
        create: "Create new tag",
      },
      dialog: {
        color: "Color",
        create_title: "Create a new tag",
        edit_title: "Edit tag",
        name_label: "Tag name",
        name_placeholder: "Enter tag name",
      },
      empty: "No tags yet.",
    },
  },
  crm: {
    ...areaMessagesEn,
    sideSection: sideSectionMessages.en,
    action: {
      reset_password: "Reset Password",
    },
    auth: {
      ...accessMessages.en,
      access_denied:
        "This account can't sign in. Check your email and password, or ask an administrator for an invitation.",
      access_removed: "Your access to this CRM has been removed.",
      first_name: "First name",
      last_name: "Last name",
      confirm_password: "Confirm password",
      confirmation_required:
        "Please follow the link we just sent you by email to confirm your account.",
      recovery_email_sent:
        "If you're a registered user, you should receive a password recovery email shortly.",
      google_refused:
        "This Google account can't sign in. Use your invited aut0.io account, or ask an administrator for an invitation.",
      sign_in_failed: "Failed to log in.",
      sign_in_google: "Sign in with Google",
      sign_in_google_workspace: "Sign in with Google Workplace",
      signup: {
        create_account: "Create account",
        create_first_user:
          "Create the first user account to complete the setup.",
        creating: "Creating...",
        initial_user_created: "Initial user successfully created",
      },
      welcome_title: "Welcome to aut0 CRM",
    },
    common: {
      account_manager: "Account manager",
      activity: "Activity",
      added: "added",
      details: "Details",
      last_activity_with_date: "last activity %{date}",
      load_more: "Load more",
      misc: "Misc",
      past: "Past",
      read_more: "Read more",
      retry: "Retry",
      show_less: "Show less",
      copied: "Copied!",
      copy: "Copy",
      loading: "Loading...",
      me: "Me",
      task_count: "%{smart_count} task |||| %{smart_count} tasks",
    },
    changelog: {
      title: "Changelog",
    },
    activity: {
      ...activityMessages.en,
      added_company: "%{name} added company",
      you_added_company: "You added company",
      added_contact: "%{name} added",
      you_added_contact: "You added",
      added_note: "%{name} added a note about",
      you_added_note: "You added a note about",
      added_note_about_deal: "%{name} added a note about deal",
      you_added_note_about_deal: "You added a note about deal",
      added_deal: "%{name} added deal",
      you_added_deal: "You added deal",
      at_company: "at",
      to: "to",
      load_more: "Load more activity",
    },
    dashboard: {
      deals_pipeline: "Deals Pipeline",
      latest_activity_error: "Error loading latest activity",
      latest_notes: "My Latest Notes",
      latest_notes_added_ago: "added %{timeAgo}",
      stepper: {
        install: "Install aut0 CRM",
        progress: "%{step}/3 done",
        whats_next: "What's next?",
      },
    },
    data_import: {
      button: "Import CSV",
      complete:
        "Import complete. Imported %{importCount} records, with %{errorCount} errors",
      csv_file: "CSV File",
      error:
        "Failed to import this file, please make sure you provided a valid CSV file.",
      in_progress: "Import in progress…",
      progress:
        "Imported %{importCount} / %{rowCount} records, with %{errorCount} errors.",
      remaining_time: "Estimated remaining time:",
      resource: "Resource",
      sample_download: "Download CSV sample",
      sample_hint: "Here is a sample CSV file you can use as a template",
      start: "Start import",
      stop: "Stop import",
      stopped:
        "Import stopped. Imported %{importCount} records, with %{errorCount} errors",
      title: "Import data",
    },
    header: {
      import_data: "Import data",
    },
    search: {
      title: "Search",
      placeholder: "Search contacts, companies, deals, tasks and notes...",
      hint: "Type at least %{min} characters to search",
      recent_contacts: "Recently viewed",
      empty: "No result found",
      error: "Search is unavailable right now. Please try again.",
      untitled_result: "(no title)",
      show_more: "Show more",
      groups: {
        contacts: "Contacts",
        companies: "Companies",
        deals: "Deals",
        tasks: "Tasks",
        contact_notes: "Contact notes",
        deal_notes: "Deal notes",
      },
    },
    image_editor: {
      change: "Change",
      drop_hint: "Drop a file to upload, or click to select it.",
      title: "Upload and resize image",
      update_image: "Update Image",
    },
    import: {
      action: {
        download_error_report: "Download the error report",
        import: "Import",
        import_another: "Import another file",
      },
      error: {
        unable: "Unable to import this file.",
      },
      idle: {
        description_1:
          "You can import sales, companies, contacts, companies, notes, and tasks.",
        description_2:
          "Data must be in a JSON file matching the following sample:",
        csv: "You can also import contacts, companies or deals from a CSV file.",
      },
      status: {
        all_success: "All records were imported successfully.",
        complete: "Import complete.",
        failed: "Failed",
        imported: "Imported",
        in_progress:
          "Import in progress, please don't navigate away from this page.",
        some_failed: "Some records were not imported.",
        table_caption: "Import status",
      },
      title: "Import from JSON",
    },
    settings: {
      access: {
        active: "Active",
        admin: "Admin",
        approver: "Approver",
        description:
          "People who can sign in to this workspace, and what they can do.",
        empty: "No members yet.",
        errors: {
          config_invalid:
            "Invitations are not set up on this server. Ask an administrator to check its configuration.",
          human_required: "Only people can view workspace members.",
          invalid_input: "Enter a valid email address.",
          invite: "The invitation failed. Try again.",
          invite_domain_not_allowed:
            "Only example.invalid addresses can be invited while invitation delivery is off.",
          load: "Workspace members could not be loaded.",
          revoke: "Access was not revoked. Try again.",
        },
        invite: "Invite",
        invite_success: "%{name} has been invited",
        invite_title: "Invite a member",
        invited: "Invited",
        loading: "Loading workspace members",
        revoke: "Revoke",
        revoke_member: "Revoke %{name}",
        revoke_success: "Access revoked for %{name}",
        revoked: "Revoked",
      },
      about: "About",
      companies: {
        sectors: "Sectors",
      },
      dark_mode_logo: "Dark Mode Logo",
      deals: {
        categories: "Categories",
        currency: "Currency",
        pipeline_help:
          "Select which deal stages should count as pipeline deals.",
        pipeline_statuses: "Pipeline Statuses",
        stages: "Stages",
      },
      google: {
        connect: "Connect",
        connect_account: "Connect %{account}",
        connect_success: "%{account} is connected",
        completing: "Finishing the Google connection",
        description:
          "Google accounts this workspace can read. Access through them is read-only.",
        disconnect: "Disconnect",
        disconnect_account: "Disconnect %{account}",
        disconnect_success: "%{account} is disconnected",
        disconnect_unconfirmed:
          "%{account} is disconnected here, but Google did not confirm it. Remove the access in the Google account too.",
        empty: "No Google accounts are designated for this workspace.",
        errors: {
          access_denied:
            "Google access was not granted. Nothing was connected.",
          account_conflict:
            "This Google identity does not match the one already connected. Disconnect that account first.",
          account_mismatch:
            "Consent came from a different or unverified Google account. Sign in to Google with the listed account.",
          account_owned_elsewhere:
            "Someone else connected this Google account. They must disconnect it first.",
          account_not_designated:
            "This Google account is not designated for this workspace.",
          approval_forbidden: "Only approvers can change Google connections.",
          capability_missing:
            "This Google account did not allow this access. Reconnect it and allow the access.",
          complete: "The Google connection was not completed. Try again.",
          config_invalid:
            "Google connections are not set up on this server. Ask an administrator to check its configuration.",
          connection_missing: "This Google account is not connected.",
          consent_expired:
            "This consent request has expired or was already used. Start again.",
          disconnect: "The account was not disconnected. Try again.",
          human_required: "Only people can view Google connections.",
          load: "Google connections could not be loaded.",
          offline_access_missing:
            "Google did not grant lasting access. Start again and allow the access.",
          provider_error: "Google could not complete the request. Try again.",
          scopes_unexpected:
            "Google did not grant exactly the read-only access that was requested. Start again.",
          start: "The Google consent page could not be opened. Try again.",
          state_actor_mismatch:
            "Someone else started this consent request. Start your own.",
        },
        loading: "Loading Google connections",
        reconnect: "Reconnect",
        reconnect_account: "Reconnect %{account}",
        reconnect_reasons: {
          credential_missing: "The saved access is missing.",
          provider_revoked: "Google revoked the access.",
          scopes_changed: "The granted access has changed.",
        },
        scopes: {
          calendar: "Calendar read-only",
          gmail: "Gmail read-only",
          other: "Unrecognized access",
        },
        sources: {
          calendar: "Calendar sync",
          gmail: "Gmail sync",
        },
        status: {
          connected: "Connected",
          disconnected: "Disconnected",
          not_connected: "Not connected",
          partly_connected: "Partly connected",
          reconnect_needed: "Reconnect needed",
        },
        sync: {
          backoff: "Waiting to retry",
          idle: "Synced",
          last_synced: "Last synced",
          not_synced: "Not synced yet",
          reconnect_required: "Stopped",
          resync_required: "Full sync needed",
          running: "Syncing",
        },
        sync_errors: {
          access_revoked: "access was revoked",
          cursor_expired: "the last position expired",
          disconnected: "the account was disconnected",
          processing_failed: "some items could not be processed",
          provider_unavailable: "Google was unavailable",
          rate_limited: "Google limited the requests",
        },
      },
      light_mode_logo: "Light Mode Logo",
      notes: {
        statuses: "Statuses",
      },
      reset_defaults: "Reset to Defaults",
      save_error: "Failed to save configuration",
      saved: "Configuration saved successfully",
      saving: "Saving...",
      tasks: {
        types: "Types",
      },
      preferences: "Preferences",
      title: "Settings",
      app_title: "App Title",
      sections: {
        access: "Access",
        branding: "Branding",
        google_connections: "Google connections",
      },
      validation: {
        duplicate: "Duplicate %{display_name}: %{items}",
        in_use:
          "Cannot remove %{display_name} that are still used by deals: %{items}",
        validating: "Validating\u2026",
        entities: {
          categories: "categories",
          stages: "stages",
        },
      },
    },
    theme: {
      dark: "Dark",
      label: "Theme",
      light: "Light",
      system: "System",
    },
    language: "Language",
    navigation: {
      label: "CRM navigation",
    },
    profile: {
      add_secondary_email: "Add an email",
      email_taken: "%{email} is already used by another user",
      no_secondary_emails: "None",
      secondary_email_invalid: "%{email} is not a valid email address",
      secondary_email_is_primary: "%{email} is already your main address",
      secondary_email_taken: "%{email} is already used by another user",
      too_many_secondary_emails:
        "You cannot add more than 10 secondary email addresses",
      secondary_emails_help:
        "Other addresses you send emails from. Leave one empty to remove it.",
      inbound: {
        description:
          "You can start sending emails to your server's inbound email address, e.g. by adding it to the %{field} field. aut0 CRM will process the emails and add notes to the corresponding contacts.",
        title: "Inbound email",
      },
      mcp: {
        title: "MCP Server",
        description:
          "Use this URL to connect your AI assistant to your CRM data via the Model Context Protocol (MCP).",
      },
      password: {
        change: "Change password",
      },
      password_reset_sent:
        "A reset password email has been sent to your email address",
      record_not_found: "Record not found",
      title: "Profile",
      updated: "Your profile has been updated",
      update_error: "An error occurred. Please try again",
    },
    validation: {
      invalid_url: "Must be a valid URL",
      invalid_linkedin_url: "URL must be from linkedin.com",
    },
  },
} as const;

type DeepPartial<T> = {
  [K in keyof T]?: T[K] extends Record<string, unknown>
    ? DeepPartial<T[K]>
    : T[K];
};

export type CrmMessages = MessageSchema<typeof englishCrmMessages>;
export type PartialCrmMessages = DeepPartial<CrmMessages>;
