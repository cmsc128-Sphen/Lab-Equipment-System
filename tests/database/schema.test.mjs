import test from 'node:test'

import assert from 'node:assert/strict'

import { readFile, readdir } from 'node:fs/promises'

import { PGlite } from '@electric-sql/pglite'

async function sql(path) {
    return readFile(new URL(`../../${path}`, import.meta.url), 'utf8')
}

test('database migrations and workflow contracts pass on an isolated Postgres database', async (context) => {
    const database = new PGlite()

    try {
        // Supabase provides Auth in production. Only its required tables and identity helper are stubbed here.
        await database.exec(`
            create role anon;
            create role authenticated;
            create role service_role bypassrls;
            create schema auth;
            create table auth.users (
                id uuid primary key,
                email text,
                email_confirmed_at timestamptz,
                banned_until timestamptz,
                is_anonymous boolean default false,
                raw_user_meta_data jsonb default '{}'
            );
            create function auth.uid() returns uuid language sql stable as
                $$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
            grant usage on schema auth to authenticated;
            grant execute on function auth.uid() to authenticated;
        `)

        // These foundation scripts predate the versioned migration directory.
        for (const path of ['database/schema.sql', 'database/student-bookings.sql', 'database/admin-bookings.sql']) {
            await database.exec(await sql(path))
        }

        const migrations = (await readdir(new URL('../../supabase/migrations/', import.meta.url)))
            .filter((file) => file.endsWith('.sql')).sort()

        for (const migration of migrations) {
            if (migration === '20261202145849_verified_registration_claims.sql') {
                // Exercise the real migration against old unverified profiles, including one with historical references.
                await database.exec(await sql('database/fixtures/registration-legacy.sql'))
            }

            await context.test(`migration ${migration}`, async () => {
                await database.exec(await sql(`supabase/migrations/${migration}`))
            })
        }

        // Older booking tests expect named demo fixtures; these exist only in this disposable database.
        await database.exec(`
            insert into auth.users(id,email,email_confirmed_at,raw_user_meta_data)
            select id, id_number || '@up.edu.ph', now(),
                jsonb_build_object('id_number',id_number,'first_name','Test','last_name','Account')
            from (values
                ('10000000-0000-4000-8000-000000000001'::uuid,'MOCK-STUDENT-001'),
                ('10000000-0000-4000-8000-000000000002'::uuid,'MOCK-ADMIN-001')
            ) as fixtures(id,id_number);
            update public.profiles set role='admin' where id_number='MOCK-ADMIN-001';
            insert into public.categories(id,name,type) values('test-equipment','Equipment','equipment');
            insert into public.items(code,name,type,category_id,unit,return_policy,total,available)
            values('TEST-BEAKER','Test beaker','equipment','test-equipment','pcs','reusable',10000,10000),
                  ('TEST-FLASK','Test flask','equipment','test-equipment','pcs','reusable',10000,10000);
        `)

        const checks = (await readdir(new URL('../../database/tests/', import.meta.url)))
            .filter((file) => file.endsWith('.sql')).sort()

        for (const check of checks) {
            await context.test(`SQL contract ${check}`, async () => {
                try {
                    await database.exec(await sql(`database/tests/${check}`))
                } finally {
                    // Recover the connection after a failed SQL assertion before running another file.
                    await database.exec('rollback; reset role;')
                }
            })
        }

        await context.test('public inventory, lifecycle and identity RPCs remain invokers and anonymous execution stays revoked', async () => {
            const result = await database.query(`
                select p.proname,p.prosecdef,has_function_privilege('anon',p.oid,'execute') as anonymous
                from pg_proc p join pg_namespace n on n.oid=p.pronamespace
                where n.nspname='public' and p.proname in (
                    'create_inventory_item','adjust_inventory_stock','update_inventory_item_details',
                    'checkout_booking','submit_return_request','record_booking_return',
                    'registration_recovery','complete_registration','set_inventory_active'
                )
            `)

            assert.equal(result.rows.length, 9)

            for (const row of result.rows) {
                assert.equal(row.prosecdef, false, row.proname)

                assert.equal(row.anonymous, false, row.proname)
            }
        })
    } finally {
        await database.close()
    }
})
