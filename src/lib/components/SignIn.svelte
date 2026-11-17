<script lang="ts">
  import { portfolio } from '#lib/client/portfolio.svelte.ts';
  let { joining = false, error = '', onsignin }: { joining?: boolean; error?: string; onsignin: () => void } = $props();
  let email = $state('');
  let password = $state('');
  function submit(event: SubmitEvent) {
    event.preventDefault();
    if (!portfolio.configured || portfolio.busy) return;
    const submittedPassword = password;
    password = '';
    void portfolio.signInWithPassword(email.trim(), submittedPassword);
  }
</script>

<main class="auth-layout" id="main-content">
  <div class="auth-story">
    <a class="brand" href="/"><span class="brand-mark">P</span>portfolio<span class="brand-dot">.</span></a>
    <div>
      <h1>Your whole portfolio.<br />A clearer picture.</h1>
      <p>A private place for your cash, investments and wallets. See what you own, where it lives, and how its value changes.</p>
    </div>
    <span class="auth-footer">Private by default. Read-only wallet tracking.</span>
  </div>
  <div class="auth-panel">
    <div class="auth-card">
      <h2>{joining ? 'Your portfolio starts here' : 'Sign in to your portfolio'}</h2>
      <p class="muted">{joining ? 'Sign in to activate your one-time invitation and create your private portfolio.' : 'Use your invited account to continue on any device.'}</p>
      {#if !portfolio.configured}<div class="notice warning"><strong>Cloud connection is not configured</strong><p>Set the public Supabase URL and publishable key to enable sign-in. Your service-role key must stay on the server.</p></div>{/if}
      {#if portfolio.error || error}<p class="form-error" role="alert">{error || portfolio.error}</p>{/if}
      {#if portfolio.passwordSignInEnabled}
        <form class="password-form" onsubmit={submit}>
          <label>Email <input type="email" autocomplete="username" bind:value={email} required /></label>
          <label>Password <input type="password" autocomplete="current-password" bind:value={password} required /></label>
          <button class="button primary" disabled={!portfolio.configured || portfolio.busy}>Sign in</button>
        </form>
      {/if}
      {#if portfolio.googleSignInEnabled}
        <button class="button primary google-button" disabled={!portfolio.configured || portfolio.busy} onclick={onsignin}><span aria-hidden="true">G</span>{portfolio.busy ? 'Connecting…' : 'Continue with Google'}</button>
      {/if}
      <p class="auth-note">New here? Ask the operator for a private invitation. Each invitation expires after seven days.</p>
    </div>
  </div>
</main>

<style>
  .password-form { display: grid; gap: 12px; margin-top: 20px; }
  .password-form label { display: grid; gap: 5px; }
</style>
