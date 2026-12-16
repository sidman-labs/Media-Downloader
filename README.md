# Media Downloader

<p align="center">
  <img src="icon128.png" width="100" alt="Media Downloader Logo">
</p>

<h3 align="center">Detect, Preview & Download Web Media Directly in Your Browser</h3>

<p align="center">
  A privacy-focused browser extension for detecting and downloading video and audio media, including direct media files and HLS streams.
</p>

<p align="center">
  <img src="https://img.shields.io/badge/Version-1.3.0-blue?style=for-the-badge" alt="Version">
  <img src="https://img.shields.io/badge/Manifest-V3-green?style=for-the-badge" alt="Manifest V3">
  <img src="https://img.shields.io/badge/JavaScript-ES6%2B-yellow?style=for-the-badge&logo=javascript" alt="JavaScript">
  <img src="https://img.shields.io/badge/FFmpeg-WebAssembly-orange?style=for-the-badge" alt="FFmpeg">
</p>

---

## Overview

**Media Downloader** is a browser extension that helps users detect, preview, and download video and audio media from webpages.

It supports direct media URLs and compatible HTTP Live Streaming (HLS) streams. Media processing is performed locally using bundled FFmpeg WebAssembly and browser technologies.

Unlike server-based downloading services, Media Downloader does not require users to upload media URLs or files to a developer-operated server.

## Preview

<p align="center">
  <img src="assets/extension_preview.png" width="750" alt="Media Downloader Extension Preview">
</p>

## Features

- **Media Detection:** Detect video and audio resources from webpage elements and network requests.
- **Direct Downloads:** Download supported media formats such as MP4, WebM, MP3, M4A, AAC, OGG, WAV, and FLAC.
- **HLS Support:** Detect and process compatible `.m3u8` playlists.
- **HLS Processing:** Retrieve media segments and combine them into a downloadable output.
- **AES-128 Support:** Process compatible AES-128 encrypted HLS streams.
- **Media Preview:** Preview detected media before downloading.
- **Download Management:** Monitor download progress and manage active download tasks.
- **Local Processing:** Use bundled FFmpeg WebAssembly for media processing directly on your device.
- **Privacy Focused:** No developer-operated cloud server is required for media processing.

## Supported Media Formats

| Category | Formats |
|---|---|
| Video | MP4, WebM |
| Audio | MP3, M4A, AAC, OGG, WAV, FLAC |
| Streaming | HLS (`.m3u8`) |
| HLS Encryption | Compatible AES-128 streams |

*Actual compatibility depends on the source website, media encoding, browser capabilities, and stream configuration.*

## How It Works

1. Open a webpage containing video or audio.
2. Play the media if necessary to trigger network requests.
3. Click the Media Downloader extension icon.
4. View detected media resources.
5. Preview the available media when supported.
6. Select the media you want to download.
7. Monitor the download or processing progress.
8. Save the resulting file to your device.

## Installation

### Microsoft Edge

1. Download or clone this repository.
2. Extract the project files.
3. Open Microsoft Edge.
4. Navigate to `edge://extensions/`.
5. Enable **Developer mode**.
6. Click **Load unpacked**.
7. Select the directory containing `manifest.json`.

### Google Chrome

1. Open `chrome://extensions/`.
2. Enable **Developer mode**.
3. Click **Load unpacked**.
4. Select the project directory containing `manifest.json`.

## Technology Stack

| Technology | Purpose |
|---|---|
| JavaScript (ES6+) | Extension functionality |
| HTML5 | User interface |
| CSS3 | Interface styling |
| Chrome Extensions API | Browser integration |
| Manifest V3 | Extension architecture |
| FFmpeg WebAssembly | Local media processing |
| Web Crypto API | Compatible AES-128 decryption |
| Fetch API | Media and playlist retrieval |

## Project Structure

```text
Media-Downloader/
│
├── assets/
│   └── extension_preview.png
│
├── vendor/
│   └── ffmpeg/
│       ├── ffmpeg.js
│       ├── 814.ffmpeg.js
│       ├── ffmpeg-core.js
│       └── ffmpeg-core.wasm
│
├── background.js
├── popup.html
├── popup.css
├── popup.js
├── manifest.json
│
├── icon.svg
├── icon16.png
├── icon48.png
├── icon128.png
│
└── README.md
```

*The FFmpeg runtime files are bundled locally with the extension.*

## Privacy & Security

Media Downloader is designed with user privacy in mind.

- Media detection and processing happen locally in the browser.
- Download history and extension data are stored locally.
- No developer-operated server is used to collect media URLs or downloaded files.
- No advertising or analytics tracking is integrated.
- Executable JavaScript and WebAssembly components are bundled with the extension.

For more information, see our **[Privacy Policy](YOUR_PRIVACY_POLICY_URL)**.

## Permissions

The extension requests browser permissions required for its functionality.

| Permission | Purpose |
|---|---|
| `activeTab` | Access the active webpage when requested |
| `scripting` | Inspect webpage media elements |
| `downloads` | Save selected media files |
| `storage` | Maintain extension data and download state |
| `webRequest` | Detect media-related network requests |
| `webNavigation` | Track page navigation |
| `favicon` | Display website icons |
| Host permissions | Access media resources from webpages |
| File URL access | Support compatible local media pages |

## Limitations

- Some websites use DRM or other protected media technologies that are not supported.
- Some streams require authentication or website-specific request headers.
- Not every HLS stream is compatible with the downloader.
- Some media URLs may expire or become unavailable.
- Blob-based media and proprietary streaming implementations may not always be downloadable.
- Website restrictions may prevent media retrieval.

## Legal Disclaimer

Media Downloader is a general-purpose media utility.

Users are responsible for ensuring that their downloads comply with applicable copyright laws, intellectual property rights, website terms of service, and other applicable regulations.

Do not use this extension to download or distribute copyrighted content without proper authorization.

Media Downloader does not encourage copyright infringement or unauthorized access to protected content.

## Version

**Current Version:** 1.3.0

For version history and updates, see the repository's Releases section.

## Contributing

Contributions, bug reports, and suggestions are welcome.

If you find a bug or have an idea for improvement:

1. Open an issue describing the problem.
2. Include relevant browser and extension version information.
3. Provide steps to reproduce the issue.
4. Submit a pull request if you have a proposed fix.

## License

The project license and third-party component licenses should be specified in the repository before redistribution.

---

<p align="center">
  Made with ❤️ for a better browsing experience.
</p>

<p align="center">
  <strong>Media Downloader</strong>
</p>