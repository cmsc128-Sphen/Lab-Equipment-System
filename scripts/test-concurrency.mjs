import assert from 'node:assert/strict'

import { spawn } from 'node:child_process'

import { randomUUID } from 'node:crypto'

import { readFile, readdir } from 'node:fs/promises'

import { fileURLToPath } from 'node:url'

process.chdir(fileURLToPath(new URL('..', import.meta.url)))

const container = `les-contract-test-${randomUUID()}`

const student = '00000000-0000-4000-8000-000000000001'

const staff = '00000000-0000-4000-8000-000000000002'

const aide = '00000000-0000-4000-8000-000000000003'

const secondStudent = '00000000-0000-4000-8000-000000000004'

const borrower = '00000000-0000-4000-8000-000000000005'

const itemId = '00000000-0000-4000-8000-000000000010'

function docker(args, input = '') {
    return new Promise((resolve, reject) => {
        const child = spawn('docker', args, { stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true })

        let output = ''

        let errors = ''

        child.stdout.on('data', (chunk) => { output += chunk })

        child.stderr.on('data', (chunk) => { errors += chunk })

        child.once('error', reject)

        child.once('exit', (code) => code === 0 ? resolve(output.trim()) : reject(new Error(errors.trim() || `Docker exited ${code}`)))

        child.stdin.on('error', () => {})

        child.stdin.end(input)
    })
}

function sql(source) {
    return docker(['exec', '-i', container, 'psql', '-h', '127.0.0.1', '-X', '-qAt', '-v', 'ON_ERROR_STOP=1', '-U', 'postgres'], source)
}

function authenticated(actor, expression) {
    return sql(`begin; set local lock_timeout='10s'; set local statement_timeout='15s';
        set local role authenticated; set local request.jwt.claim.sub='${actor}';
        select ${expression}; commit;`)
}

function json(value) {
    return `'${JSON.stringify(value).replaceAll("'", "''")}'::jsonb`
}

async function row(query) {
    return JSON.parse(await sql(`select row_to_json(result) from (${query}) result;`))
}

async function oneWinner(first, second, expectedErrors) {
    const outcomes = await Promise.allSettled([first, second])

    assert.equal(outcomes.filter((outcome) => outcome.status === 'fulfilled').length, 1)

    const failed = outcomes.find((outcome) => outcome.status === 'rejected')

    assert.ok(expectedErrors.some((code) => failed.reason.message.includes(code)), failed.reason.message)

    return outcomes
}

async function pickedBooking(index) {
    const booking = await row(`select id, updated_at from requests where subject='Race ${index}'`)

    const line = await row(`select id from request_items where request_id='${booking.id}'`)

    await authenticated(staff, `public.checkout_booking('${booking.id}','${randomUUID()}','${booking.updated_at}',
        ${json([{ requestItemId: line.id, quantity: 500 }])},'Verified physical handover')`)

    const current = await row(`select id, updated_at from requests where id='${booking.id}'`)

    return { booking: current, line }
}

async function handover(actor, booking, line, { good = 500, damaged = 0, notes = '', operationId = randomUUID() } = {}) {
    return JSON.parse(await authenticated(actor, `public.record_booking_return('${booking.id}','${operationId}',
        '${booking.updated_at}',${json([{ requestItemId: line.id, good, damaged, notes }])},'Verified physical return')`))
}

let started = false

try {
    // INFO before creating a disposable, network-isolated PostgreSQL; no project env files are read.
    console.log('[INFO] concurrency.starting database=disposable_postgres17 network=none')

    await docker(['run', '--rm', '--detach', '--network', 'none', '--name', container,
        '-e', 'POSTGRES_HOST_AUTH_METHOD=trust', 'postgres:17-alpine'])

    started = true

    let ready = false

    for (let attempt = 0; attempt < 60; attempt += 1) {
        try {
            // The image's temporary bootstrap server has no TCP listener; wait for the final server.
            await docker(['exec', container, 'pg_isready', '-h', '127.0.0.1', '-U', 'postgres'])

            ready = true

            break
        } catch {
            await new Promise((resolve) => setTimeout(resolve, 500))
        }
    }

    if (!ready) throw new Error('Disposable PostgreSQL did not become ready')

    await sql(`create role anon; create role authenticated; create role service_role bypassrls;
        create schema auth;
        create table auth.users(id uuid primary key,email text,email_confirmed_at timestamptz,
            banned_until timestamptz,is_anonymous boolean default false,raw_user_meta_data jsonb default '{}');
        create function auth.uid() returns uuid language sql stable as
            $$ select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid $$;
        grant usage on schema auth to authenticated;
        grant execute on function auth.uid() to authenticated;`)

    const foundations = ['database/schema.sql', 'database/student-bookings.sql', 'database/admin-bookings.sql']

    const migrations = (await readdir('supabase/migrations')).filter((file) => file.endsWith('.sql')).sort()

    for (const file of [...foundations, ...migrations.map((file) => `supabase/migrations/${file}`)]) {
        await sql(await readFile(file, 'utf8'))
    }

    await sql(`insert into auth.users(id,email,email_confirmed_at,raw_user_meta_data)
        select identity_id,identity_id||'@up.edu.ph',now(),jsonb_build_object('id_number',identity_id,'first_name','Concurrency','last_name','Fixture')
        from unnest(array['${student}'::uuid,'${staff}'::uuid,'${aide}'::uuid,'${secondStudent}'::uuid,'${borrower}'::uuid]) identity_id;
        update profiles set role='admin' where id='${staff}';
        update profiles set role='lab_aid' where id='${aide}';
        insert into categories(id,name,type) values('concurrency','Equipment','equipment');
        insert into items(id,code,name,type,category_id,unit,return_policy,total,available,reserved)
        values('${itemId}','RACE-EQUIP','Concurrency equipment','equipment','concurrency','pcs','reusable',10000,7500,2500);
        insert into requests(requester_id,requester_snapshot,subject,purpose,borrow_date,return_date,status,submission_key)
        select '${borrower}',jsonb_build_object('id_number','TEST','name','Test','email','test@up.edu.ph','requester_type','undergraduate'),
            'Race '||n,'Research',(now() at time zone 'Asia/Manila')::date,(now() at time zone 'Asia/Manila')::date+1,'ready',gen_random_uuid()
        from generate_series(1,5) n;
        insert into request_items(request_id,item_id,item_code,item_name,item_type,unit,return_policy,qty_requested,qty_approved)
        select id,'${itemId}','RACE-EQUIP','Concurrency equipment','equipment','pcs','reusable',500,500 from requests;
        update les_private.submission_limits set window_limit=1,daily_limit=100 where kind='booking';`)

    const today = await row("select (now() at time zone 'Asia/Manila')::date as date")

    const bookingPayload = json([{ inventoryId: itemId, quantity: 100 }])

    const submit = (actor, key) => authenticated(actor, `public.submit_booking('${key}','Quota race','Research',
        '${today.date}','${today.date}',${bookingPayload})`)

    // Two new keys contend for the final allowance; only one may commit its outbox/header/lines.
    await oneWinner(submit(student, randomUUID()), submit(student, randomUUID()), ['SUBMISSION_RATE_LIMITED'])

    assert.equal((await row(`select count(*)::int as count from requests where requester_id='${student}'`)).count, 1)

    const sameKey = randomUUID()

    const replays = await Promise.all([submit(secondStudent, sameKey), submit(secondStudent, sameKey)])

    assert.equal(new Set(replays.map((value) => JSON.parse(value).id)).size, 1)

    assert.deepEqual(replays.map((value) => JSON.parse(value).replayed).sort(), [false, true])

    assert.equal((await row(`select count(*)::int as count from les_private.submission_allowances where actor_id='${secondStudent}'`)).count, 1)

    // INFO after genuine separate PostgreSQL sessions finish both quota races.
    console.log('[INFO] concurrency.quotas_passed cases=new_keys,same_key_replay')

    const first = await pickedBooking(1)

    // Retired student submission stays inaccessible; only staff can record an actual handover.
    const submissionPermissions = await row(`select
        has_function_privilege('authenticated','public.submit_return_request(uuid,uuid,timestamptz,jsonb,text)','execute') as public_allowed,
        has_function_privilege('authenticated','les_private.submit_return_request(uuid,uuid,timestamptz,jsonb,text)','execute') as private_allowed,
        has_function_privilege('anon','public.record_booking_return(uuid,uuid,timestamptz,jsonb,text)','execute') as anonymous_allowed`)

    assert.deepEqual(submissionPermissions, { public_allowed: false, private_allowed: false, anonymous_allowed: false })

    await assert.rejects(() => authenticated(borrower, `public.submit_return_request('${first.booking.id}','${randomUUID()}',
        '${first.booking.updated_at}',${json([{ requestItemId: first.line.id, quantity: 500 }])})`), /permission denied/)

    await assert.rejects(() => handover(borrower, first.booking, first.line), /LIFECYCLE_FORBIDDEN/)

    assert.equal((await row(`select count(*)::int as count from return_requests where request_id='${first.booking.id}'`)).count, 0)

    // Two staff members contend for the same loan version; only one receipt and stock change commit.
    const stockBeforeReturn = await row(`select available::int,checked_out::int from items where id='${itemId}'`)

    const firstRace = await oneWinner(handover(staff, first.booking, first.line),
        handover(aide, first.booking, first.line), ['LIFECYCLE_STALE', 'LIFECYCLE_STATE'])

    const winner = firstRace.find((outcome) => outcome.status === 'fulfilled').value

    const firstReturn = await row(`select source,recorded_by,status from return_requests where id='${winner.returnId}'`)

    assert.deepEqual(firstReturn, { source: 'staff_handover', recorded_by: firstRace[0].status === 'fulfilled' ? staff : aide, status: 'inspected' })

    assert.equal((await row(`select count(*)::int as count from return_requests where request_id='${first.booking.id}'`)).count, 1)

    assert.equal((await row(`select count(*)::int as count from return_inspections where return_request_id='${winner.returnId}'`)).count, 1)

    assert.equal((await row(`select count(*)::int as count from stock_movements where request_id='${first.booking.id}' and type='return'`)).count, 1)

    assert.deepEqual(await row(`select available::int,checked_out::int from items where id='${itemId}'`), {
        available: stockBeforeReturn.available + 500,
        checked_out: stockBeforeReturn.checked_out - 500,
    })

    const second = await pickedBooking(2)

    const damagedReturn = await handover(staff, second.booking, second.line, { good: 0, damaged: 500, notes: 'Physically damaged' })

    const incident = await row(`select d.id,d.updated_at from damage_incidents d
        join return_request_items ri on ri.id=d.source_return_item_id where ri.return_request_id='${damagedReturn.returnId}'`)

    const stock = await row(`select updated_at from items where id='${itemId}'`)

    const resolveDamage = (actor, action) => authenticated(actor, `public.resolve_damaged_inventory('${itemId}','${incident.id}',
        '${randomUUID()}','${incident.updated_at}','${stock.updated_at}','${action}',500,'Verified ${action}')`)

    await oneWinner(resolveDamage(staff, 'repair'), resolveDamage(aide, 'dispose'), ['LIFECYCLE_STALE', 'LIFECYCLE_QUANTITY'])

    assert.equal((await row(`select count(*)::int as count from damage_resolutions where incident_id='${incident.id}'`)).count, 1)

    const third = await pickedBooking(3)

    await authenticated(staff, `public.flag_missing_equipment('${third.booking.id}','${randomUUID()}','${third.booking.updated_at}',
        ${json([{ requestItemId: third.line.id, quantity: 500, notes: 'Missing investigation' }])})`)

    const currentThird = await row(`select id,updated_at from requests where id='${third.booking.id}'`)

    const missing = await row(`select id from missing_incidents where request_item_id='${third.line.id}'`)

    // Without an advance report, either the admin loss or the staff physical return can win the lock.
    const loss = authenticated(staff, `public.resolve_missing_equipment_loss('${third.booking.id}','${randomUUID()}',
        '${currentThird.updated_at}',${json([{ missingIncidentId: missing.id, quantity: 500 }])},'Proposed loss')`)

    const foundRace = await oneWinner(loss, handover(aide, currentThird, third.line),
        ['LIFECYCLE_STALE', 'LIFECYCLE_QUANTITY', 'LIFECYCLE_STATE'])

    const lossWon = foundRace[0].status === 'fulfilled'

    assert.deepEqual(await row(`select qty_loss_resolved::int as loss,qty_returned_good::int as good,
        qty_outstanding::int as outstanding from request_fulfillments where request_item_id='${third.line.id}'`), {
        loss: lossWon ? 500 : 0,
        good: lossWon ? 0 : 500,
        outstanding: 0,
    })

    assert.deepEqual(await row(`select qty_found::int as found,qty_written_off::int as loss,
        qty_unresolved::int as unresolved from missing_incidents where id='${missing.id}'`), {
        found: lossWon ? 0 : 500,
        loss: lossWon ? 500 : 0,
        unresolved: 0,
    })

    assert.equal((await row(`select count(*)::int as count from return_requests where request_id='${third.booking.id}'`)).count, lossWon ? 0 : 1)

    const fourth = await pickedBooking(4)

    // Concurrent retries of one partial handover share the same external key and internal inspection.
    const returnOperation = randomUUID()

    const returnIntent = { good: 300, operationId: returnOperation }

    const returnReplays = await Promise.all([
        handover(staff, fourth.booking, fourth.line, returnIntent),
        handover(staff, fourth.booking, fourth.line, returnIntent),
    ])

    assert.equal(new Set(returnReplays.map((receipt) => receipt.returnId)).size, 1)

    assert.equal(new Set(returnReplays.map((receipt) => receipt.inspectionId)).size, 1)

    assert.deepEqual(returnReplays.map((receipt) => receipt.replayed).sort(), [false, true])

    assert.equal((await row(`select count(*)::int as count from return_requests where request_id='${fourth.booking.id}'`)).count, 1)

    assert.equal((await row(`select qty_outstanding::int as outstanding from request_fulfillments where request_item_id='${fourth.line.id}'`)).outstanding, 200)

    // A later physical delivery gets a new key; replaying the first one after closure changes no stock.
    const partialBooking = await row(`select id,updated_at from requests where id='${fourth.booking.id}'`)

    await handover(aide, partialBooking, fourth.line, { good: 200 })

    assert.deepEqual(await handover(staff, fourth.booking, fourth.line, returnIntent), { ...returnReplays[0], replayed: true })

    await assert.rejects(() => handover(staff, fourth.booking, fourth.line, { good: 200, operationId: returnOperation }), /LIFECYCLE_OPERATION_CONFLICT/)

    assert.equal((await row(`select qty_outstanding::int as outstanding from request_fulfillments where request_item_id='${fourth.line.id}'`)).outstanding, 0)

    assert.equal((await row(`select count(*)::int as count from return_requests where request_id='${fourth.booking.id}'`)).count, 2)

    assert.equal((await row(`select count(*)::int as count from stock_movements where request_id='${fourth.booking.id}' and type='return'`)).count, 2)

    const fifth = await row("select id,updated_at from requests where subject='Race 5'")

    const fifthLine = await row(`select id from request_items where request_id='${fifth.id}'`)

    await oneWinner(authenticated(staff, `public.checkout_booking('${fifth.id}','${randomUUID()}','${fifth.updated_at}',
        ${json([{ requestItemId: fifthLine.id, quantity: 500 }])},'Verified handover')`),
    authenticated(aide, `public.cancel_booking('${fifth.id}','${fifth.updated_at}','cancel','Unclaimed booking')`),
    ['LIFECYCLE_STALE', 'LIFECYCLE_STATE', 'BOOKING_CONFLICT', 'BOOKING_NOT_CANCELLABLE'])

    const editable = await row(`select id,updated_at from items where id='${itemId}'`)

    const editOperation = randomUUID()

    const editExpression = `public.update_inventory_item_details('${editable.id}','${editable.updated_at}',
        'Concurrent label',null,null,null,null,null,'${editOperation}')`

    // Two simultaneous retries must share one audit row and one saved version.
    const edits = await Promise.all([authenticated(staff, editExpression), authenticated(staff, editExpression)])

    assert.deepEqual(edits.map((value) => JSON.parse(value).replayed).sort(), [false, true])

    assert.equal((await row(`select count(*)::int as count from inventory_item_edits where operation_id='${editOperation}'`)).count, 1)

    const anotherId = randomUUID()

    await sql(`insert into items(id,code,name,type,category_id,unit,return_policy,total,available)
        select '${anotherId}','EDIT-RACE','Edit race',type,category_id,unit,return_policy,0,0
        from items where id='${itemId}'`)

    const another = await row(`select id,updated_at from items where id='${anotherId}'`)

    const currentEditable = await row(`select id,updated_at from items where id='${itemId}'`)

    const sharedOperation = randomUUID()

    // Accidental key reuse across two items must reject one attempt instead of saving both.
    await oneWinner(...[currentEditable, another].map((item) => authenticated(staff,
        `public.update_inventory_item_details('${item.id}','${item.updated_at}',
        'Shared key label',null,null,null,null,null,'${sharedOperation}')`)), ['OPERATION_ID_REUSED'])

    assert.equal((await row(`select count(*)::int as count from inventory_item_edits where operation_id='${sharedOperation}'`)).count, 1)

    const activeItem = await row(`select id,updated_at from items where id='${anotherId}'`)

    const retireOperation = randomUUID()

    const retireExpression = `public.set_inventory_active('${activeItem.id}','${retireOperation}',
        '${activeItem.updated_at}',false,'Retire after inspection')`

    // A lost retirement response can be retried concurrently without duplicating history.
    const retired = await Promise.all([authenticated(staff, retireExpression), authenticated(staff, retireExpression)])

    assert.deepEqual(retired.map((value) => JSON.parse(value).replayed).sort(), [false, true])

    assert.equal((await row(`select count(*)::int as count from inventory_audit_events
        where item_id='${activeItem.id}' and action='retired'`)).count, 1)

    const retiredItem = await row(`select id,updated_at from items where id='${activeItem.id}'`)

    // Competing staff must review a refreshed version before changing catalogue eligibility again.
    await oneWinner(...[staff, aide].map((actor) => authenticated(actor,
        `public.set_inventory_active('${retiredItem.id}','${randomUUID()}','${retiredItem.updated_at}',true,'Verified active')`)),
    ['LIFECYCLE_STALE'])

    assert.equal((await row(`select count(*)::int as count from inventory_audit_events
        where item_id='${retiredItem.id}' and action='reactivated'`)).count, 1)

    assert.equal((await row(`select count(*)::int as count from inventory_audit_events
        where source='damage_resolutions'`)).count, (await row('select count(*)::int as count from damage_resolutions')).count)

    assert.equal((await row('select count(*)::int as count from items where total <> available+reserved+checked_out+unusable or least(available,reserved,checked_out,unusable)<0')).count, 0)

    assert.equal((await row("select count(*)::int as count from notification_events where event_type='return.submitted'")).count, 0)

    // INFO after all real-session races and the final stock conservation assertion pass.
    console.log('[INFO] concurrency.completed races=11 return_flow=staff_handover hosted_database=untouched')
} catch (error) {
    // ERROR identifies a failed local regression without printing environment files or credentials.
    console.error(`[ERROR] concurrency.failed message=${error.message}`)

    process.exitCode = 1
} finally {
    if (started) {
        await docker(['rm', '--force', container])

        // INFO after disposing of the one container created by this run.
        console.log('[INFO] concurrency.cleaned_up database=removed')
    }
}
