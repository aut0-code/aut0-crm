create or replace function crm_private.is_sales_summary(p_summary text)
returns boolean
language sql
immutable
set search_path = ''
as $$
  select p_summary ~ '\S'
    and length(p_summary) <= 500
    and p_summary !~ '(?<![\w+/-])(?=[\w+/-]*[A-Z])(?=[\w+/-]*[a-z])(?=[\w+/-]*[\d+/])[\w+/-]{64}'
    and not exists (
      select 1
      from (values (
        '(jan(uary)?|feb(ruary)?|mar(ch)?|apr(il)?|may|june?|july?|aug(ust)?|sept?(ember)?|oct(ober)?|nov(ember)?|dec(ember)?)',
        '\d{1,2}(st|nd|rd|th)?',
        regexp_replace(btrim('
          about access after agreed agreement appointment asked at balance before begin billing
          booked by call called canceled care check clinic communication confirmed contract
          coordinator coverage data demo due education eligibility engagement enrollment estimate
          experience facing feedback financial flow follow for form friday go-live group insurance
          intake invoice kickoff kiosk launch list live load meeting meets message met migration
          monday moved next notice office on onboarding open outreach packet panel payment pilot
          portal postponed practice pricing program project proposal ready recall referral
          registration relations reminder renewal replied report rescheduled retention review
          rollout said satisfaction saturday scheduled scheduling service session signed since
          software start started statement step success sunday support survey system team thursday
          to today tomorrow training tuesday until update visit volume walkthrough wants wednesday
          week with workflow
          appointments calls clinics contracts enrollments estimates forms intakes invoices meetings payments
          portals programs referrals registrations reminders renewals reports reviews statements surveys
          systems trainings updates visits workflows
        ', E' \n'), '\s+', '|', 'g')
      )) as part(month, day, work_word)
      cross join lateral (values (
        '(?<!\d)(' || part.day || '[\s.,/-]+(of\s+)?(\d{1,2}|' || part.month || ')[\s.,/-]+<year>'
        || '|' || part.month || '[\s.,/-]+' || part.day || '[\s.,/-]+<year>'
        || '|<year>([./-]\d{1,2}[./-]|[\s.,/-]+' || part.month || '[\s.,/-]+)' || part.day
        || '|\d{1,2}[./-]\d{1,2}[./-]<short_year>)(?!\d)',
        '(?!([^\s\d]+\s+){0,<last_word>}[^\s\da-z]*(' || part.work_word || ')(?![a-z]))[^\s\d.,;()\[-]'
      )) as template(full_date, name_start)
      -- Anywhere near a patient, a full date up to 2024 is read as a birth date. Later ones can be scheduling
      -- dates, and so can two-digit years from 25 to 29. Right next to "patient" and a name, a full date of any
      -- year is read as a birth date. Words are read as a name unless one of them is a work word. In brackets, or
      -- after the date, only the first word counts, because a surname can be a work word. Plurals are listed one
      -- by one, because some, such as "Weeks", are surnames.
      cross join lateral (values (
        replace(replace(template.full_date, '<year>', '(19\d{2}|20[01]\d|202[0-4])'), '<short_year>', '([013-9]\d|2[0-4])'),
        replace(replace(template.full_date, '<year>', '(19|20)\d{2}'), '<short_year>', '\d{2}')
      )) as dates(past_date, any_date)
      cross join lateral unnest(array[
        '(?<![a-z])(MRN|D[\s._/-]{0,3}O[\s._/-]{0,3}B|SSN|date[\s._/-]{0,3}of[\s._/-]{0,3}birth|birth[\s_-]?dates?|medical record (number|no))(?![a-z])',
        '(?<![a-z])patient(''s)?[\s_-]*(id|name|mrn|dob|record|chart)(?![a-z])',
        '(?<![a-z])((patient|pt)\s*[:#=]\s*\S|patients\s*[:#=]\s*[a-z])',
        '(?<![a-z])(born|birth[\s_-]?day)[\s:#=,(-]*((on|is|was|the)\s+){0,2}(\d{1,4}(st|nd|rd|th)?[\s./-]+(of\s+)?[a-z\d]{1,9}[\s.,/-]+\d{2,4}|[a-z]{3,9}\.?\s+\d{1,2}(st|nd|rd|th)?,?\s+\d{2,4})(?!\d)',
        '(?<![a-z])(patient|pt)(?![a-z]).{0,80}((?<![a-z])born(?![a-z])|(?<!\d)(\d{1,2}(st|nd|rd|th)?[\s./-]+(of\s+)?[a-z\d]{1,9}[\s.,/-]+19\d{2}|19\d{2}[./-]\d{1,2}[./-]\d{1,2}|[a-z]{3,9}\.?\s+\d{1,2}(st|nd|rd|th)?,?\s+19\d{2})(?!\d))',
        '(?<![a-z])(born|birth[\s_-]?day)[\s:#=,(-]*((on|is|was|the)\s+){0,2}(' || part.month || '[\s.,/-]+' || part.day
        || '[\s.,/-]+\d{2,4}|\d{4}[\s.,/-]+(\d{1,2}|' || part.month || ')[\s.,/-]+' || part.day || ')(?!\d)',
        '(?<![a-z])(patient|pt)(?![a-z]).{0,80}' || dates.past_date,
        dates.past_date || '.{0,80}(?<![a-z])(patient|pt)(?![a-z])',
        '(?<![a-z])(patient|pt)(?![a-z])[\s.,;-]*\s' || replace(template.name_start, '<last_word>', '5')
        || '[^\s\d]*(\s+[^\s\d]+){0,5}\s*' || dates.any_date,
        '(?<![a-z])(patient|pt)(?![a-z])[\s.,;-]*\s' || replace(template.name_start, '<last_word>', '0')
        || '[^\s\d]*(\s+[^\s\d]+){0,5}\s*[(\[]\s*' || dates.any_date,
        dates.any_date || '[\s.,;:)\]-]+(patient|pt)(?![a-z])[\s.,;-]*\s' || replace(template.name_start, '<last_word>', '0'),
        '(?<![a-z])(ICD[- ]?(9|10)(-(CM|PCS))?|diagnosis|dx)( codes?)?(\s*[:#=]\s*\S|\s+[a-z]\d{2})',
        '(?<![a-z])(claim|dispute|appeal|idr|arbitration|eob|denial)([\s_-]*[:#=]\s*|[\s_-]+(id|no\.?|number|code|case|ref(erence)?)(?![a-z])[\s:#=]*)\S{0,40}\d',
        '(?<![a-z])(claim|dispute|appeal|idr|arbitration|eob|denial)[\s_-]+([a-z]{1,5}-?)?\d{4}',
        '(?<![a-z])(claim|dispute|appeal|idr|arbitration|eob|denial)[\s_-]*id(?![a-z])',
        '(?<![a-z])(claim|dispute|appeal|idr|arbitration|eob|denial)([\s_-]+(no|number|code|case|ref(erence)?|details?|reason|amount|status|outcome)\.?){1,3}\s*[:#=]\s*\S',
        '(?n)^[ \t]*(claim|dispute|appeal|denial)\s*[:#=]\s*\S',
        '(?n)^[ \t*]*(from|to|cc|bcc|subject|sender|reply-to|in-reply-to|references|message-id|return-path|delivered-to|received|mime-version|(content|x|arc|list|resent|dkim)-[a-z\d-]+)[ \t*]*:',
        '(?n)^[ \t*]*date[ \t*]*:[ \t*]*([a-z]{3},\s*)?\d{1,2}\s+[a-z]{3}\s+\d{4}',
        'data:[^,\s]{0,100};base64,',
        '\S\.(pdf|docx?|xlsx?|pptx?|csv|png|jpe?g|gif|tiff?|eml|msg|zip)(?![a-z\d])',
        '(?<![a-z])((see|find) attached(?![a-z])|attachments?\s*:)',
        '(?n)^[ \t\v\f\u0085\u00a0\u00ad\u1680\u180e\u2000-\u200f\u2028-\u202f\u205f-\u206f\u2800\u3000\ufeff]*>',
        '(?<![a-z])On[\s\u0085\u00a0\u00ad\u1680\u180e\u2000-\u200f\u2028-\u202f\u205f-\u206f\u2800\u3000\ufeff].{1,200}[\s\u0085\u00a0\u00ad\u1680\u180e\u2000-\u200f\u2028-\u202f\u205f-\u206f\u2800\u3000\ufeff]wrote:',
        '--[ \t]*original message|forwarded message',
        'unsubscribe|out of office|automatic reply|auto-?reply|mailer-daemon|delivery status notification'
      ]) as forbidden(pattern)
      where translate(p_summary, E'\r\u2028\u2029', E'\n\n\n') ~* forbidden.pattern
    );
$$;
