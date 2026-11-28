<p align="center">
  <a target="blank" href="https://github.com/kisev/vibe">
    <img
        width="96px"
        alt="Vibe logo"
        src="./design/logo.png"
    />
  </a>
</p>

<h1 align="center">Vibe - Transcribe on your own!</h1>

<p align="center">
  <strong>⌨️ Transcribe audio and video right on your device</strong>
  <br/>
</p>

<p align="center">
  <a target="_blank" href="https://kisev.github.io/vibe/">
    🔗 Download Vibe
  </a>
    &nbsp; | &nbsp; Give it a Star ⭐
</p>

<hr />

## Credits

Vibe is a fork of the original [Vibe](https://github.com/thewh1teagle/vibe) by [@thewh1teagle](https://github.com/thewh1teagle). The engine, the app and the community this project builds on are that author's work — thank you. This fork continues it with its own changes and is not affiliated with or endorsed by the original author.

Everything this build stands on — every dependency and every model it distributes or downloads, each with its upstream address and license — is listed in the [acknowledgments](https://kisev.github.io/vibe/acknowledgments) on the website.

## Screenshots

<p align="center">
    <a target="_blank" href="https://kisev.github.io/vibe/">
        <img width=720 src="./design/app-preview-light.png" alt="Vibe transcription app">
    </a>
</p>

# Features 🌟

- 🌍 Transcribe almost every language
- 🔒 Ultimate privacy: fully offline transcription, no data ever leaves your device
- 🎨 User friendly design
- 🎙️ Transcribe audio / video
- 🎶 Option to transcribe audio from popular websites (YouTube, Vimeo, Facebook, Twitter and more!)
- 📂 Batch transcribe multiple files!
- 📝 Support `SRT`, `VTT`, `TXT`, `HTML`, `PDF`, `JSON`, `DOCX` formats
- 👀 Realtime preview
- 🤖 Supports Whisper, Nemotron 3.5, and Parakeet TDT v3 models
- ✨ Summarize transcripts: Get quick, multilingual summaries using a local AI model (Ollama or a local OpenAI-compatible server)
- 🧠 Ollama support: Do local AI analysis and batch summaries with Ollama
- 🌐 Translate to English from any language
- 🖨️ Print transcript directly to any printer
- 🔄 Automatic updates
- 💻 Optimized for `GPU` (`macOS`, `Windows`, `Linux`)
- 🎮 Optimized for `Nvidia` / `AMD` / `Intel` GPUs! (`Vulkan`/`CoreML`)
- 🔧 Total Freedom: Customize Models Easily via Settings
- ⚙️ Model arguments for advanced users
- ⏳ Transcribe system audio
- 🎤 Transcribe from microphone
- 🖥️ CLI support: Use Vibe directly from the command line interface! (see `--help`)
- 👥 Speaker diarization
- 🎬 Stable timestamps mode for subtitle/movie-grade timing (VAD-backed, slower)
- 📱 Record from your phone: scan a QR code once, then your computer does the transcribing and sends the text straight back — works on iOS and Android with nothing to install from an app store
- 📥 Integrate custom models from your own site: Use `vibe://download/?url=<model url>`
- 📹 Choose caption length optimized for videos / reels
- ⚡ HTTP API with Swagger docs and agent skills

# Supported platforms 🖥️

`MacOS`
`Windows`
`Linux`

# Upgrading from an older fork build ⬆️

The fork's own version line starts at 1.0.0. Builds from the earlier `3.3.0-dev.*` line sort above 1.0.0, so the in-app updater will not offer it: install the 1.0.0 build from the [download page](https://kisev.github.io/vibe/) manually once — settings, transcripts, and models carry over. From 1.0.0 on, updates arrive in the app as usual.

# Contribute 🤝

## Developers

Get started with local development in [the build-and-run tutorial](docs/tutorials/build-and-run.md).

Ideas, bug reports and translation fixes are welcome — please [open an issue](https://github.com/kisev/vibe/issues).
Pull requests are limited to a few collaborators. See [CONTRIBUTE.md](CONTRIBUTE.md).

# Community

This is the upstream project's community chat; the fork does not run a separate one.

# Changelog 🛣️

Release notes live at [kisev.github.io/vibe/changelog](https://kisev.github.io/vibe/changelog).

# Add translation 🌐

See the [translation guide](docs/how-to/add-a-translation.md).

# Docs 📄

see [Vibe Docs](docs/README.md)

# I want to know more

The original project's background: Medium [post](https://medium.com/@thewh1teagle/creating-vibe-multilingual-audio-transcription-872ab6d9dbb0)

# Issue report

You can open [new issue](https://github.com/kisev/vibe/issues/new?assignees=octocat&labels=bug&projects=&template=bug_report.yaml&title=%5BShort+title%5D) and it's recommend to check the [crash troubleshooting guide](docs/how-to/troubleshoot-a-crash.md) first.

# Privacy Policy 🔒

Your privacy is important to us. Please review our [Privacy Policy](https://kisev.github.io/vibe/?action=open-privacy-policy) to understand how we handle your data.

# Credits

This fork is based on [Vibe](https://github.com/thewh1teagle/vibe) by [@thewh1teagle](https://github.com/thewh1teagle); the original project remains the upstream for the engine and the community.

Thanks for [tauri.app](https://tauri.app/) for making the best apps framework I ever seen

Thanks for [github.com/whisper.cpp](https://github.com/ggerganov/whisper.cpp) for outstanding interface for the AI model.

Thanks for [openai.com](https://openai.com/) for their amazing [Whisper model](https://openai.com/research/whisper)

Thanks for [github.com](https://github.com/) for their support in open source projects, providing infastructure completely free.

And for all the amazing open source frameworks and libraries which this project uses...
