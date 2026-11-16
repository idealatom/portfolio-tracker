<script lang="ts">
  import { onMount } from 'svelte';
  import { portfolio, type AgentToken } from '#lib/client/portfolio.svelte.ts';
  import { dateTime, relativeTime } from './display';
  let name = $state('');
  let access = $state<AgentToken['access']>('write');
  let secret = $state<string | null>(null);
  let createdName = $state('');
  let copied = $state('');
  let confirming = $state<string | null>(null);
  let error = $state('');
  const accessLabels = { write: 'Read and edit', read: 'Read only' };
  let settings = $derived(portfolio.data?.settings ?? { timezone: 'UTC', observationStartedAt: null });
  let connectorUrl = $derived(secret ? portfolio.mcpUrlWithToken(secret) ?? '' : '');
  let claudeCommand = $derived(secret ? `claude mcp add --transport http portfolio "${portfolio.mcpUrl}" --header "Authorization: Bearer ${secret}"` : '');
  let codexCommand = $derived(secret ? `codex mcp add portfolio --url "${connectorUrl}"` : '');
  let jsonConfig = $derived(secret ? JSON.stringify({ mcpServers: { portfolio: { type: 'http', url: portfolio.mcpUrl, headers: { Authorization: `Bearer ${secret}` } } } }, null, 2) : '');
  onMount(() => { void portfolio.loadAgentTokens(); });

  async function create(event: SubmitEvent) {
    event.preventDefault();
    error = ''; copied = '';
    const value = await portfolio.createAgentToken(name.trim(), access);
    if (!value) { error = portfolio.error || 'The token could not be created.'; return; }
    secret = value; createdName = name.trim(); name = '';
  }

  async function copy(key: string, value: string) {
    try { await navigator.clipboard.writeText(value); copied = key; }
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
      {#if multiline}<textarea readonly rows="7" class="monospace" onfocus={(event) => event.currentTarget.select()}>{value}</textarea>
      {:else}<input readonly {value} class="monospace" onfocus={(event) => event.currentTarget.select()} />{/if}
    </label>
    <button type="button" class="button secondary" onclick={() => copy(key, value)}>{copied === key ? 'Copied' : 'Copy'}</button>
  </div>
{/snippet}

<section class="settings-panel" aria-labelledby="agent-access-heading">
  <div class="section-heading"><div><h2 id="agent-access-heading">AI agents</h2><p class="muted">Connect your AI assistant to this portfolio over MCP</p></div></div>
  {#if portfolio.demo || !portfolio.mcpUrl}
    <p class="muted">{portfolio.guest ? 'Sign in to connect an assistant to your own portfolio.' : 'Available after the cloud project is connected.'}</p>
  {:else}
    {#if secret}
      <div class="agent-secret">
        <p><strong>{createdName}</strong> — copy it now, the token is shown only once.</p>
        {@render copyField('url', 'Connector URL with token', connectorUrl)}
        {@render copyField('codex', 'Codex', codexCommand)}
        <p class="muted agent-hint">Add the server yourself: paste the URL into your assistant's connector settings or run the command in your own terminal, then start a new chat. Agents refuse to handle a token pasted into the chat, and their sandbox usually has no network.</p>
        <details>
          <summary>Token in a header</summary>
          {@render copyField('server', 'Server URL', portfolio.mcpUrl)}
          {@render copyField('token', 'Access token', secret)}
          {@render copyField('claude', 'Claude Code', claudeCommand)}
          {@render copyField('json', 'JSON config', jsonConfig, true)}
        </details>
        <button type="button" class="button secondary small" onclick={() => { secret = null; copied = ''; }}>Done</button>
      </div>
    {/if}
    <form class="settings-inline-form" onsubmit={create}>
      <label class="token-name">Token name<input bind:value={name} maxlength="80" required placeholder="e.g. Claude on my laptop" /></label>
      <fieldset class="segmented-field">
        <legend>Access</legend>
        <div class="segmented" role="radiogroup" aria-label="Access">
          {#each Object.entries(accessLabels) as [value, label]}<label><input type="radio" name="agent-access" {value} bind:group={access} /><span>{label}</span></label>{/each}
        </div>
      </fieldset>
      <button class="button primary" disabled={portfolio.busy || !portfolio.online || !name.trim()}>Create token</button>
    </form>
    {#if portfolio.agentTokens?.length}
      <ul class="agent-tokens" aria-label="Access tokens">
        {#each portfolio.agentTokens as token (token.id)}
          <li>
            <div class="token-summary">
              <strong>{token.name}</strong>
              <span class="muted"><span class="monospace">ptk_…{token.hint}</span> · {accessLabels[token.access]} · {#if token.lastUsedAt}used <time datetime={token.lastUsedAt} title={dateTime(token.lastUsedAt, settings)}>{relativeTime(token.lastUsedAt)}</time>{:else}never used{/if}</span>
            </div>
            {#if confirming === token.id}
              <div class="inline-actions">
                <button type="button" class="button secondary small" onclick={() => confirming = null}>Cancel</button>
                <button type="button" class="button danger small" disabled={portfolio.busy} onclick={() => revoke(token)}>Revoke access</button>
              </div>
            {:else}<button type="button" class="button secondary small" aria-label={`Revoke ${token.name}`} onclick={() => confirming = token.id}>Revoke</button>{/if}
          </li>
        {/each}
      </ul>
    {/if}
  {/if}
  {#if error}<p class="form-error" role="alert">{error}</p>{/if}
</section>

<style>
  .agent-secret { display: flex; flex-direction: column; align-items: flex-start; gap: 14px; padding: 16px; margin-bottom: 8px; background: var(--accent-wash); border: 1px solid var(--accent-line); border-radius: 8px; }
  .agent-secret > p { font-size: 13px; }
  .agent-secret > .agent-hint { font-size: 12px; margin: 0; }
  .agent-secret details { width: 100%; }
  .agent-secret summary { cursor: pointer; font-size: 13px; font-weight: 550; color: var(--label); width: fit-content; }
  .agent-secret details > .copy-field { margin-top: 14px; }
  .copy-field { width: 100%; display: flex; align-items: flex-end; gap: 10px; }
  .copy-field > label { flex: 1; min-width: 0; }
  .copy-field input, .copy-field textarea { font-size: 12px; }
  .copy-field textarea { resize: vertical; }
  .token-name { flex: 1; max-width: 320px; }
  .agent-tokens { list-style: none; margin: 0; padding: 0; }
  .agent-tokens li { display: flex; align-items: center; justify-content: space-between; gap: 12px; padding: 14px 0; border-top: 1px solid var(--line); }
  .token-summary { display: flex; flex-direction: column; gap: 3px; min-width: 0; }
  .token-summary strong { font-size: 13px; overflow-wrap: anywhere; }
  .token-summary .muted { font-size: 12px; }
  @media (max-width: 680px) {
    .token-name { max-width: none; }
    .copy-field { flex-direction: column; align-items: stretch; }
    .agent-tokens li { flex-direction: column; align-items: stretch; }
  }
</style>
