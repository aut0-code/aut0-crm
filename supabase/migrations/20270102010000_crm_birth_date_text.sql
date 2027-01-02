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
        '(19\d{2}|20[01]\d|202[0-4])',
        '\d{1,2}(st|nd|rd|th)?'
      )) as part(month, past_year, day)
      -- A full date up to 2024 next to a patient is read as a birth date. Later ones are scheduling dates, and
      -- so are two-digit years from 25 to 29.
      cross join lateral (values (
        '(?<!\d)(' || part.day || '[\s.,/-]+(of\s+)?(\d{1,2}|' || part.month || ')[\s.,/-]+' || part.past_year
        || '|' || part.month || '[\s.,/-]+' || part.day || '[\s.,/-]+' || part.past_year
        || '|' || part.past_year || '([./-]\d{1,2}[./-]|[\s.,/-]+' || part.month || '[\s.,/-]+)' || part.day
        || '|\d{1,2}[./-]\d{1,2}[./-]([013-9]\d|2[0-4]))(?!\d)'
      )) as past(full_date)
      cross join lateral unnest(array[
        '(?<![a-z])(MRN|D[\s._/-]{0,3}O[\s._/-]{0,3}B|SSN|date[\s._/-]{0,3}of[\s._/-]{0,3}birth|birth[\s_-]?dates?|medical record (number|no))(?![a-z])',
        '(?<![a-z])patient(''s)?[\s_-]*(id|name|mrn|dob|record|chart)(?![a-z])',
        '(?<![a-z])((patient|pt)\s*[:#=]\s*\S|patients\s*[:#=]\s*[a-z])',
        '(?<![a-z])(born|birth[\s_-]?day)[\s:#=,(-]*((on|is|was|the)\s+){0,2}(\d{1,4}(st|nd|rd|th)?[\s./-]+(of\s+)?[a-z\d]{1,9}[\s.,/-]+\d{2,4}|[a-z]{3,9}\.?\s+\d{1,2}(st|nd|rd|th)?,?\s+\d{2,4})(?!\d)',
        '(?<![a-z])(patient|pt)(?![a-z]).{0,80}((?<![a-z])born(?![a-z])|(?<!\d)(\d{1,2}(st|nd|rd|th)?[\s./-]+(of\s+)?[a-z\d]{1,9}[\s.,/-]+19\d{2}|19\d{2}[./-]\d{1,2}[./-]\d{1,2}|[a-z]{3,9}\.?\s+\d{1,2}(st|nd|rd|th)?,?\s+19\d{2})(?!\d))',
        '(?<![a-z])(born|birth[\s_-]?day)[\s:#=,(-]*((on|is|was|the)\s+){0,2}(' || part.month || '[\s.,/-]+' || part.day
        || '[\s.,/-]+\d{2,4}|\d{4}[\s.,/-]+(\d{1,2}|' || part.month || ')[\s.,/-]+' || part.day || ')(?!\d)',
        '(?<![a-z])(patient|pt)(?![a-z]).{0,80}' || past.full_date,
        past.full_date || '.{0,80}(?<![a-z])(patient|pt)(?![a-z])',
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
        '(?n)^[ \t]*>',
        '(?<![a-z])On\s.{1,200}\swrote:',
        '--[ \t]*original message|forwarded message',
        'unsubscribe|out of office|automatic reply|auto-?reply|mailer-daemon|delivery status notification'
      ]) as forbidden(pattern)
      where p_summary ~* forbidden.pattern
    );
$$;
