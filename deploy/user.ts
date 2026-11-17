const [action, target] = Deno.args;
const usage = 'Usage: deploy/user.sh create EMAIL | password USER_UUID | bootstrap USER_UUID';
if (!target || !['create', 'password', 'bootstrap'].includes(action)) throw new Error(usage);
if (action === 'create' ? !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(target) : !/^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(target)) {
  throw new Error(usage);
}

const key = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY');
if (!key) throw new Error('Missing service key');
const headers = { authorization: `Bearer ${key}`, 'content-type': 'application/json' };

if (action === 'bootstrap') {
  const response = await fetch('http://web:8081/rest/v1/rpc/bootstrap_operator', {
    method: 'POST', headers, body: JSON.stringify({ p_owner_id: target }), redirect: 'error'
  });
  if (!response.ok) throw new Error(`Operator bootstrap failed (HTTP ${response.status}). Check the UUID and whether the operator already exists.`);
  console.log(`Activated operator ${target}`);
} else {
  const password = await new Response(Deno.stdin.readable).text();
  if (password.length < 12 || new TextEncoder().encode(password).length > 72) {
    throw new Error('Use at least 12 characters and at most 72 UTF-8 bytes.');
  }
  const create = action === 'create';
  const response = await fetch(create ? 'http://auth:9999/admin/users' : `http://auth:9999/admin/users/${target}`, {
    method: create ? 'POST' : 'PUT',
    headers,
    body: JSON.stringify(create ? { email: target, email_confirm: true, password } : { password }),
    redirect: 'error'
  });
  if (!response.ok) throw new Error(`Account operation failed (HTTP ${response.status}). Check the email or user UUID.`);
  const user = await response.json();
  console.log(`User UUID: ${user.id}`);
}
