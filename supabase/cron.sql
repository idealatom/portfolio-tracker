-- Run only after deploying portfolio-api and creating these Vault secrets:
-- portfolio_api_url: https://<project-ref>.supabase.co/functions/v1/portfolio-api
-- portfolio_cron_secret: the same random value as the function's CRON_SECRET.
-- Never paste the secret into version control or the scheduled command itself.
create extension if not exists pg_cron;
create extension if not exists pg_net with schema extensions;

do $$
declare endpoint text; secret text;
begin
  select decrypted_secret into endpoint from vault.decrypted_secrets where name='portfolio_api_url';
  select decrypted_secret into secret from vault.decrypted_secrets where name='portfolio_cron_secret';
  if endpoint is null or endpoint !~ '^https://[a-z0-9-]+\.supabase\.co/functions/v1/portfolio-api$' then
    raise exception 'Configure the portfolio_api_url Vault secret first';
  end if;
  if secret is null or length(secret)<32 then raise exception 'Configure a random portfolio_cron_secret of at least 32 characters first'; end if;
end $$;

select cron.schedule('portfolio-refresh', '*/5 * * * *', $job$
  select net.http_post(
    url := (select decrypted_secret from vault.decrypted_secrets where name='portfolio_api_url'),
    headers := jsonb_build_object('content-type','application/json','x-cron-secret',(select decrypted_secret from vault.decrypted_secrets where name='portfolio_cron_secret')),
    body := '{"action":"cron"}'::jsonb,
    timeout_milliseconds := 70000
  );
$job$);
