# Changelog

## 0.1.4

- Update the library that keeps your sign-in in the system keychain.

## 0.1.3

- Install and update with one line, with no Git and no build. See the README.
- Error messages hide sign-in tokens and keys, as well as a password inside an address.
- `n8nctl auth --login --api-key -` reads the key from standard input, so it stays out of shell history.

## 0.1.2

- A service that asks for a wait of more than a minute no longer makes the command sit silent. It stops
  and says the service is limiting requests.
- Save and reuse the editor session cookie in the existing credential store for `archive`, `unarchive`, and `run`, with a single locked re-login on HTTP 401 and cleanup on `logout` and `auth --logout`.

## 0.1.1

- Each release has a ready-built package file, `n8nctl-cli-<version>.tgz`, attached on
  GitHub. Another project can depend on n8nctl by that file's address: it holds the built
  CLI, so it installs with no build step and no install scripts, with npm or pnpm.
- The README says how to depend on n8nctl from another project.

## 0.1.0

First release.

- Sign in with an n8n API key (`login`, browser or `--paste`), or with your n8n email and
  password (`login --email`) for the three commands the key cannot do.
- Read: `list`, `get`, `download`, `backup`, `diff`, `validate`, `executions`, `execution`,
  `static-data`, `credentials`, `nodes`, `tags list`.
- Change: `upload`, `activate`, `deactivate`, `archive`, `unarchive`, `delete`, `trigger`,
  `run`, `retry`, `tags set`, `tags add`, `tags remove`, `tags delete`. Each refuses in
  read-only mode and takes `--dry-run`.
- Secrets in node parameters are removed before a workflow is printed or saved.
  `get --keep-secrets` and `list --full --keep-secrets` give workflows exactly as n8n sends
  them, for a script that must change and re-upload one, or scan for typed-in keys.
- `list --full` adds each whole workflow to the JSON from the list request alone.
- `delayMs` (or `N8NCTL_DELAY_MS`) spaces requests, for an n8n that falls over under fast calls.
- Stable JSON output for scripts, described in docs/json-output.md.
