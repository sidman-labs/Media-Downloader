# Contributing to Media Downloader

Thanks for your interest in improving Media Downloader. Bug reports, feature suggestions, documentation fixes and code contributions are all welcome.

## Reporting bugs and suggesting features

- Search existing issues first to avoid duplicates.
- Use the bug report / feature request templates and include steps to reproduce.
- Never post passwords, API keys, tokens, private URLs or personal data in an issue.

## Development setup

1. Clone the repository.
2. Open `chrome://extensions/` (or `edge://extensions/`), enable **Developer mode**.
3. Click **Load unpacked** and select the project folder containing `manifest.json`.
4. After changing code, reload the extension from the extensions page and re-test on a page with video/audio.

## Pull requests

1. Fork the repository and create a branch: `git checkout -b feature/your-feature`
2. Make your change and test it.
3. Commit with a clear message, for example `Fix: short description`.
4. Push your branch and open a Pull Request describing what changed and why.

## Guidelines

- Keep all processing local in the browser; do not add analytics, tracking or a developer-operated server.
- Request the minimum browser permissions needed and explain any new permission in the PR.
- Test direct media files and HLS (`.m3u8`) streams; note DRM/protected media is out of scope.
- Third-party components (such as FFmpeg) keep their own licenses.

## License

Media Downloader is released under the [MIT License](LICENSE). Bundled third-party components remain under their respective licenses.
