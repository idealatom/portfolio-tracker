import { randomBytes, randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';

// Node's --env-file may supply the environment; this script reads no credential files.
const projectRef = 'jbiscjsislapgbunqlfs';
class SmokeFailure extends Error {}
const verify = (condition, message) => { if (!condition) throw new SmokeFailure(message); };
const pass = (message) => console.log(`PASS ${message}`);
const bankAccount = (ownerId) => ({ id: randomUUID(), ownerId, name: 'Disposable smoke bank', kind: 'bank', address: null, valuationMode: 'detailed', source: 'manual', totalValueUsd: null, totalObservedAt: null, observationId: null, detailComplete: true, stale: false, archived: false, version: 0 });
const cashPosition = (user) => ({ id: randomUUID(), ownerId: user.id, accountId: user.account.id, instrumentId: null, name: 'Disposable USD cash', assetType: 'cash', kind: 'standard', direction: 'asset', quantity: '100.25', valuationMode: 'fx', currency: 'USD', manualUnitPrice: null, manualTotalValue: null, chainId: null, protocol: null, pool: null, observedAt: new Date().toISOString(), priceObservedAt: null, observationId: null, source: 'manual', stale: false, note: '', unlockAt: null, withdrawalRestriction: '', closed: false, version: 0 });

async function largeFixture(user, shape) {
  const { createSnapshot } = await import('../src/lib/domain/history.ts');
  const now = Date.now();
  const data = {
    accounts: [{ ...user.account, version: 1 }],
    positions: Array.from({ length: shape.positions }, (_, index) => ({ ...cashPosition(user), name: `Disposable cash ${index + 1}`, quantity: '1234.567890123456789', version: 1 })),
    instruments: [], quotes: [], observations: [], snapshots: [],
    settings: { timezone: 'UTC', observationStartedAt: new Date(now - (shape.snapshots - 1) * 86_400_000).toISOString() }
  };
  for (let day = shape.snapshots - 1; day >= 0; day--) {
    const timestamp = new Date(now - day * 86_400_000).toISOString();
    for (const position of data.positions) position.observedAt = timestamp;
    data.snapshots.push(createSnapshot(data, { id: randomUUID(), ownerId: user.id, timestamp, reason: 'daily', idempotencyKey: randomUUID(), detailed: true }));
  }
  const template = data.snapshots[0].items;
  verify(data.snapshots.every((snapshot) => JSON.stringify(snapshot.items) === JSON.stringify(template.map((item) => ({ ...item, observedAt: snapshot.timestamp, priceObservedAt: snapshot.timestamp })))), 'Fixture items must differ only in their observation timestamps.');
  return data;
}

async function validateLargeBackup(backup, ownerId, shape) {
  const { validateImport } = await import('../src/lib/domain/transfer.ts');
  verify(typeof backup === 'string', 'Large export did not return a backup string.');
  const bytes = Buffer.byteLength(backup);
  verify(bytes <= 64 * 1024 * 1024, 'Large export exceeds the 64 MiB application payload limit.');
  const result = validateImport(JSON.parse(backup));
  verify(result.issues.length === 0, `Large export failed canonical validation (${result.issues.length} issues).`);
  const data = result.data;
  verify(data.accounts.length === 1 && data.accounts[0].ownerId === ownerId && data.positions.length === shape.positions && data.snapshots.length === shape.snapshots
    && data.snapshots.every((snapshot) => snapshot.items.length === shape.positions && snapshot.valueUsd === shape.valueUsd), 'Large export lost fixture rows or exact historical values.');
  return { backupBytes: bytes, positions: data.positions.length, snapshots: data.snapshots.length, historicalItems: shape.positions * shape.snapshots };
}

async function main() {
  const mode = process.argv[2];
  verify(process.argv.length <= 3 && (!mode || ['--large-export', '--check-large-fixture', '--daily-cron', '--position-limit', '--check-position-fixture'].includes(mode)), 'Use no argument, --large-export, --check-large-fixture, --daily-cron, --position-limit, or --check-position-fixture.');
  const shape = ['--position-limit', '--check-position-fixture'].includes(mode)
    ? { positions: 200, snapshots: 1, valueUsd: '246913.5780246913578' }
    : { positions: 100, snapshots: 365, valueUsd: '123456.7890123456789' };
  if (mode === '--check-large-fixture' || mode === '--check-position-fixture') {
    const id = randomUUID();
    const { exportPortfolioJson } = await import('../src/lib/domain/transfer.ts');
    const fixture = await largeFixture({ id, account: bankAccount(id) }, shape);
    pass(`offline canonical fixture ${JSON.stringify(await validateLargeBackup(exportPortfolioJson(fixture, id), id, shape))}`);
    return;
  }
  const largeExport = mode === '--large-export';
  const capacityCheck = largeExport || mode === '--position-limit';
  verify(process.env.RUN_HOSTED_SMOKE === '1', 'Set RUN_HOSTED_SMOKE=1 to create disposable hosted test users.');
  const base = process.env.PUBLIC_SUPABASE_URL?.replace(/\/$/, '');
  const publicKey = process.env.PUBLIC_SUPABASE_ANON_KEY;
  const accessToken = process.env.SUPABASE_ACCESS_TOKEN;
  verify(base === `https://${projectRef}.supabase.co`, 'The configured URL is not the explicitly allowed smoke-test project.');
  verify(publicKey && accessToken, 'Public Supabase configuration and SUPABASE_ACCESS_TOKEN are required.');

  const runId = randomUUID();
  const users = Array.from({ length: capacityCheck ? 1 : 2 }, (_, index) => ({
    id: randomUUID(), email: `portfolio-smoke-${runId}-${index}@example.invalid`,
    password: `Aa1!${randomBytes(24).toString('base64url')}`, attempted: false
  }));
  const userIdsSql = users.map((user) => `'${user.id}'`).join(',');
  const stopped = new AbortController();
  const stop = () => stopped.abort();
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);
  let cleaning = false;
  let adminHeaders;
  let phaseSignal;

  const request = async (label, url, headers, body, method = body === undefined ? 'GET' : 'POST') => {
    try {
      const response = await fetch(url, {
        method, headers: { 'content-type': 'application/json', ...headers },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        redirect: 'error', signal: AbortSignal.any([AbortSignal.timeout(body?.action === 'export_json' && largeExport ? 70_000 : 30_000), ...(cleaning ? [] : [stopped.signal]), ...(phaseSignal ? [phaseSignal] : [])])
      });
      const text = await response.text();
      return { status: response.status, data: text ? JSON.parse(text) : null, responseBytes: Buffer.byteLength(text), executionId: response.headers.get('sb-execution-id') ?? response.headers.get('x-deno-execution-id') };
    } catch { throw new SmokeFailure(`${label}: request failed or returned invalid JSON.`); }
  };
  const management = async (label, path, body) => {
    const response = await request(label, `https://api.supabase.com/v1/projects/${projectRef}/${path}`, { authorization: `Bearer ${accessToken}` }, body);
    verify(response.status >= 200 && response.status < 300, `${label}: HTTP ${response.status}.`);
    return response.data;
  };
  const sql = (query, readOnly = false) => management('Scoped database query', 'database/query', { query, read_only: readOnly });
  const edge = (user, input) => request('Edge request', `${base}/functions/v1/portfolio-api`, { apikey: publicKey, authorization: `Bearer ${user.jwt}` }, input);
  const rest = (user, path, body) => request('User database request', `${base}/rest/v1/${path}`, { apikey: publicKey, authorization: `Bearer ${user.jwt}` }, body);
  const together = async (requests) => {
    const results = await Promise.allSettled(requests);
    const failed = results.find((result) => result.status === 'rejected');
    if (failed) throw failed.reason;
    return results.map((result) => result.value);
  };

  try {
    pass(`disposable run ${runId}; target ${projectRef}`);
    const keys = await management('Read project API key', 'api-keys?reveal=true');
    const secret = keys.find((key) => key.type === 'secret' && key.api_key?.startsWith('sb_secret_'))?.api_key
      ?? keys.find((key) => key.name === 'service_role' && key.type === 'legacy')?.api_key;
    verify(typeof secret === 'string' && secret.length > 0, 'A server API key is unavailable.');
    adminHeaders = { apikey: secret, ...(secret.startsWith('sb_secret_') ? {} : { authorization: `Bearer ${secret}` }) };

    const preflight = await sql(`select
      (select count(*)::int from public.profiles where activated) as active_users,
      (select registrations_paused from public.app_limits) as paused,
      (select count(*)::int from auth.users where id in (${userIdsSql})) as existing_users,
      pg_database_size(current_database())::float8 as database_bytes,
      (select least(database_limit_bytes*0.8,400000000)::float8 from public.app_limits) as safe_database_bytes;`, true);
    verify(preflight.length === 1 && preflight[0].active_users <= 10 - users.length && preflight[0].paused === false && preflight[0].existing_users === 0, 'Preflight needs available profile slots, enabled registrations and unused disposable IDs.');
    if (capacityCheck) {
      verify(preflight[0].database_bytes + (largeExport ? 100_000_000 : 2_000_000) <= preflight[0].safe_database_bytes, 'Fixture needs sufficient headroom below 80% of the configured database limit (maximum 400 MB).');
      pass(`fixture capacity ${JSON.stringify({ databaseBytes: preflight[0].database_bytes, safeDatabaseBytes: preflight[0].safe_database_bytes, maxFixtureRows: 1 + shape.positions + shape.snapshots + shape.positions * shape.snapshots })}`);
    }
    for (const user of users) {
      user.attempted = true;
      const created = await request('Create disposable Auth user', `${base}/auth/v1/admin/users`, adminHeaders, {
        id: user.id, email: user.email, password: user.password, email_confirm: true,
        app_metadata: { portfolio_smoke_run: runId }
      });
      verify(created.status === 200 && created.data.id === user.id && created.data.email === user.email, 'Disposable Auth user creation was not confirmed.');
      const signedIn = await request('Password sign-in', `${base}/auth/v1/token?grant_type=password`, { apikey: publicKey }, { email: user.email, password: user.password });
      verify(signedIn.status === 200 && signedIn.data.user?.id === user.id && typeof signedIn.data.access_token === 'string', 'Disposable password sign-in failed.');
      user.jwt = signedIn.data.access_token;
      const inactive = await edge(user, { action: 'read' });
      verify(inactive.status === 200 && inactive.data.state === null && inactive.data.profile?.active === false && inactive.data.profile?.operator === false, 'New users must have inactive, ordinary profiles.');
    }
    pass(`${users.length} confirmed disposable users can authenticate; inactive access is enforced`);

    // Explicit IDs and run markers come only from this process; no existing profile is updated.
    await sql(`do $$ begin
      lock table public.profiles in share row exclusive mode;
      if (select count(*) from public.profiles where activated) > ${10 - users.length}
        or (select registrations_paused from public.app_limits) then raise exception 'SMOKE_CAPACITY_CHANGED'; end if;
      insert into public.profiles(id,activated,is_operator,last_dispatch_at)
      select id,true,false,now()+interval '1 day' from auth.users
      where id in (${userIdsSql}) and raw_app_meta_data->>'portfolio_smoke_run'='${runId}';
      if not found or (select count(*) from public.profiles where id in (${userIdsSql}) and activated and not is_operator) <> ${users.length}
        then raise exception 'SMOKE_ACTIVATION_FAILED'; end if;
    end $$;`);

    for (const user of users) {
      const initial = await edge(user, { action: 'read' });
      verify(initial.status === 200 && initial.data.version === 0 && initial.data.profile?.active && initial.data.profile?.operator === false && initial.data.state.accounts.length === 0 && initial.data.state.positions.length === 0 && initial.data.state.snapshots.length === 0, 'Disposable portfolio must start empty and ordinary.');
      user.account = bankAccount(user.id);
    }

    if (capacityCheck) {
      const user = users[0];
      const fixture = await largeFixture(user, shape);
      const { exportPortfolioJson } = await import('../src/lib/domain/transfer.ts');
      await validateLargeBackup(exportPortfolioJson(fixture, user.id), user.id, shape);
      const record = JSON.stringify({ account: fixture.accounts[0], positions: fixture.positions, settings: fixture.settings }).replaceAll("'", "''");
      await sql(`do $$ declare fixture jsonb := '${record}'::jsonb; begin
        perform 1 from public.profiles p join auth.users u on u.id=p.id where p.id='${user.id}' and not p.is_operator and u.raw_app_meta_data->>'portfolio_smoke_run'='${runId}' for update of p;
        if not found or exists(select 1 from public.accounts where owner_id='${user.id}') then raise exception 'SMOKE_FIXTURE_OWNER_MISMATCH'; end if;
        insert into public.accounts(id,owner_id,version,data) values('${user.account.id}','${user.id}',1,fixture->'account');
        insert into public.positions(id,owner_id,account_id,version,data)
          select (p->>'id')::uuid,'${user.id}','${user.account.id}',1,p from jsonb_array_elements(fixture->'positions') p;
        update public.profiles set settings=fixture->'settings',version=1 where id='${user.id}';
      end $$;`);
      for (let offset = 0; offset < shape.snapshots; offset += 10) {
        const batch = JSON.stringify(fixture.snapshots.slice(offset, offset + 10).map(({ items, ...snapshot }) => snapshot)).replaceAll("'", "''");
        // Send canonical item templates once; later batches reuse only this test user's first snapshot.
        const template = offset === 0
          ? `select value as data from jsonb_array_elements('${JSON.stringify(fixture.snapshots[0].items).replaceAll("'", "''")}'::jsonb)`
          : `select data from public.snapshot_items where owner_id='${user.id}' and snapshot_id='${fixture.snapshots[0].id}'`;
        const query = `do $$ declare batch jsonb := '${batch}'::jsonb; begin
          perform 1 from public.profiles p join auth.users u on u.id=p.id where p.id='${user.id}' and not p.is_operator and u.raw_app_meta_data->>'portfolio_smoke_run'='${runId}' for update of p;
          if not found then raise exception 'SMOKE_FIXTURE_OWNER_MISMATCH'; end if;
          if pg_database_size(current_database())+2000000 > (select least(database_limit_bytes*0.8,400000000) from public.app_limits)
            then raise exception 'SMOKE_CAPACITY_CHANGED'; end if;
          if (select count(*) from public.snapshots where owner_id='${user.id}')+jsonb_array_length(batch)>${shape.snapshots}
            or (select count(*) from public.snapshot_items where owner_id='${user.id}')+jsonb_array_length(batch)*${shape.positions}>${shape.positions * shape.snapshots}
            then raise exception 'SMOKE_ROW_CAP_EXCEEDED'; end if;
          insert into public.snapshots(id,owner_id,timestamp,idempotency_key,data)
            select (s->>'id')::uuid,'${user.id}',(s->>'timestamp')::timestamptz,s->>'idempotencyKey',s-'items' from jsonb_array_elements(batch) s;
          insert into public.snapshot_items(owner_id,snapshot_id,item_key,data)
            select '${user.id}',(s->>'id')::uuid,t.data->>'key',t.data||jsonb_build_object('observedAt',s->'timestamp','priceObservedAt',s->'timestamp')
            from jsonb_array_elements(batch) s cross join (${template}) t;
        end $$;`;
        verify(Buffer.byteLength(query) <= 8 * 1024 * 1024, 'A fixture batch exceeds the 8 MiB SQL payload cap.');
        await sql(query);
      }
      pass(`bounded fixture persisted: ${shape.positions} positions, ${shape.snapshots} snapshots, ${shape.positions * shape.snapshots} historical items`);
      if (mode === '--position-limit') {
        const account = { ...fixture.accounts[0], name: 'Disposable 200-position valuation' };
        const startedAt = new Date().toISOString();
        const started = performance.now();
        const saved = await edge(user, { action: 'save_account', account, expectedVersion: 1, idempotencyKey: randomUUID() });
        const measured = { status: saved.status, responseBytes: saved.responseBytes, elapsedMs: Math.round(performance.now() - started), startedAt, finishedAt: new Date().toISOString(), executionId: /^[0-9a-f-]{36}$/i.test(saved.executionId ?? '') ? saved.executionId : null };
        verify(saved.status === 200 && saved.data.version === 2 && saved.data.state.positions.length === shape.positions
          && saved.data.state.snapshots.length === 2 && saved.data.state.snapshots.at(-1).valueUsd === shape.valueUsd
          && saved.data.state.accounts[0].name === account.name && saved.data.state.accounts[0].version === 2, `Hosted 200-position canonical valuation failed ${JSON.stringify(measured)}.`);
        const persisted = await edge(user, { action: 'read' });
        verify(persisted.status === 200 && persisted.data.version === 2 && persisted.data.state.positions.length === shape.positions
          && persisted.data.state.snapshots.at(-1).valueUsd === shape.valueUsd && persisted.data.state.accounts[0].name === account.name, 'The 200-position valuation must persist across an authenticated read.');
        pass(`hosted position limit ${JSON.stringify({ ...measured, positions: shape.positions, valueUsd: shape.valueUsd })}`);
        return;
      }
      const startedAt = new Date().toISOString();
      const started = performance.now();
      const exported = await edge(user, { action: 'export_json' });
      const elapsedMs = Math.round(performance.now() - started);
      const finishedAt = new Date().toISOString();
      const executionId = /^[0-9a-f-]{36}$/i.test(exported.executionId ?? '') ? exported.executionId : null;
      const code = exported.data?.error?.code ?? exported.data?.code;
      verify(exported.status === 200, `Large Edge export failed ${JSON.stringify({ status: exported.status, code: /^[A-Z][A-Z0-9_]{0,63}$/.test(code ?? '') ? code : null, elapsedMs, startedAt, finishedAt, executionId })}.`);
      const result = await validateLargeBackup(exported.data.backup, user.id, shape);
      pass(`hosted large export ${JSON.stringify({ ...result, responseBytes: exported.responseBytes, elapsedMs, startedAt, finishedAt, executionId })}`);
      return;
    }

    for (const headers of [{}, { apikey: publicKey }, { apikey: publicKey, authorization: `Bearer ${publicKey}` }]) {
      const response = await request('Anonymous denial', `${base}/functions/v1/portfolio-api`, headers, { action: 'read' });
      verify(response.status === 401, 'Anonymous and API-key-only requests must be denied.');
    }
    pass('anonymous and API-key-only Edge requests are denied');

    for (const user of users) {
      const saved = await edge(user, { action: 'save_account', account: user.account, expectedVersion: 0, idempotencyKey: randomUUID() });
      verify(saved.status === 200 && saved.data.version === 1, 'Account creation must persist one portfolio version.');
      user.account = saved.data.state.accounts[0];
    }
    const [owner, other] = users;
    const position = cashPosition(owner);
    const createPosition = { action: 'save_position', position, expectedVersion: 1, idempotencyKey: randomUUID() };
    const saved = await edge(owner, createPosition);
    verify(saved.status === 200 && saved.data.version === 2 && saved.data.state.snapshots.at(-1).valueUsd === '100.25', 'Server valuation must persist exactly USD 100.25.');
    const replay = await edge(owner, createPosition);
    verify(replay.status === 200 && replay.data.version === 2 && replay.data.state.snapshots.length === 2, 'Idempotent replay must not create another snapshot.');
    pass('manual account, exact valuation, persistence and idempotent replay');

    const ownRows = await rest(owner, 'accounts?select=id,owner_id');
    const foreignRows = await rest(other, `accounts?select=id&owner_id=eq.${owner.id}`);
    verify(ownRows.status === 200 && ownRows.data.length === 1 && ownRows.data[0].id === owner.account.id && foreignRows.status === 200 && foreignRows.data.length === 0, 'RLS must expose only the authenticated owner accounts.');
    const foreignRpc = await rest(other, 'rpc/get_portfolio', { p_owner_id: owner.id });
    verify(foreignRpc.status >= 400 && foreignRpc.data?.message?.includes('FORBIDDEN'), 'Foreign-owner portfolio RPC must be denied by owner authorization.');
    const privilegedRpc = await rest(owner, 'rpc/commit_portfolio', { p_owner_id: owner.id, p_expected_version: 2, p_idempotency_key: randomUUID(), p_state: {}, p_snapshot: {}, p_action: 'save_account' });
    verify(privilegedRpc.status === 403 && privilegedRpc.data?.code === '42501', 'Authenticated users must not execute the trusted commit RPC directly.');
    const foreignMutation = await edge(other, { action: 'save_account', account: owner.account, expectedVersion: 1, idempotencyKey: randomUUID() });
    verify(foreignMutation.status === 403 && foreignMutation.data.error?.code === 'FORBIDDEN', 'The Edge must reject another owner record.');
    pass('two-user RLS, foreign-owner RPC and trusted mutation permissions');

    const concurrentReplay = { action: 'save_account', account: { ...owner.account, name: 'Disposable replay' }, expectedVersion: 2, idempotencyKey: randomUUID() };
    const identical = await together([edge(owner, concurrentReplay), edge(owner, concurrentReplay)]);
    verify(identical.every((response) => response.status === 200 && response.data.version === 3 && response.data.state.snapshots.length === 3), 'Concurrent identical requests must commit once.');
    const account = identical[0].data.state.accounts[0];
    const competing = await together(['A', 'B'].map((suffix) => edge(owner, { action: 'save_account', account: { ...account, name: `Disposable race ${suffix}` }, expectedVersion: 3, idempotencyKey: randomUUID() })));
    verify(competing.filter((response) => response.status === 200).length === 1 && competing.filter((response) => response.status === 409 && response.data.error?.code === 'VERSION_CONFLICT').length === 1, 'Concurrent edits must allow one winner and reject the stale version.');
    const final = await edge(owner, { action: 'read' });
    verify(final.status === 200 && final.data.version === 4 && final.data.state.snapshots.length === 4 && final.data.state.positions[0].quantity === '100.25', 'Concurrent operations must preserve state and exactly four snapshots.');
    pass('concurrent replay and stale-version conflict preserve one commit per operation');

    if (mode === '--daily-cron') {
      const [schedule] = await sql(`select now() as armed_at,
        exists(select 1 from cron.job where jobname='portfolio-refresh' and active and schedule='*/5 * * * *') as enabled;`, true);
      verify(schedule?.enabled, 'Daily check requires the existing active five-minute Cron job.');
      await sql(`do $$ begin
        perform 1 from public.profiles p join auth.users u on u.id=p.id
          where p.id='${owner.id}' and u.email='${owner.email}' and u.raw_app_meta_data->>'portfolio_smoke_run'='${runId}'
            and p.activated and not p.is_operator and p.last_daily_at is null for update of p;
        if not found then raise exception 'SMOKE_DAILY_OWNER_MISMATCH'; end if;
        if (now() at time zone 'UTC')::time not between '00:10'::time and '23:52'::time
          or exists(select 1 from public.profiles where activated and id<>'${owner.id}' and last_dispatch_at is null)
          or exists(select 1 from public.refresh_runs where owner_id='${owner.id}')
          then raise exception 'SMOKE_DAILY_WINDOW_UNAVAILABLE'; end if;
        update public.profiles set last_dispatch_at=null where id='${owner.id}';
      end $$;`);
      phaseSignal = AbortSignal.timeout(7 * 60_000);
      let progress;
      try {
        while (true) {
          let result;
          let retrying = false;
          try {
            [result] = await sql(`select r.id, r.status, r.errors,
            (select count(*)::int from public.snapshots where owner_id='${owner.id}' and data->>'reason'='daily') as daily_count,
            exists(select 1 from cron.job j join cron.job_run_details d using(jobid)
              where j.jobname='portfolio-refresh' and d.status='succeeded' and d.start_time>='${schedule.armed_at}'::timestamptz
                and d.start_time between r.started_at-interval '90 seconds' and r.started_at) as scheduled,
            (select jsonb_build_object('status',h.status_code,'timedOut',h.timed_out,'error',h.error_msg,'content',h.content)
              from net._http_response h where position(r.id::text in h.content)>0 order by h.id desc limit 1) as response
            from public.refresh_runs r where r.owner_id='${owner.id}' and r.trigger='cron'
              and r.started_at>='${schedule.armed_at}'::timestamptz order by r.started_at desc limit 1;`, true);
          } catch (error) {
            if (stopped.signal.aborted || phaseSignal.aborted || !(error instanceof SmokeFailure)
              || !(error.message === 'Scoped database query: request failed or returned invalid JSON.'
                || /^Scoped database query: HTTP (502|503|504)\.$/.test(error.message))) throw error;
            retrying = true;
          }
          const nextProgress = JSON.stringify({ status: retrying ? 'retrying_read' : result?.status ?? 'waiting', dailySnapshots: result?.daily_count ?? 0, httpResponse: Boolean(result?.response) });
          if (progress !== nextProgress) { console.log(`WAIT scheduled daily ${nextProgress}`); progress = nextProgress; }
          if (result && result.status !== 'running') {
            verify(['success', 'partial'].includes(result.status) && Array.isArray(result.errors)
              && (result.status === 'success' ? result.errors.length === 0 : result.errors.length > 0 && result.errors.every((error) => error.source === 'fx')), 'Scheduled refresh failed outside the permitted FX availability boundary.');
            verify(result.daily_count === 1, 'Cron must persist exactly one daily snapshot.');
            if (result.response) {
              const response = JSON.parse(result.response.content);
              verify(result.scheduled && result.response.status === 200 && result.response.timedOut === false && !result.response.error
                && response.refresh?.runId === result.id, 'The daily run must match a successful real Cron HTTP response.');
              const detail = await edge(owner, { action: 'read', historyDetails: true });
              const state = detail.data?.state;
              const daily = state?.snapshots.filter((snapshot) => snapshot.reason === 'daily');
              verify(detail.status === 200 && detail.data.version === 5 && state.snapshots.length === 5 && daily?.length === 1
                && daily[0].valueUsd === '100.25' && daily[0].detailed && daily[0].carryOnly && daily[0].items.length === 1
                && daily[0].timestamp.slice(0, 10) === new Date(schedule.armed_at).toISOString().slice(0, 10)
                && daily[0].idempotencyKey === `daily:${owner.id}:${daily[0].timestamp.slice(0, 10)}`
                && daily[0].items[0].valueUsd === '100.25' && daily[0].items[0].observedAt === position.observedAt
                && state.positions[0].observedAt === position.observedAt, 'Authorized history must retain one detailed USD 100.25 daily snapshot without reconfirming the manual position.');
              pass(`real Cron populated daily ${JSON.stringify({ runId: result.id, snapshotId: daily[0].id, valueUsd: daily[0].valueUsd, items: daily[0].items.length, refreshStatus: result.status, sourceErrors: result.errors.map(({ source, code }) => ({ source, code })) })}`);
              break;
            }
          }
          await delay(10_000, undefined, { signal: AbortSignal.any([stopped.signal, phaseSignal]) });
        }
      } catch (error) {
        if (phaseSignal.aborted) throw new SmokeFailure('No verified populated daily Cron result within seven minutes.');
        throw error;
      } finally { phaseSignal = undefined; }
    }
  } finally {
    cleaning = true;
    for (const user of users.filter((candidate) => candidate.attempted)) {
      try {
        const found = await request('Verify disposable cleanup owner', `${base}/auth/v1/admin/users/${user.id}`, adminHeaders);
        if (found.status === 404) continue;
        verify(found.status === 200 && found.data.id === user.id && found.data.email === user.email && found.data.app_metadata?.portfolio_smoke_run === runId, 'Cleanup refused: disposable identity or run marker does not match.');
        const cleanupGuard = `
          perform 1 from auth.users where id='${user.id}' and email='${user.email}' and raw_app_meta_data->>'portfolio_smoke_run'='${runId}' for update;
          if not found then raise exception 'SMOKE_CLEANUP_IDENTITY_MISMATCH'; end if;
          perform 1 from public.profiles where id='${user.id}' for update;
          if exists(select 1 from public.profiles where id='${user.id}' and is_operator)
            or exists(select 1 from public.invitations where issued_by='${user.id}' or used_by='${user.id}')
            or exists(select 1 from public.browser_attempts where owner_id='${user.id}' or run_id in (select id from public.refresh_runs where owner_id='${user.id}') or account_id in (select id from public.accounts where owner_id='${user.id}'))
            then raise exception 'SMOKE_CLEANUP_UNEXPECTED_DEPENDENCY'; end if;`;
        await sql(`do $$ begin ${cleanupGuard} update public.profiles set activated=false where id='${user.id}'; end $$;`);
        phaseSignal = AbortSignal.timeout(120_000);
        let waiting = false;
        try {
          while (true) {
            const [leases] = await sql(`select exists(select 1 from public.refresh_runs where owner_id='${user.id}' and status='running' and lease_until>now()) as running;`, true);
            if (!leases.running) break;
            if (!waiting) { console.log(`WAIT cleanup for disposable user ${user.id}: active refresh lease`); waiting = true; }
            await delay(10_000, undefined, { signal: phaseSignal });
          }
        } finally { phaseSignal = undefined; }
        // App foreign keys do not cascade from Auth. Unknown dependencies fail the transaction.
        await sql(`do $$ begin ${cleanupGuard}
          if exists(select 1 from public.refresh_runs where owner_id='${user.id}' and status='running' and lease_until>now())
            then raise exception 'SMOKE_CLEANUP_ACTIVE_LEASE'; end if;
          delete from public.snapshot_items where owner_id='${user.id}';
          delete from public.observations where owner_id='${user.id}';
          delete from public.portfolio_operations where owner_id='${user.id}';
          delete from public.snapshots where owner_id='${user.id}';
          delete from public.positions where owner_id='${user.id}';
          delete from public.accounts where owner_id='${user.id}';
          delete from public.refresh_runs where owner_id='${user.id}';
          delete from public.profiles where id='${user.id}';
        end $$;`);
        const deleted = await request('Delete disposable Auth user', `${base}/auth/v1/admin/users/${user.id}`, adminHeaders, { should_soft_delete: false }, 'DELETE');
        verify(deleted.status >= 200 && deleted.status < 300, 'Disposable Auth deletion was not confirmed.');
        const absent = await request('Verify disposable Auth removal', `${base}/auth/v1/admin/users/${user.id}`, adminHeaders);
        verify(absent.status === 404, 'Disposable Auth user remains after cleanup.');
        pass(`cleanup verified for disposable user ${user.id}`);
      } catch (error) {
        process.exitCode = 1;
        console.error(`FAIL cleanup for disposable user ${user.id}: ${error instanceof SmokeFailure ? error.message : 'Unexpected failure; inspect only this run marker.'}`);
      }
    }
    process.removeListener('SIGINT', stop);
    process.removeListener('SIGTERM', stop);
  }
}

await main().catch((error) => {
  process.exitCode = 1;
  console.error(`FAIL ${error instanceof SmokeFailure ? error.message : 'Unexpected smoke-test failure.'}`);
});
