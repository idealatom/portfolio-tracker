<script lang="ts">
  import { portfolio } from '#lib/client/portfolio.svelte.ts';
  let password = $state('');
  function submit(event: SubmitEvent) {
    event.preventDefault();
    if (portfolio.busy || !password) return;
    const entered = password;
    password = '';
    void portfolio.signIn(entered);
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
      <h2>Sign in to your portfolio</h2>
      <p class="muted">Enter this server's password. This browser then stays signed in.</p>
      {#if portfolio.error}<p class="form-error" role="alert">{portfolio.error}</p>{/if}
      <form class="password-form" onsubmit={submit}>
        <!-- Password managers file a login under a user name, so one is offered even though the server has a single owner. -->
        <input class="sr-only" type="text" name="username" autocomplete="username" value="portfolio" readonly tabindex="-1" aria-hidden="true" />
        <label>Password <input type="password" name="password" autocomplete="current-password" bind:value={password} required /></label>
        <button class="button primary" disabled={portfolio.busy || !password}>{portfolio.busy ? 'Signing in…' : 'Sign in'}</button>
      </form>
    </div>
  </div>
</main>

<style>
  .password-form { display: grid; gap: 12px; margin-top: 20px; }
  .password-form label { display: grid; gap: 5px; }
</style>
