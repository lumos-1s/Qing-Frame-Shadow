# Privacy policy

清框影 / QINGFRAME is a local-first Windows desktop application.

## Photos and project data

- Photos, edited images, presets, signatures, avatars, and project files are
  processed and stored on your computer.
- The application does not upload your photos or project data to this project's
  servers.
- There is no account, login, analytics, or telemetry.

## Network connections

The application checks for signed release manifests to detect updates:

- On startup (after a short delay), and when you choose "check for updates".
- It fetches `update-manifest.json` (release metadata) from Gitee (a public
  update-manifest repository), GitHub, or update mirrors you or the app select.
  The manifest is signed by the publisher (Ed25519); the application verifies
  the signature with its built-in public key before trusting any version number
  or SHA-512 digest. Failed verification causes the manifest to be discarded.
- Update downloads are requested only after you choose to download an update.
  Installer binaries are downloaded from GitHub or the configured mirrors, and
  are verified against the SHA-512 in the signed manifest.
- These requests are subject to the privacy policies of Gitee, GitHub, and
  whichever mirror host is used. Leave "更新下载源" empty for automatic source
  selection (mirrors + GitHub); set a mirror to prefer that host.

External links are opened only when you choose them.

## Local storage

Settings, templates, cached update files, and other application data are stored
in the Electron user-data directory on your computer. Uninstalling the
application may leave user-created files and settings behind; remove them
manually if you want a complete cleanup.

## Contact

Privacy questions can be raised at
<https://github.com/lumos-1s/Qing-Frame-Shadow/issues>.

Except for the update checks described above, this program will not transfer
any information to other networked systems unless specifically requested by the
user or the person installing or operating it.
