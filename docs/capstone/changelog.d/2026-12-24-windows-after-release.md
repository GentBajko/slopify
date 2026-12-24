## 2026-12-24 - Windows is checked beside a release, not before it
key: ci/windows-after-release@0ab85497

- `.github/workflows/windows.yml` runs the Windows install and tests on every release tag, or by hand. CI and the release no longer wait for a Windows machine; `ci-changes.mjs` decides only about Docker.
