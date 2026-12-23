# wfnest

Keep each GitHub Actions workflow next to the service it belongs to.

GitHub only runs workflows that sit directly in `.github/workflows`. In a monorepo that folder fills up with files that belong to different teams. With wfnest you edit the workflow inside the service, and wfnest writes the flat copy GitHub needs. You commit both.

```
apps/api/.github/workflows/test.yml     you edit this
apps/web/.github/workflows/test.yml     and this

.github/workflows/api--test.yml         wfnest writes these
.github/workflows/web--test.yml
```

![Terminal recording: wfnest migrate moves five workflows next to their services, and wfnest list shows them by service](https://raw.githubusercontent.com/dehghandehnaviamin/wfnest/main/docs/demo.gif)

See it running in [wfnest-example](https://github.com/dehghandehnaviamin/wfnest-example).

## Start

```bash
npm install --save-dev wfnest
npx wfnest init
```

If your workflows are all in `.github/workflows` today, let wfnest suggest where each one belongs. This only prints a preview:

```bash
npx wfnest migrate
```

Add `--write` to do it. If you already have workflows next to your services, run `npx wfnest build` instead.

## Commands

| Command | What it does |
| --- | --- |
| `wfnest init` | Creates `wfnest.yml` and finds your services. `--scope-paths` turns on path filters. |
| `wfnest build` | Writes the flat files. `--dry-run` only shows the changes. |
| `wfnest check` | Fails if the flat files are out of date. Use it in CI. |
| `wfnest list` | Shows workflows by service. `--json` for scripts. |
| `wfnest migrate` | Moves existing workflows next to their service. Shows a preview until you add `--write`. |

## What changes in the flat copy

Comments and formatting stay as they are. wfnest only edits these parts:

- **`name`** gets the service name in front, so the Actions page is easier to read: `Test` becomes `api / Test`.
- **`uses: ./...` and `uses: $/...`** find the reusable workflow or action in the same service first, then at the repo root.
- **`workflow_run`** follows the new names.
- **`paths`** entries that point to a workflow in the same service follow the new file name.
- **Path filters** are added when `scopePaths` is on.

After each edit wfnest parses the result again and compares it with what it expected. If they differ, you get an error and nothing is written.

## Rules

- Files you wrote by hand are never changed or deleted. wfnest only touches files that start with its own header.
- The same input gives the same output on Linux, macOS and Windows.
- If two workflows would get the same file name, that is an error.

## Configuration

`wfnest.yml` is optional. These are the defaults:

```yaml
sources:
  - apps/*
  - packages/*
  - services/*
scopePaths: false
name: "{dir} / {name}"
```

`sources` accepts `*`, `**` and exclusions such as `"!packages/legacy"`. In `name` you can use `{dir}` (`api`), `{path}` (`apps/api`), `{name}` and `{file}`.

### Keep a file name

Some things depend on the file name of a workflow: npm trusted publishing, badges, `gh workflow run`, and other repositories that call it. Set the name yourself:

```yaml
overrides:
  apps/api/.github/workflows/publish.yml:
    file: publish.yml
    name: Publish # optional
```

`migrate` adds these for you when it sees such a use inside the repo. It cannot see badges or callers in other places, so use `--keep-names` if you want every file name to stay the same.

### Run only when the service changes

With `scopePaths: true`, wfnest adds `paths: ['apps/api/**']` to `push`, `pull_request` and `pull_request_target`. It skips triggers that already have `paths` or `paths-ignore`, and pushes that only match tags.

> [!WARNING]
> If a job is a required check and a path filter skips its workflow, the check stays "Pending" and blocks the merge. Remove those checks from your branch rules before you turn this on.

A workflow that also depends on another folder needs its own `paths`:

```yaml
on:
  pull_request:
    paths: ['apps/web/**', 'packages/ui/**']
```

## Keep the copies up to date

In CI:

```yaml
- uses: actions/checkout@v7
- uses: dehghandehnaviamin/wfnest/action@v0.9.0
```

With [pre-commit](https://pre-commit.com):

```yaml
repos:
  - repo: https://github.com/dehghandehnaviamin/wfnest
    rev: v0.9.0
    hooks:
      - id: wfnest
```

## Good to know

- **Dependabot** with `directory: "/"` updates the flat copies, not your sources, so `check` fails on its pull requests. Point it at the sources, for example `/apps/api/.github/workflows`, and run `wfnest build` on the branch.
- **Renovate** matches both the sources and the flat copies by default.
- **`actions.lock`** lists workflows by path. wfnest does not edit it, and warns you when an entry points to a file that is gone.
- `run:` steps still start at the repo root. Use `working-directory` as usual.
- The list on the Actions page stays flat. Only GitHub or a browser extension can change that.

## License

MIT
