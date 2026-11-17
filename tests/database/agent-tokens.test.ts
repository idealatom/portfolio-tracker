import { PGlite } from '@electric-sql/pglite';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { openTestDatabase } from './harness';

const A = '00000000-0000-4000-8000-000000000001';
const B = '00000000-0000-4000-8000-000000000002';
/** An ID that names no portfolio. */
const UNKNOWN = '00000000-0000-4000-8000-000000000003';
const hash = (digit: string) => digit.repeat(64);
let db: PGlite;

type Token = { id: string; name: string; hint: string; access: string; createdAt: string; lastUsedAt: string | null };
const create = async (owner: string, name: string, tokenHash: string, access = 'write') =>
  (await db.query<{ token: Token }>('select create_agent_token($1,$2,$3,$4,$5) token', [owner, name, access, tokenHash, tokenHash.slice(-4)])).rows[0].token;
const list = async (owner: string) => (await db.query<{ tokens: Token[] }>('select list_agent_tokens($1) tokens', [owner])).rows[0].tokens;
const resolve = async (tokenHash: string) => (await db.query<{ grant: { id: string; ownerId: string; access: string } | null }>('select resolve_agent_token($1) "grant"', [tokenHash])).rows[0].grant;

describe('agent access tokens', () => {
  beforeAll(async () => {
    db = await openTestDatabase([A, B]);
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

  it('rejects an unknown portfolio, invalid fields and an eleventh token', async () => {
    await expect(create(UNKNOWN, 'Agent', hash('3'))).rejects.toThrow(/FORBIDDEN/);
    await expect(create(B, 'Agent', hash('3'), 'admin')).rejects.toThrow();
    await expect(create(B, '   ', hash('3'))).rejects.toThrow();
    await expect(create(B, 'Agent', 'not-a-hash')).rejects.toThrow();
    for (let index = 0; index < 10; index++) await create(B, `Agent ${index}`, index.toString(16).padStart(64, 'c'));
    await expect(create(B, 'One more', hash('d'))).rejects.toThrow(/TOKEN_LIMIT_REACHED/);
    expect(await list(B)).toHaveLength(10);
  });
});
