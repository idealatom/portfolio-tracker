import { PGlite } from '@electric-sql/pglite';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { openTestDatabase } from './harness';

const A = '00000000-0000-4000-8000-000000000001';
const B = '00000000-0000-4000-8000-000000000002';
const INACTIVE = '00000000-0000-4000-8000-000000000003';
const hash = (digit: string) => digit.repeat(64);
let db: PGlite;

async function service() {
  await db.exec("reset role; set request.jwt.claim.role = 'service_role';");
}

type Token = { id: string; name: string; hint: string; access: string; createdAt: string; lastUsedAt: string | null };
const create = async (owner: string, name: string, tokenHash: string, access = 'write') =>
  (await db.query<{ token: Token }>('select create_agent_token($1,$2,$3,$4,$5) token', [owner, name, access, tokenHash, tokenHash.slice(-4)])).rows[0].token;
const list = async (owner: string) => (await db.query<{ tokens: Token[] }>('select list_agent_tokens($1) tokens', [owner])).rows[0].tokens;
const resolve = async (tokenHash: string) => (await db.query<{ grant: { id: string; ownerId: string; access: string } | null }>('select resolve_agent_token($1) "grant"', [tokenHash])).rows[0].grant;

describe('agent access tokens', () => {
  beforeAll(async () => {
    db = await openTestDatabase([A, B, INACTIVE]);
    await service();
    await db.query('select bootstrap_operator($1)', [A]);
    await db.query('select issue_invitation($1,$2)', [A, 'a'.repeat(64)]);
    await db.query('select redeem_invitation($1,$2)', [B, 'a'.repeat(64)]);
  }, 30_000);

  afterAll(async () => { await db?.close(); });

  it('stores only the hash and resolves a token to its owner and access', async () => {
    const token = await create(A, 'Claude', hash('1'), 'read');
    expect(token).toMatchObject({ name: 'Claude', hint: '1111', access: 'read', lastUsedAt: null });
    expect(Object.keys(token)).not.toContain('tokenHash');
    expect(await resolve(hash('1'))).toEqual({ id: token.id, ownerId: A, access: 'read' });
    expect((await list(A))[0].lastUsedAt).not.toBeNull();
    expect(await resolve(hash('9'))).toBeNull();
  });

  it('lists and revokes only the owner’s tokens', async () => {
    const token = await create(B, 'Cursor', hash('2'));
    expect((await list(A)).map(row => row.name)).toEqual(['Claude']);
    await expect(db.query('select revoke_agent_token($1,$2)', [A, token.id])).rejects.toThrow(/NOT_FOUND/);
    await db.query('select revoke_agent_token($1,$2)', [B, token.id]);
    expect(await list(B)).toEqual([]);
    expect(await resolve(hash('2'))).toBeNull();
  });

  it('rejects inactive owners, invalid fields and an eleventh token', async () => {
    await expect(create(INACTIVE, 'Agent', hash('3'))).rejects.toThrow(/PROFILE_INACTIVE/);
    await expect(create(B, 'Agent', hash('3'), 'admin')).rejects.toThrow();
    await expect(create(B, '   ', hash('3'))).rejects.toThrow();
    await expect(create(B, 'Agent', 'not-a-hash')).rejects.toThrow();
    for (let index = 0; index < 10; index++) await create(B, `Agent ${index}`, index.toString(16).padStart(64, 'c'));
    await expect(create(B, 'One more', hash('d'))).rejects.toThrow(/TOKEN_LIMIT_REACHED/);
    expect(await list(B)).toHaveLength(10);
  });

  it('stops resolving tokens once the profile is deactivated', async () => {
    const tokenHash = '0'.padStart(64, 'c');
    expect(await resolve(tokenHash)).toMatchObject({ ownerId: B });
    await db.query('update profiles set activated=false where id=$1', [B]);
    expect(await resolve(tokenHash)).toBeNull();
    await db.query('update profiles set activated=true where id=$1', [B]);
    expect(await resolve(tokenHash)).toMatchObject({ ownerId: B });
  });

  it('keeps tokens and their functions away from signed-in clients', async () => {
    const privileges = (await db.query<Record<string, boolean>>(`select
      has_table_privilege('authenticated','public.agent_tokens','select') user_read,
      has_table_privilege('anon','public.agent_tokens','select') anon_read,
      has_function_privilege('authenticated','public.resolve_agent_token(text)','execute') user_resolve,
      has_function_privilege('authenticated','public.create_agent_token(uuid,text,text,text,text)','execute') user_create,
      has_function_privilege('service_role','public.resolve_agent_token(text)','execute') service_resolve`)).rows[0];
    expect(privileges).toEqual({ user_read: false, anon_read: false, user_resolve: false, user_create: false, service_resolve: true });
    await db.exec(`reset role; set request.jwt.claim.sub = '${A}'; set request.jwt.claim.role = 'authenticated'; set role authenticated;`);
    await expect(db.query('select * from agent_tokens')).rejects.toThrow(/permission denied/);
    await service();
  });
});
