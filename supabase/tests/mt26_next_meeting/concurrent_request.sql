-- Executed in two independent disposable PostgreSQL sessions.
begin;
set local role authenticated;
select set_config('request.jwt.claim.sub','44444444-4444-4444-8444-444444444444',true);
select public.convay_create_next_meeting('MTG-LEGACY',1,'concurrent-request',
  '{"meeting_title":"Concurrent","committee":"Board","meeting_type":"Regular","meeting_date":"2027-01-20","start_time":"10:00","end_time":"12:00","time_zone":"UTC","mode":"Physical"}'::jsonb)->>'new_meeting_id';
commit;
