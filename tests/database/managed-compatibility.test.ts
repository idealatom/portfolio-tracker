import { expect, it } from 'vitest';
import { openTestDatabase } from './harness.ts';

it('preserves unrelated managed objects while closing managed default grants on application objects', async () => {
  const db = await openTestDatabase([], async database => {
    await database.exec(`
      create function public.rls_auto_enable() returns boolean language sql as $$select true$$;
      revoke all on function public.rls_auto_enable() from public;
      grant execute on function public.rls_auto_enable() to anon;
      create table public.existing_managed_table(id integer);
      grant select on public.existing_managed_table to anon;
      alter default privileges in schema public grant all on tables to anon,authenticated;
      alter default privileges in schema public grant execute on functions to anon,authenticated;
    `);
  });
  try {
    const result = (await db.query<Record<string, boolean>>(`select
      has_function_privilege('anon','public.rls_auto_enable()','execute') managed_function,
      has_function_privilege('service_role','public.rls_auto_enable()','execute') managed_function_service,
      has_table_privilege('anon','public.existing_managed_table','select') managed_table,
      has_table_privilege('service_role','public.existing_managed_table','insert') managed_table_service,
      has_table_privilege('anon','public.accounts','select') app_anon_read,
      has_table_privilege('authenticated','public.accounts','insert') app_user_write,
      has_table_privilege('authenticated','public.accounts','select') app_user_read,
      has_table_privilege('service_role','public.accounts','insert') app_service_write,
      has_function_privilege('authenticated','public.bootstrap_operator(uuid)','execute') app_user_bootstrap,
      has_function_privilege('service_role','public.bootstrap_operator(uuid)','execute') app_service_bootstrap,
      has_function_privilege('authenticated','public.get_snapshot_items(uuid,uuid[])','execute') app_user_details,
      has_function_privilege('service_role','public.get_snapshot_items(uuid,uuid[])','execute') app_service_details,
      has_function_privilege('anon','public.get_instrument_quotes(text[])','execute') app_anon_quotes,
      has_function_privilege('authenticated','public.get_instrument_quotes(text[])','execute') app_user_quotes,
      has_function_privilege('service_role','public.get_instrument_quotes(text[])','execute') app_service_quotes`)).rows[0];
    expect(result).toEqual({ managed_function: true, managed_function_service: false, managed_table: true, managed_table_service: false, app_anon_read: false, app_user_write: false, app_user_read: true, app_service_write: true, app_user_bootstrap: false, app_service_bootstrap: true, app_user_details: false, app_service_details: true, app_anon_quotes: false, app_user_quotes: false, app_service_quotes: true });
  } finally { await db.close(); }
}, 20_000);

it('preserves an unrelated overload of an application function name', async () => {
  const db = await openTestDatabase([], async database => {
    await database.exec(`
      create function public.get_profile(text) returns text language sql as $$select $1$$;
      revoke all on function public.get_profile(text) from public;
      grant execute on function public.get_profile(text) to anon;
    `);
  });
  try {
    const privileges = (await db.query<Record<string, boolean>>(`select
      has_function_privilege('anon','public.get_profile(text)','execute') unrelated_anon,
      has_function_privilege('service_role','public.get_profile(text)','execute') unrelated_service,
      has_function_privilege('authenticated','public.get_profile(uuid)','execute') app_user,
      has_function_privilege('anon','public.get_profile(uuid)','execute') app_anon`)).rows[0];
    expect(privileges).toEqual({ unrelated_anon: true, unrelated_service: false, app_user: true, app_anon: false });
  } finally { await db.close(); }
}, 20_000);

it('bootstraps through a transaction-local trusted SQL editor claim without retaining the claim', async () => {
  const id = '00000000-0000-4000-8000-000000000001';
  const db = await openTestDatabase([id]);
  try {
    await db.exec("reset request.jwt.claim.role;");
    await expect(db.query('select bootstrap_operator($1)', [id])).rejects.toThrow(/FORBIDDEN/);
    await db.exec("begin; set local request.jwt.claims = '{\"role\":\"service_role\"}';");
    const profile = (await db.query<{ value: { activated: boolean; isOperator: boolean } }>('select bootstrap_operator($1) value', [id])).rows[0].value;
    expect(profile).toEqual({ activated: true, isOperator: true });
    await db.exec('commit;');
    expect((await db.query<{ role: string | null }>('select auth.role() role')).rows[0].role).toBeNull();
  } finally { await db.close(); }
}, 20_000);
