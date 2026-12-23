# Web of Trust Map

Search a PGP key by email, key ID or fingerprint and see who certified it, and who certified them.

**https://choo121600.github.io/wot-map/**

The sites that used to draw the OpenPGP web of trust (pgp.cs.uu.nl, Wotsap, Biglumber) stopped working after the
SKS keyserver network fell apart in 2019. This one needs no server and no database of its own: it reads keys live
from [keyserver.ubuntu.com](https://keyserver.ubuntu.com), one of the few keyservers that still keep third-party
certifications.

## How it works

- The site is a static export. Your browser downloads keys straight from keyserver.ubuntu.com; nothing passes
  through a server of ours, and searches are not logged anywhere but on the keyserver.
- Every certification is verified with [OpenPGP.js](https://openpgpjs.org) against the signer's key before it is
  drawn. Keyservers accept signatures without checking them, so ones that fail verification are hidden and counted.
- Revocations are honored, and each one is verified first so a forged revocation cannot hide a key:
  - a certification the signer later withdrew is not drawn;
  - user IDs the owner marked as no longer used are struck through, and certifications only on them are not drawn;
  - a key revoked as compromised (or with no reason) vouches for nothing; a key retired or replaced still vouches
    for what it signed before the revocation.
- The searched key is downloaded three times and merged, because the servers behind keyserver.ubuntu.com are not
  always in sync.
- Clicking a key shows its certifications. "Show its signers" adds the next hop; "Map from this key" starts over
  from there. Links are shareable: `?q=<email or key ID>`.

## Limits

- A certification is stored on the key that received it. The keys someone *signed* only appear once those keys
  are on the map.
- Only certifications uploaded to keyserver.ubuntu.com are visible. `keys.openpgp.org` strips third-party
  signatures, so uploading there does not help.
- A signer whose key is not on the keyserver is drawn dashed; its signature cannot be verified.

## Development

```bash
npm install
npm run dev          # http://localhost:3000
npm run build        # static site in out/
npm run smoke -- you@example.com   # crawl one hop against the live keyserver from Node
```

`scripts/verify-negative.ts` checks that tampered and wrongly attributed certifications are rejected, and that a
certification left only on a retired user ID no longer counts.
`scripts/e2e.mjs` drives the built site in Chrome; it needs a global `playwright` and `out/` served at
`http://localhost:4377/wot-map` (build with `PAGES_BASE_PATH=/wot-map`).

Pushes to `main` deploy to GitHub Pages through `.github/workflows/pages.yml`.

## License

MIT. `components/ui/button-clean.tsx` and `components/ui/shimmer-loader.tsx` are adapted from the free,
MIT-licensed components of [affectUI](https://www.affectui.com).
