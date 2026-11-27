<script lang="ts">
  import { hint } from './hint';
  import { onMount } from 'svelte';
  import { portfolio, type AgentToken } from '#lib/client/portfolio.svelte.ts';
  import { dateTime, relativeTime } from './display';
  import Modal from './Modal.svelte';
  import SearchSelect from './SearchSelect.svelte';
  import { agentClients } from './agent-clients';
  const clientKey = 'portfolio-agent-client';
  let name = $state('');
  let access = $state<AgentToken['access']>('write');
  let secret = $state<string | null>(null);
  let createdName = $state('');
  let copied = $state('');
  /** Whether anything of the new token was copied; closing before that asks first, since it is shown only once. */
  let kept = $state(false);
  let creating = $state(false);
  let confirming = $state<string | null>(null);
  let error = $state('');
  const accessLabels = { write: 'Read and edit', read: 'Read only' };
  let settings = $derived(portfolio.data?.settings ?? { timezone: 'UTC', observationStartedAt: null });
  let clientId = $state(remembered());
  let clients = $derived(secret && portfolio.mcpUrl ? agentClients({ url: portfolio.mcpUrl, urlWithToken: portfolio.mcpUrlWithToken(secret) ?? '', token: secret }) : []);
  let client = $derived(clients.find((item) => item.id === clientId) ?? clients[0]);
  onMount(() => { void portfolio.loadAgentTokens(); });

  function remembered() {
    try { return localStorage.getItem(clientKey) ?? 'claude'; } catch { return 'claude'; }
  }

  function choose(id: string) {
    copied = '';
    try { localStorage.setItem(clientKey, id); } catch { /* The choice is only a convenience. */ }
  }

  async function create(event: SubmitEvent) {
    event.preventDefault();
    error = ''; copied = ''; kept = false;
    creating = true;
    const value = await portfolio.createAgentToken(name.trim(), access);
    creating = false;
    if (!value) { error = portfolio.error || 'The token could not be created.'; return; }
    secret = value; createdName = name.trim(); name = '';
  }

  async function copy(key: string, value: string) {
    try { await navigator.clipboard.writeText(value); copied = key; kept = true; }
    catch { error = 'Copying failed. Select the text and copy it manually.'; }
  }

  async function revoke(token: AgentToken) {
    error = '';
    if (await portfolio.revokeAgentToken(token.id)) confirming = null;
    else error = portfolio.error || 'The token could not be revoked.';
  }
</script>

{#snippet copyField(key: string, label: string, value: string, multiline = false)}
  <div class="copy-field">
    <label>{label}
      {#if multiline}<textarea readonly rows={Math.min(14, value.split('\n').length)} class="monospace" onfocus={(event) => event.currentTarget.select()} oncopy={() => kept = true}>{value}</textarea>
      {:else}<input readonly {value} class="monospace" onfocus={(event) => event.currentTarget.select()} oncopy={() => kept = true} />{/if}
    </label>
    <button type="button" class="button secondary" onclick={() => copy(key, value)}>{copied === key ? 'Copied' : 'Copy'}</button>
  </div>
{/snippet}

<section class="settings-panel" aria-labelledby="agent-access-heading">
  <div class="section-heading"><div><h2 id="agent-access-heading">AI agents</h2><p class="muted">Connect your AI assistant to this portfolio over MCP</p></div></div>
  {#if portfolio.demo || !portfolio.mcpUrl}
    <p class="muted">Not available in the demo: agents connect to a running server.</p>
  {:else}
    <form class="settings-inline-form" onsubmit={create}>
      <label class="token-name">Token name<input bind:value={name} maxlength="80" required placeholder="e.g. Claude on my laptop" /></label>
      <fieldset class="segmented-field">
        <legend>Access</legend>
        <div class="segmented" role="radiogroup" aria-label="Access">
          {#each Object.entries(accessLabels) as [value, label]}<label><input type="radio" name="agent-access" {value} bind:group={access} /><span>{label}</span></label>{/each}
        </div>
      </fieldset>
      <button class="button primary" aria-busy={creating} disabled={creating || portfolio.busy || !portfolio.online || !name.trim()}>{#if creating}<span class="spinner" aria-hidden="true"></span>Creating…{:else}Create token{/if}</button>
    </form>
    {#if portfolio.agentTokens?.length}
      <div class="token-table">
        <table aria-label="Access tokens">
          <thead><tr><th scope="col">Name</th><th scope="col">Token</th><th scope="col">Access</th><th scope="col">Created</th><th scope="col">Last used</th><th scope="col" class="token-actions"><span class="sr-only">Actions</span></th></tr></thead>
          <tbody>
            {#each portfolio.agentTokens as token (token.id)}
              <tr>
                <td class="token-name-cell"><strong>{token.name}</strong></td>
                <td data-label="Token"><span class="monospace">ptk_…{token.hint}</span></td>
                <td data-label="Access"><span class="status-badge" class:read={token.access === 'read'}>{accessLabels[token.access]}</span></td>
                <td data-label="Created"><time datetime={token.createdAt} {@attach hint(dateTime(token.createdAt, settings))}>{relativeTime(token.createdAt)}</time></td>
                <td data-label="Last used">{#if token.lastUsedAt}<time datetime={token.lastUsedAt} {@attach hint(dateTime(token.lastUsedAt, settings))}>{relativeTime(token.lastUsedAt)}</time>{:else}<span class="muted">Never</span>{/if}</td>
                <td class="token-actions">
                  <button type="button" class="button secondary small" aria-label={`Revoke ${token.name}`} onclick={() => confirming = token.id}>Revoke</button>
                </td>
              </tr>
            {/each}
          </tbody>
        </table>
      </div>
    {/if}
  {/if}
  {#if error}<p class="form-error" role="alert">{error}</p>{/if}
</section>

{#if confirming}
  {@const token = portfolio.agentTokens?.find((item) => item.id === confirming)}
  {#if token}
    <Modal title="Revoke access?" onclose={() => confirming = null}>
      {#snippet children(close)}
        <p style:margin-top="0">Revoke <strong>{token.name}</strong>? Agents that use this token lose access to the portfolio at once. Create a new token to connect them again.</p>
        <div class="form-actions"><button type="button" class="button secondary" onclick={close}>Cancel</button><button type="button" class="button danger" disabled={portfolio.busy} onclick={() => revoke(token)}>Revoke access</button></div>
      {/snippet}
    </Modal>
  {/if}
{/if}

{#if secret && client}
  <Modal title="Connect your assistant" wide dirty={!kept} discard={{ title: 'Close without copying the token?', message: 'It is shown only once; you would need to create a new one.', action: 'Close anyway' }} onclose={() => { secret = null; copied = ''; }}>
    {#snippet children(close)}
      <div class="agent-secret">
        <p class="agent-created"><strong>{createdName}</strong> is ready. Copy it now: the token is shown only once.</p>
        <div class="agent-client">
          <SearchSelect label="Your assistant" bind:value={clientId} onchange={choose} sort={false} options={clients.map((item) => ({ value: item.id, label: item.label, group: item.group }))} />
        </div>
        <p class="agent-steps">{client.steps}</p>
        {#each client.fields as field, index (`${client.id}:${index}`)}{@render copyField(`${client.id}:${index}`, field.label, field.value, field.multiline)}{/each}
        <p class="muted agent-hint">Set it up yourself as shown rather than pasting the token into a chat: assistants refuse to handle secrets in a conversation, and their sandbox usually has no network access.</p>
        <div class="form-actions"><button type="button" class="button primary" onclick={close}>Done</button></div>
      </div>
    {/snippet}
  </Modal>
{/if}

<style>
  .agent-secret { display: flex; flex-direction: column; align-items: flex-start; gap: 14px; }
  .agent-secret > p { font-size: 13px; margin: 0; }
  .agent-created { width: 100%; padding: 12px 14px; background: var(--accent-wash); border: 1px solid var(--accent-line); border-radius: 8px; }
  .agent-secret > .form-actions { align-self: stretch; display: flex; justify-content: flex-end; }
  .spinner { display: inline-block; width: 13px; height: 13px; margin-right: 8px; vertical-align: -2px; border: 2px solid currentColor; border-right-color: transparent; border-radius: 50%; animation: rotate .8s linear infinite; }
  .agent-secret > .agent-hint { font-size: 12px; margin: 0; }
  .agent-client { width: 100%; max-width: 320px; }
  .agent-secret > .agent-steps { font-size: 13px; margin: 0; }
  .copy-field { width: 100%; display: flex; align-items: flex-end; gap: 10px; }
  .copy-field > label { flex: 1; min-width: 0; }
  .copy-field input, .copy-field textarea { font-size: 12px; }
  .copy-field textarea { resize: vertical; }
  .token-name { flex: 1; max-width: 320px; }
  .token-table { margin-top: 18px; border: 1px solid var(--line); border-radius: var(--radius); overflow: hidden; }
  .token-table th:first-child, .token-table td:first-child { padding-left: 16px; }
  .token-table td { white-space: nowrap; }
  .token-table .token-name-cell { white-space: normal; overflow-wrap: anywhere; }
  .token-table .status-badge { text-transform: none; }
  .token-table .status-badge.read { color: var(--muted); background: var(--surface-subtle); border-color: var(--line); }
  .token-actions { text-align: right; width: 1%; }
  @media (max-width: 680px) {
    .token-name { max-width: none; }
    .copy-field { flex-direction: column; align-items: stretch; }
    .token-table table, .token-table tbody, .token-table tr, .token-table td { display: block; }
    .token-table thead { display: none; }
    .token-table tr { padding: 12px 14px; border-bottom: 1px solid var(--line-soft); }
    .token-table tr:last-child { border-bottom: 0; }
    .token-table td, .token-table td:first-child { display: flex; justify-content: space-between; gap: 12px; padding: 3px 0; border: 0; white-space: normal; }
    .token-table td[data-label]::before { content: attr(data-label); color: var(--muted); font-size: 12px; }
    .token-table .token-actions { width: auto; margin-top: 8px; }
    .token-table .token-actions > .button { width: 100%; }
  }
</style>
