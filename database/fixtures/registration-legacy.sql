-- Isolated test fixtures inserted immediately before S4-01 changes the old provisioning trigger.
insert into auth.users(id,email,email_confirmed_at,raw_user_meta_data)
select id, label || '@up.edu.ph', case when verified then now() else null end,
    jsonb_build_object('id_number', label, 'first_name', 'Legacy', 'last_name', 'Student')
from (values
    ('90000000-0000-4000-8000-000000000001'::uuid,'LEGACY-PENDING-ID',false),
    ('90000000-0000-4000-8000-000000000002'::uuid,'LEGACY-DISABLED-ID',false),
    ('90000000-0000-4000-8000-000000000003'::uuid,'LEGACY-VERIFIED-ID',true),
    ('90000000-0000-4000-8000-000000000004'::uuid,'LEGACY-STAFF-ID',false),
    ('90000000-0000-4000-8000-000000000006'::uuid,'LEGACY-LATER-DISABLED-ID',false)
) as legacy(id,label,verified);

update public.profiles set is_active = false where id_number='LEGACY-DISABLED-ID';
update public.profiles set role='admin' where id_number='LEGACY-STAFF-ID';

-- Preserve a historical reference to an unverified profile instead of deleting either row.
insert into public.requests(id,requester_id,requester_snapshot,subject,purpose,borrow_date,return_date,submission_key)
values ('90000000-0000-4000-8000-000000000005','90000000-0000-4000-8000-000000000001',
    '{"id_number":"LEGACY-PENDING-ID","name":"Legacy Student","email":"legacy@up.edu.ph","requester_type":"undergraduate"}', 'Legacy history', 'Migration test',
    current_date,current_date,gen_random_uuid());
