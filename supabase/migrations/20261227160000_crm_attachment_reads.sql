-- The bucket is public, so a listed object name is enough to fetch the file.
alter policy "Attachments 1mt4rzk_0" on storage.objects using (bucket_id = 'attachments' and (select public.is_active_sale()));
