# Release

Bump the major version for breaking changes, the minor version for new features, and the patch version for fixes.
A change to the default Cachix CLI version in `cachix-version.json` bumps the same part of the version as the CLI change.
For example, a CLI update from 1.15.0 to 1.16.0 is a minor release of the action.

1. Create and push a tag for the new release:

   ```console
   git tag -a v18.0.0 -m v18.0.0
   git push origin v18.0.0
   ```

2. Wait for CI to pass.

3. [Create a release](https://github.com/cachix/cachix-action/releases/new) for the new tag.

4. Move the major version tag to the new release:

   ```console
   git tag -fa v18 -m v18 v18.0.0^{}
   git push origin v18 --force
   ```
