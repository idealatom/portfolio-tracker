\getenv password POSTGRES_PASSWORD
alter role authenticator password :'password';
alter role supabase_auth_admin password :'password';
