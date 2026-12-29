# Vendored edge-function dependencies

`esm/*.js` holds one self-contained ES module per library that the edge functions used to load from jsr.io, esm.sh or deno.land. The cloud QA lane blocks those hosts, so workers failed to boot there with `503 BOOT_ERROR` ([#418](https://github.com/aut0-code/aut0-crm/issues/418), QA run `36be2d2d125147768033aedb013751a2` on [#414](https://github.com/aut0-code/aut0-crm/pull/414)).

## Rules

- Never import `jsr:`, `https:` or `http:` modules in an edge function. Import `../_vendor/esm/<library>.js` instead. `offlineImports.test.ts` enforces this.
- Never edit `esm/*.js` or `manifest.json` by hand. `manifest.json` records the source, exact version and SHA-256 of each bundle.
- `npm:` imports are still allowed in `google-delivery`, `mcp` and `postmark` only.

## Add or upgrade a library

1. Pick the version. `supabase-js`, `jose` and `zod` follow the root `package-lock.json`. `kysely` and `postgres` are pinned in `build.mjs`.
2. Run `npm ci`, then `node supabase/functions/_vendor/build.mjs`. This needs access to the npm registry and deno.land.
3. Run `node supabase/functions/_vendor/check-offline-boot.mjs`. It needs Deno and boots the functions with module downloads turned off. Pass another functions directory as an argument to compare.
4. Commit the bundle together with `manifest.json`.

To check that the committed bundles match their sources, run `build.mjs` and then `git diff --exit-code supabase/functions/_vendor`.
