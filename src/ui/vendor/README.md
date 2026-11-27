# ui/vendor — libraries of the `aiplan` page

The files come from npm packages (`npm pack`), not from a CDN, and are kept here unedited. They are not dependencies of `src/`:
the page gets them from the server (`GET /ui/vendor/<file>` in `aiplan serve` and `serve --shared`) or inlined into the `aiplan build` file.

| Library | Version | File | Taken from package | License | sha256 of the file |
| ---- | ---- | ---- | ---- | ---- | ---- |
| marked | 18.1.3 | `marked-18.1.3.umd.js` | `marked@18.1.3` → `lib/marked.umd.js` (18.x has no min file) | MIT — `marked.LICENSE` | `c34a221dc89e91833a88822e7717b8a0cf27118f8c9a8779dffb48a6be31f97a` |
| DOMPurify | 3.4.17 | `purify-3.4.17.min.js` | `dompurify@3.4.17` → `dist/purify.min.js` | MPL-2.0 or Apache-2.0 at your choice — `dompurify.LICENSE` (Apache-2.0), `dompurify.LICENSE-MPL` | `cd37898f9782adf54820c413191b5691803f0f137c799d6edcfd38523b4c2c31` |
| mermaid | 12.3.0 | `mermaid-12.3.0.min.js` | `mermaid@12.3.0` → `dist/mermaid.min.js` (a self-contained IIFE, global `mermaid`, no chunks) | MIT — `mermaid.LICENSE`; licenses of the bundled dependencies are comments in the file itself | `336df803d87a38b70a01e736e666c8f7601d2ce42f5e47c8fafe5d721074b9a3` |

Integrity of the packages in the registry (`npm view <package>@<version> dist.integrity`):
`marked@18.1.3` — `sha512-9ChMH8EVVgjgID49nsL6IWxWk5c6GtAsq/xw7U1ggkjkU5AGuv68oLTVlFRtvcUYZtpbNyjyvGo3YDu0fGapiw==`,
`dompurify@3.4.17` — `sha512-B/pSlYVHQ58kqISD/yDjuJ1yfzI34m1gF4lAod2bwSRhiN4K5Cl3H8Af7hqB2PmTL911tdEudnnXn5FnhRoz0w==`,
`mermaid@12.3.0` — `sha512-4113TdXeLAsMruJ79OpFL5O8+LTFXhQqZ260rF3tgUmiNAtRm4Uume04I+65PRN6yZ69J4f8rVYWW8zRk65UYw==`.

## How they are served

- The version is in the file name: the browser caches the answer for a year (`immutable`); a new version is a new name, so the old cache does not get in the way.
- The server serves only the names in `VENDOR` in `core.mjs` (an exact string match). The request path never reaches the file system:
  `../`, `%2e%2e`, any other name is a 404.
- `marked` and `DOMPurify` are loaded by the page at once (a stage description is rendered as markdown); `mermaid` (≈5.5 MB) — only when the
  open description has a ` ```mermaid ` block, once per page lifetime. The `aiplan build` file has no server: `marked` and `DOMPurify` are
  inlined into the page, and a diagram is shown as its source.

## How to update

```bash
cd "$(mktemp -d)" && npm pack marked@<version> dompurify@<version> mermaid@<version>
for f in *.tgz; do mkdir "${f%.tgz}" && tar xzf "$f" -C "${f%.tgz}"; done
```

1. Copy the files here under new versioned names (`marked-<v>.umd.js`, `purify-<v>.min.js`, `mermaid-<v>.min.js`) and delete the old
   ones; the licenses (`package/LICENSE*`) go over `*.LICENSE*`.
2. Change the names in `VENDOR` (`core.mjs`) — and only there: the page and the server take them from there.
3. Recompute `sha256sum *.js` and rewrite the table and the integrity lines above.
4. Run `bash test/plan.test.sh` (the checks of markdown, XSS, mermaid and the whitelist are in the browser regression).
   For mermaid, check that `dist/mermaid.min.js` is still one file without `import(` chunks, and that `initialize` accepts
   `securityLevel: "strict"` and `secure`.
5. An update is deliberate, not "on a green run": the page is embedded by the host app on the same origin (the review rule in
   `docs/agents.md` and `docs/decisions.md`, D12). A new version must not require `eval`/`new Function` or external addresses: the page's
   CSP (`cspOf`, `core.mjs`) will not let them through, and the regression (`test/browser/`, a CSP violation is a page error) will show it;
   loosening the policy for a library is not allowed.
