# DeskDive in Kiln

Upstream is [DeskDive 0.4.2](https://github.com/lymvista/DeskDive/tree/80d9e28629c2bca4a7216f3aa410467b632a8024). The Rust sources, manifest, lockfile and build script are unchanged. Keep the MIT license and bundled notices with distributions.

Kiln owns the application adapter in ../../pandu-engine. It links DeskDive as a path dependency. Run npm run update:kiln from the repository root to publish the app and adapter together. Do not patch this engine or build the upstream standalone CLI for use as the adapter.

The Windows adapter uses DeskDive's control and model APIs. It supplies a separate pointer, delegates keyboard and capture to DeskDive, and keeps trusted confirmation available. Mouse movement alone does not pause work. Physical clicks and keys can still interrupt it. Unsupported controls must fail without moving the physical mouse. Google recognition uses a recorded audio track from Kiln. Selecting Whisper keeps speech local.

