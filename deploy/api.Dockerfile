FROM denoland/deno:2.9.5
WORKDIR /app
COPY src/lib src/lib
COPY supabase/functions supabase/functions
COPY deploy/*.ts deploy/
RUN deno cache --config supabase/functions/deno.json --lock supabase/functions/deno.lock --frozen supabase/functions/portfolio-api/index.ts
USER deno
CMD ["run", "--cached-only", "--config", "supabase/functions/deno.json", "--lock", "supabase/functions/deno.lock", "--frozen", "--allow-env", "--allow-net", "supabase/functions/portfolio-api/index.ts"]
