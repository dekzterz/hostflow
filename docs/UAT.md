# UAT (test) database

- Real data: Supabase project `ncvtayzzzeffoxfhzibh`, used by the production site only.
- Test data: Supabase project `hostflow-uat` (`fsoofsmszgalzlimlysq`, free plan), used by Vercel **Preview** deployments only.
- Set this up in Vercel: the two `NEXT_PUBLIC_SUPABASE_*` variables are scoped to Production for the real project, and to Preview for the UAT project.
- UAT has its own Vault key `hostflow_data_key`. It was generated inside the database and nobody has seen it, so UAT files can never be read with the real key.

## Applying migrations to UAT
UAT is built from this repo's `supabase/migrations`, fetched from GitHub at a fixed commit:

```sql
select uat_tools.apply_at('<file name>.sql', '<commit sha>');
```

The `uat_tools` schema exists only in UAT. Each file is applied once and recorded in `uat_tools.applied`.

## Free plan notes
- A free project pauses after 7 days without use. Open the Supabase dashboard and press Restore.
- Turn off "Confirm email" in UAT only (Authentication > Sign In / Providers > Email).
