# cachix-action

[![Build](https://github.com/cachix/cachix-action/actions/workflows/build.yml/badge.svg)](https://github.com/cachix/cachix-action/actions/workflows/build.yml)

Nix enables Continuous Integration (CI) to build and cache developer environments for every project and branch using binary caches.
With [Cachix](https://cachix.org), you can reduce build times by ensuring packages are built only once and shared across all developers and CI runs.

Newly built packages are pushed to your binary cache.
Before each job, existing packages are download from your binary cache instead of being re-built from source.

## Tutorial

Follow the long-form tutorial on [Continuous Integration with GitHub Actions](https://nix.dev/tutorials/nixos/continuous-integration-github-actions) from [nix.dev](https://nix.dev/).

## Usage

### Read-only cache

```yaml
- uses: cachix/cachix-action@v18
  with:
    name: mycache
```

### Push to a cache with an auth token

```yaml
- uses: cachix/cachix-action@v18
  with:
    name: mycache
    authToken: "${{ secrets.CACHIX_AUTH_TOKEN }}"
```

### Push to a cache with a signing key

```yaml
- uses: cachix/cachix-action@v18
  with:
    name: mycache
    authToken: "${{ secrets.CACHIX_AUTH_TOKEN }}"
    signingKey: "${{ secrets.CACHIX_SIGNING_KEY }}"
```

## Options

### Cache Configuration

| Input            | Description                                                                     | Required | Default              |
| ---------------- | ------------------------------------------------------------------------------- | -------- | -------------------- |
| `name`           | Name of the Cachix cache to pull (substitute) from and optionally push to       | ✓        |                      |
| `extraPullNames` | Comma-separated list of additional Cachix cache names to pull (substitute) from |          |                      |
| `host`           | URL of the Cachix server to connect to                                          |          | `https://cachix.org` |

### Authentication

| Input        | Description                                                                                        | Required | Default |
| ------------ | -------------------------------------------------------------------------------------------------- | -------- | ------- |
| `authToken`  | Authentication token for Cachix, required for private cache access or to push to any cache         |          |         |
| `signingKey` | Private signing key for self-signed caches, used in addition to the auth token to sign store paths |          |         |

### Push Configuration

| Input         | Description                                                                                                                                                                                                                    | Required | Default |
| ------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | -------- | ------- |
| `skipPush`    | Set to `true` to only pull from the cache without pushing any build results                                                                                                                                                    |          | `false` |
| `useDaemon`   | Use Cachix daemon mode to push store paths as they're built via post-build hooks. See [Push modes](#push-modes) for more information                                                                                           |          | `true`  |
| `pathsToPush` | Whitespace-separated list of specific store paths to push. Leave empty to push all build results                                                                                                                               |          |         |
| `pushFilter`  | Regular expression to exclude derivations from being pushed, for example `(-source$\|nixpkgs\.tar\.gz$)`. Cannot be combined with `pathsToPush`. Warning: paths may still be pushed if they are part of another path's closure |          |         |

### Advanced Options

| Input                   | Description                                                                                                                           | Required | Default |
| ----------------------- | ------------------------------------------------------------------------------------------------------------------------------------- | -------- | ------- |
| `skipAddingSubstituter` | Set to `true` to skip adding the cache as a Nix substituter                                                                           |          | `false` |
| `cachixArgs`            | Additional command-line arguments to pass to Cachix commands. In store scan mode, defaults to `-j8`                                   |          |         |
| `cachixVersion`         | Version of the Cachix CLI to install, for example `1.15.0`, or `latest`. Defaults to the version pinned by this release of the action |          |         |
| `cachixBin`             | Custom path to the Cachix binary if not using the default installation                                                                |          |         |
| `installCommand`        | Custom command to install Cachix instead of the default installation method                                                           |          |         |

### Cachix CLI version

By default, the action installs the Cachix CLI version pinned in [cachix-version.json](./cachix-version.json).

```yaml
- uses: cachix/cachix-action@v18
  with:
    name: mycache
```

If `cachix` is already on `PATH`, the action uses it instead of installing the default version.

> [!NOTE]
> On Intel Macs, the action installs Cachix 1.11.1 by default.
> It is the last release with a prebuilt binary for that platform.

#### Install a different version

Set `cachixVersion` to the version that you want.

```yaml
- uses: cachix/cachix-action@v18
  with:
    name: mycache
    cachixVersion: 1.14.0
```

Set `cachixVersion` to `latest` to install the latest release.

```yaml
- uses: cachix/cachix-action@v18
  with:
    name: mycache
    cachixVersion: latest
```

#### Install with your own command

Set `installCommand` to a shell command that puts `cachix` on `PATH`.

```yaml
- uses: cachix/cachix-action@v18
  with:
    name: mycache
    installCommand: nix profile install nixpkgs#cachix
```

#### Use a binary that you installed yourself

Set `cachixBin` to the path of the binary.
The action then uses that binary instead of installing its own.

```yaml
- uses: cachix/cachix-action@v18
  with:
    name: mycache
    cachixBin: /path/to/cachix
```

## Push modes

The action can push in two modes: daemon mode with post-build hooks and store scan.
This can be controlled with the `useDaemon` option.

### Daemon mode (default)

The daemon registers a [post-build hook](https://nixos.org/manual/nix/stable/command-ref/conf-file.html#conf-post-build-hook) with Nix and store paths are pushed asynchronously to the cache as they're built.
The limitation is that Nix does not trigger the hook for substituted paths.
This mode is not available if the user is not a trusted Nix user.

> [!NOTE]
> Post-build hooks may be run as root if the nix-daemon is root.
> This can lead to unexpected privilege escalation if you run untrusted code.
> For common CI scenarios (hosted GitHub Actions), this is typically not an issue, but you should evaluate the risks for your infrastructure.
>
> Follow <https://github.com/NixOS/nix/issues/5208> for updates on non-root nix-daemon support.

### Store scan mode

The store scan method looks for differences in the store at the file system level.
It will capture all store paths, including those substituted.

> [!NOTE]
> This is not a safe method for multi-user stores.
> You can inadvertently upload and leak store paths built by other users.
> Prefer the daemon mode in such cases.

## Security

Cachix tokens and signing keys provide full read and/or write access to your caches.

In GitHub Actions, [any user with write access to your repository can read its secrets](https://docs.github.com/en/actions/reference/security/secure-use#use-secrets-for-sensitive-information).

These users can use your Cachix secrets to access your cache.

Forked pull requests cannot access secrets, so they can only read from public caches.

Malicious code merged from forks can reveal your tokens.

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md).
